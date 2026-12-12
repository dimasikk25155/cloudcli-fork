import assert from 'node:assert/strict';
import { clientIdentities } from '@/modules/websocket/services/project-access.service.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb, uiPreferencesDb, userDb, runDurationsDb } from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * Minimal stand-in for a websocket connection: collects every JSON frame the
 * gateway writer forwards so assertions can inspect the outbound protocol.
 */
class FakeConnection {
  readyState = 1; // WS_OPEN_STATE
  frames: Array<Record<string, unknown>> = [];

  send(data: string): void {
    this.frames.push(JSON.parse(data) as Record<string, unknown>);
  }
}

test('successful runs persist one measured duration; abort, failure, and empty runs do not', async () => {
  await withIsolatedDatabase(() => {
    for (const [suffix, terminal] of Object.entries({
      ok: { exitCode: 0 }, aborted: { exitCode: 0, aborted: true },
      failed: { exitCode: 1 }, unsuccessful: { success: false }, empty: { exitCode: 0 },
    })) {
      const sessionId = `duration-${suffix}`;
      sessionsDb.createAppSession(sessionId, 'codex', '/workspace/demo');
      const connection = new FakeConnection();
      const run = chatRunRegistry.startRun({ appSessionId: sessionId, provider: 'codex',
        providerSessionId: null, connection, userId: null });
      assert.ok(run);
      run.monotonicStart -= 135000;
      if (suffix !== 'empty') run.writer.send({ kind: 'text', role: 'assistant', content: 'Final answer' });
      run.writer.send({ kind: 'text', role: 'assistant', content: 'Child answer', parentToolUseId: 'child' });
      run.writer.send({ kind: 'complete', ...terminal });
      run.writer.send({ kind: 'complete', exitCode: 0 });
      const records = runDurationsDb.list(sessionId);
      assert.equal(records.length, suffix === 'ok' ? 1 : 0);
      if (suffix === 'ok') {
        assert.ok(records[0].duration_ms >= 135000);
        assert.ok(records[0].duration_ms < 137000);
        // Reopening the connection models reload/restart; no in-memory timing is required.
        closeConnection();
        assert.deepEqual(runDurationsDb.list(sessionId), records);
      }
    }
  });
});

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'chat-run-registry-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('live events are remapped to the app session id and sequenced', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-1', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-1',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: 'user-1',
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'provider-id-9', content: 'hello' });
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'provider-id-9', content: 'hello world' });

    assert.equal(connection.frames.length, 2);
    assert.equal(connection.frames[0]?.sessionId, 'app-run-1');
    assert.equal(connection.frames[0]?.seq, 1);
    assert.equal(connection.frames[1]?.sessionId, 'app-run-1');
    assert.equal(connection.frames[1]?.seq, 2);
  });
});

test('session_created is swallowed and persisted as the provider-id mapping', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-2', 'cursor', '/workspace/demo');
    const connection = new FakeConnection();
    const admin = userDb.createUserWithRole('test-admin', 'unused', 'admin');
    clientIdentities.set(connection, { id: Number(admin.id), role: 'admin' });
    connectedClients.add(connection as never);
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-2',
      provider: 'cursor',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({
      kind: 'session_created',
      provider: 'cursor',
      sessionId: 'cursor-native-7',
      newSessionId: 'cursor-native-7',
    });

    // The provider-native event itself is never forwarded...
    // Two cards: the start of the user's turn (with lastPromptAt, so the chat
    // moves up in «Недавние») and the provider-id mapping.
    const sessionUpserts = connection.frames.filter((frame) => frame.kind === 'session_upserted');
    assert.equal(sessionUpserts.length, 2);
    assert.ok(sessionUpserts.every((frame) => frame.sessionId === 'app-run-2'));
    assert.ok(sessionUpserts.every((frame) => typeof (frame.session as { lastPromptAt?: unknown })?.lastPromptAt === 'string'));
    assert.ok(sessionUpserts.some((frame) => frame.providerSessionId === 'cursor-native-7'));
    // ...but the canonical mapping is recorded and persisted in the database.
    assert.equal(run.providerSessionId, 'cursor-native-7');
    assert.equal(sessionsDb.getSessionById('app-run-2')?.provider_session_id, 'cursor-native-7');
  });
});

test('complete marks the run finished and duplicate completes are dropped', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-3', 'codex', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-3',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-3', exitCode: 0 });
    // Late duplicate from a killed runtime's exit handler.
    run.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-3', exitCode: 1 });

    const completes = connection.frames.filter((frame) => frame.kind === 'complete');
    assert.equal(completes.length, 1);
    assert.equal(completes[0]?.actualSessionId, 'app-run-3');
    assert.equal(chatRunRegistry.isProcessing('app-run-3'), false);

    // completeRun is also a no-op once the run already completed.
    chatRunRegistry.completeRun('app-run-3', { exitCode: 1 });
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 1);
  });
});

test('an aborted run cannot stream anything else into the chat', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-10', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-10',
      provider: 'claude',
      providerSessionId: 'native-10',
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'native-10', content: 'before stop' });
    chatRunRegistry.completeRun('app-run-10', { exitCode: 0, aborted: true });

    // The runtime keeps streaming for a moment after the abort (interrupt is
    // advisory, a killed process still drains its buffer). None of it may
    // reach the user, who is looking at a stopped chat.
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'native-10', content: 'after stop' });
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'native-10', content: 'late answer' });
    run.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'native-10', exitCode: 0 });

    assert.deepEqual(
      connection.frames.map((frame) => frame.kind),
      ['text', 'complete'],
    );
    assert.equal(connection.frames[0]?.content, 'before stop');
    assert.equal(connection.frames[1]?.aborted, true);
  });
});

test('an abort armed before the provider id exists fires the moment it lands', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-11', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-11',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    const aborted: string[] = [];
    // Stop pressed in the first seconds of a brand-new chat: the runtime has
    // no native id yet, so the abort cannot be delivered.
    // (deepEqual asserts the value's type, so compare copies — asserting on
    // `aborted` itself would narrow it to never[] for the rest of the test.)
    assert.equal(chatRunRegistry.armPendingAbort('app-run-11', (id) => aborted.push(id)), true);
    assert.deepEqual([...aborted], []);

    run.writer.setSessionId('native-11');
    assert.deepEqual([...aborted], ['native-11']);

    // Already-addressable runs are aborted straight away, and only once.
    assert.equal(chatRunRegistry.armPendingAbort('app-run-11', (id) => aborted.push(id)), true);
    assert.deepEqual([...aborted], ['native-11', 'native-11']);
    run.writer.setSessionId('native-11-renamed');
    assert.deepEqual([...aborted], ['native-11', 'native-11']);
  });
});

test('a finished run\'s safety net cannot complete the session\'s next run', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-9', 'codex', '/workspace/demo');
    const connection = new FakeConnection();

    const firstRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-9',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(firstRun);
    firstRun.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-9', exitCode: 0 });

    // A queued message starts the next run before the first run's runtime
    // promise settles (the chat handler's `finally` hasn't executed yet).
    const secondRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-9',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(secondRun);

    // First run's safety net fires late: it must not touch the new run.
    chatRunRegistry.completeRunIfCurrent(firstRun, { exitCode: 1 });
    assert.equal(chatRunRegistry.isProcessing('app-run-9'), true);
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 1);

    // The second run's own safety net still works while it is current.
    chatRunRegistry.completeRunIfCurrent(secondRun, { exitCode: 1 });
    assert.equal(chatRunRegistry.isProcessing('app-run-9'), false);
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 2);
  });
});

test('listRunningRuns returns only currently running app sessions', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-7', 'claude', '/workspace/demo');
    sessionsDb.createAppSession('app-run-8', 'codex', '/workspace/demo');
    const connection = new FakeConnection();

    const completedRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-7',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(completedRun);

    const runningRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-8',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(runningRun);

    chatRunRegistry.completeRun('app-run-7', { exitCode: 0 });

    const runningSessions = chatRunRegistry.listRunningRuns();
    assert.deepEqual(runningSessions.map((session) => session.sessionId), ['app-run-8']);
    assert.equal(runningSessions[0]?.provider, 'codex');
  });
});

test('replayEvents returns only events after the requested seq', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-4', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-4',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'a' });
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'b' });
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'c' });

    const replayed = chatRunRegistry.replayEvents('app-run-4', 1);
    assert.deepEqual(replayed.map((event) => event.content), ['b', 'c']);
    assert.deepEqual(replayed.map((event) => event.seq), [2, 3]);
    assert.ok(replayed.every((event) => event.runId === run.runId));

    // Stale seq from a previous longer run or mismatched runId replays from 0.
    assert.deepEqual(chatRunRegistry.replayEvents('app-run-4', 500).map((event) => event.seq), [1, 2, 3]);
    assert.deepEqual(chatRunRegistry.replayEvents('app-run-4', 2, 'older-run-id').map((event) => event.seq), [1, 2, 3]);
  });
});

test('attachConnection reroutes the live stream to a new socket', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-5', 'opencode', '/workspace/demo');
    const firstConnection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-5',
      provider: 'opencode',
      providerSessionId: null,
      connection: firstConnection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'before' });

    const secondConnection = new FakeConnection();
    assert.equal(chatRunRegistry.attachConnection('app-run-5', secondConnection), true);
    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'after' });

    assert.deepEqual(firstConnection.frames.map((frame) => frame.content), ['before']);
    assert.deepEqual(secondConnection.frames.map((frame) => frame.content), ['after']);
  });
});

test('startRun rejects a second concurrent run for the same session', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-6', 'opencode', '/workspace/demo');
    const connection = new FakeConnection();
    const first = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(first);

    const second = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.equal(second, null);

    // After the run finishes a new one is allowed again.
    chatRunRegistry.completeRun('app-run-6', { exitCode: 0 });
    const third = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(third);
  });
});

test('«Пульт фона» switched off: background_tasks frames never reach that user (nor the replay); the rest of the stream does', async () => {
  await withIsolatedDatabase(() => {
    const offUser = Number(userDb.createUserWithRole('dima', 'x', 'admin').id);
    const onUser = Number(userDb.createUserWithRole('slava', 'x', 'user').id);
    uiPreferencesDb.updateUiPreferences(offUser, { modBackgroundConsole: false });
    const frame = { kind: 'background_tasks', provider: 'claude', sessionId: 'provider-id', tasks: [{ id: 't1', description: 'npm run dev' }] };

    sessionsDb.createAppSession('app-bg-off', 'claude', '/workspace/demo');
    const offConnection = new FakeConnection();
    const offRun = chatRunRegistry.startRun({ appSessionId: 'app-bg-off', provider: 'claude', providerSessionId: null, connection: offConnection, userId: offUser })!;
    offRun.writer.send(frame);
    offRun.writer.send({ kind: 'text', provider: 'claude', sessionId: 'provider-id', content: 'дальше' });
    assert.deepEqual(offConnection.frames.map((sent) => sent.kind), ['text']);
    assert.deepEqual(chatRunRegistry.replayEvents('app-bg-off', 0).map((event) => event.kind), ['text']);

    sessionsDb.createAppSession('app-bg-on', 'claude', '/workspace/demo');
    const onConnection = new FakeConnection();
    const onRun = chatRunRegistry.startRun({ appSessionId: 'app-bg-on', provider: 'claude', providerSessionId: null, connection: onConnection, userId: onUser })!;
    onRun.writer.send(frame);
    assert.deepEqual(onConnection.frames.map((sent) => sent.kind), ['background_tasks']);
  });
});

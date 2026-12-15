import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  initializeDatabase,
  projectsDb,
  sessionsDb,
  userDb,
} from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import { setChatEventWriter } from '@/shared/chat-event-log.js';
import { createCompleteMessage, createNormalizedMessage } from '@/shared/utils.js';

type Writer = { send(data: unknown): void };

class FakeSocket extends EventEmitter {
  readyState = 1;
  readonly sent: Array<Record<string, unknown>> = [];

  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }

  async deliver(payload: Record<string, unknown>): Promise<void> {
    this.emit('message', Buffer.from(JSON.stringify(payload)));
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
}

test('chat.send with clientMessageId sends chat_send_ack, deduplicates retries across reconnect, and replies to chat.ping', async () => {
  const previousDb = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'chat-reliable-send-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  setChatEventWriter(() => {});

  const spawns: Array<{ command: string; writer: Writer; finish: () => void }> = [];
  try {
    const dima = Number(userDb.createUserWithRole('dima', 'hash', 'admin').id);
    projectsDb.createProjectPath(dir);
    const sessionId = 'gemini-reliable-1';
    sessionsDb.createAppSession(sessionId, 'gemini', dir);

    const deps = {
      spawnFns: {
        claude: async () => {},
        cursor: async () => {},
        codex: async () => {},
        opencode: async () => {},
        kimi: async () => {},
        grok: async () => {},
        gemini: (command: string, _options: Record<string, unknown>, writer: unknown) => new Promise<void>((resolve) => {
          spawns.push({
            command,
            writer: writer as Writer,
            finish: () => {
              (writer as Writer).send(createCompleteMessage({ provider: 'gemini', sessionId, exitCode: 0 }));
              resolve();
            },
          });
        }),
      },
      abortFns: {
        claude: () => false,
        cursor: () => false,
        codex: () => false,
        opencode: () => false,
        kimi: () => false,
        grok: () => false,
        gemini: () => false,
      },
      resolveToolApproval: () => ({ ok: false as const, reason: 'not_found' as const }),
    };

    const socket1 = new FakeSocket();
    handleChatConnection(socket1 as never, { user: { userId: dima, username: 'dima', role: 'admin' } } as never, deps as never);

    // Application-level ping/pong
    await socket1.deliver({ type: 'chat.ping' });
    assert.equal(socket1.sent.some((m) => m.kind === 'pong'), true);

    // First send starts the run and immediately sends chat_send_ack
    await socket1.deliver({
      type: 'chat.send',
      sessionId,
      clientMessageId: 'cs_dedupe_42',
      content: 'Сколько лидов?',
      options: {},
    });
    assert.equal(spawns.length, 1);
    const firstAck = socket1.sent.find((m) => m.kind === 'chat_send_ack' && m.clientMessageId === 'cs_dedupe_42');
    assert.ok(firstAck);
    assert.equal(firstAck.started, true);

    // Simulate reconnect: a second socket replays the same clientMessageId
    socket1.emit('close');
    const socket2 = new FakeSocket();
    handleChatConnection(socket2 as never, { user: { userId: dima, username: 'dima', role: 'admin' } } as never, deps as never);

    await socket2.deliver({
      type: 'chat.send',
      sessionId,
      clientMessageId: 'cs_dedupe_42',
      content: 'Сколько лидов?',
      options: {},
    });
    // Must NOT start a duplicate run
    assert.equal(spawns.length, 1);
    const dupAck = socket2.sent.find((m) => m.kind === 'chat_send_ack' && m.clientMessageId === 'cs_dedupe_42');
    assert.ok(dupAck);
    assert.equal(dupAck.started, true);
    assert.equal(dupAck.duplicate, true);

    // Re-attached socket2 receives subsequent live events from the original run
    spawns[0].writer.send(createNormalizedMessage({
      kind: 'stream_delta',
      content: '18 лидов',
      sessionId,
      provider: 'gemini',
    }));
    assert.equal(socket2.sent.some((m) => m.kind === 'stream_delta' && m.content === '18 лидов'), true);

    spawns[0].finish();
    socket2.emit('close');
  } finally {
    chatRunRegistry.clearAll?.();
    connectedClients.clear();
    setChatEventWriter(null);
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    await rm(dir, { recursive: true, force: true });
  }
});

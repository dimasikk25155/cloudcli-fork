import assert from 'node:assert/strict';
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
import { createThreadRunControl } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

// «Проекты на T7»: before ANY engine starts, a project that is a link to T7 is
// brought back; a refusal ends the turn with the reason and the engine never starts.

async function withWorld(runTest: (fixture: { owner: number; projectPath: string }) => Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'chat-project-tier-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try {
    const owner = Number(userDb.createUserWithRole('dima', 'x', 'admin').id);
    const project = projectsDb.createProjectPath('/workspace/tier-run').project!;
    sessionsDb.createAppSession('claude-chat', 'claude', project.project_path);
    sessionsDb.createAppSession('codex-chat', 'codex', project.project_path);
    sessionsDb.createAppSession('grok-chat', 'grok', project.project_path);
    await runTest({ owner, projectPath: project.project_path });
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

function build(ensure: (projectPath: string, notify: (text: string) => void) => Promise<unknown>) {
  const spawns: string[] = [];
  const ensured: string[] = [];
  const spawn = (name: string) => async () => { spawns.push(name); };
  const dependencies = {
    userJailFor: () => null,
    spawnFns: { claude: spawn('claude'), codex: spawn('codex'), grok: spawn('grok') },
    abortFns: {},
    resolveToolApproval: () => {},
    getPendingApprovalsForSession: () => [],
    isModOn: () => true,
    ensureProjectLocal: async (projectPath: string, notify: (text: string) => void) => {
      ensured.push(projectPath);
      return ensure(projectPath, notify);
    },
  } as unknown as Parameters<typeof createThreadRunControl>[0];
  return { dependencies, spawns, ensured };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

for (const [sessionId, engine] of [['claude-chat', 'claude'], ['codex-chat', 'codex'], ['grok-chat', 'grok']] as const) {
  test(`${engine}: a refused return ends the turn with the reason and never starts the engine`, async () => {
    await withWorld(async ({ owner, projectPath }) => {
      const { dependencies, spawns, ensured } = build(async () => ({ ok: false, message: 'Проект на T7, а T7 не подключён — подключи диск' }));
      const control = createThreadRunControl(dependencies);
      assert.equal(control.start({ sessionId, userId: owner, parentSessionId: sessionId, content: 'привет', options: {} }), true);
      const run = chatRunRegistry.getRun(sessionId)!;
      await settle();
      assert.deepEqual(ensured, [projectPath]);
      assert.equal(spawns.length, 0);
      assert.equal(chatRunRegistry.isProcessing(sessionId), false);
      const errors = run.events.filter((event) => event.kind === 'error');
      assert.equal(errors.length, 1);
      assert.match(String((errors[0] as { content?: unknown }).content), /T7 не подключён/);
    });
  });
}

test('a returned project: notices reach the chat, then the engine starts in the same chat', async () => {
  await withWorld(async ({ owner }) => {
    const { dependencies, spawns } = build(async (_path, notify) => {
      notify('Проект на T7 — возвращаю на мак…');
      notify('Проект был на T7 — вернул на мак (3 с).');
      return { ok: true };
    });
    const control = createThreadRunControl(dependencies);
    assert.equal(control.start({ sessionId: 'claude-chat', userId: owner, parentSessionId: 'claude-chat', content: 'привет', options: {} }), true);
    const run = chatRunRegistry.getRun('claude-chat')!;
    await settle();
    assert.deepEqual(spawns, ['claude']);
    const notices = run.events.filter((event) => event.kind === 'text' && event.role === 'assistant').map((event) => (event as { content?: string }).content);
    assert.deepEqual(notices, ['Проект на T7 — возвращаю на мак…', 'Проект был на T7 — вернул на мак (3 с).']);
  });
});

test('Stop pressed while the project is coming back from T7: the engine never starts', async () => {
  await withWorld(async ({ owner }) => {
    let finishReturn: (result: { ok: true }) => void = () => {};
    const { dependencies, spawns, ensured } = build(() => new Promise((resolve) => { finishReturn = resolve; }));
    const control = createThreadRunControl(dependencies);
    assert.equal(control.start({ sessionId: 'claude-chat', userId: owner, parentSessionId: 'claude-chat', content: 'привет', options: {} }), true);
    await settle();
    assert.equal(ensured.length, 1);
    assert.equal(await control.abort('claude-chat', owner), true);
    assert.equal(chatRunRegistry.isProcessing('claude-chat'), false);
    finishReturn({ ok: true });
    await settle();
    assert.deepEqual(spawns, []);
  });
});

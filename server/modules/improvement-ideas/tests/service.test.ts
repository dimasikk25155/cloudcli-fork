import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import express from 'express';

import { initializeDatabase, closeConnection, projectsDb, sessionsDb, userDb, improvementIdeasDb  } from '@/modules/database/index.js';

import { createImprovementIdeasService } from '../improvement-ideas.service.js';
import { createImprovementIdeasRouter } from '../improvement-ideas.routes.js';
import { writeIdeasVault } from '../idea-vault.js';

let directory: string;
let admin: number;
let guest: number;
let projectPath: string;
let enabled = true;
let service: ReturnType<typeof createImprovementIdeasService>;
before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'neo3-ideas-world-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  admin = Number(userDb.createUserWithRole('ideas-admin', 'x', 'admin').id);
  guest = Number(userDb.createUserWithRole('ideas-user', 'x', 'user').id);
  projectPath = path.join(directory, 'project');
  projectsDb.createProjectPath(projectPath);
  sessionsDb.createAppSession('ideas-session', 'codex', projectPath);
  sessionsDb.createAppSession('ideas-second', 'claude', projectPath);
  await mkdir(path.join(directory, 'vault'));
  service = createImprovementIdeasService({ vaultDir: () => path.join(directory, 'vault'), enabled: () => enabled });
});
after(async () => { closeConnection(); await rm(directory, { recursive: true, force: true }); });

test('capture persists once across sessions, reloads, and updates only managed vault section', async () => {
  await service.capture('ideas-session', admin, ['💡 Что можно улучшить дальше: Запоминать выбранный размер.\n🕐 дата']);
  await service.capture('ideas-second', admin, ['💡 Что можно улучшить дальше: Запоминать выбранный размер.\n🕐 дата']);
  const reloaded = createImprovementIdeasService({ vaultDir: () => path.join(directory, 'vault') });
  const rows = reloaded.list(admin, 'ideas-session');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'proposed');
  assert.ok(rows[0].vaultPath);
  const filename = path.join(directory, 'vault', rows[0].vaultPath!);
  const original = await readFile(filename, 'utf8');
  assert.match(original, /Запоминать выбранный размер/);
  assert.match(original, /ideas-session/);
  await writeFile(filename, original + '\nМоя ручная заметка.\n');
  await service.decide(admin, rows[0].id, 'later');
  const updated = await readFile(filename, 'utf8');
  assert.match(updated, /Моя ручная заметка/);
  assert.match(updated, /Статус: Позже/);
  assert.equal(updated.split('## Идея').length, 2);
});

test('mod disabled and non-admin cannot capture, list or approve', async () => {
  const count = service.list(admin, 'ideas-session').length;
  await service.capture('ideas-session', guest, ['💡 Что можно улучшить дальше: Never save this.']);
  assert.throws(() => service.list(guest, 'ideas-session'), /Нет доступа/);
  enabled = false;
  await service.capture('ideas-session', admin, ['💡 Что можно улучшить дальше: Disabled.']);
  await assert.rejects(service.decide(admin, 1, 'implement'), /выключен/);
  enabled = true;
  assert.equal(service.list(admin, 'ideas-session').length, count);
});

test('busy releases claim; concurrent duplicate approval starts exactly once', async () => {
  const idea = service.list(admin, 'ideas-session')[0];
  service.setRunControl({ start: () => false });
  await assert.rejects(service.decide(admin, idea.id, 'implement'), /занят/);
  assert.equal(service.list(admin, 'ideas-session')[0].status, 'later');
  let starts = 0;
  service.setRunControl({ start: ({ content, sessionId }) => {
    starts++; assert.equal(sessionId, 'ideas-session'); assert.match(content, /Запоминать выбранный размер/); return true;
  } });
  await Promise.all([service.decide(admin, idea.id, 'implement'), service.decide(admin, idea.id, 'implement')]);
  assert.equal(starts, 1);
  assert.equal(service.list(admin, 'ideas-session')[0].status, 'started');
});

test('different project has independent dedup and secret-like proposals never persist', async () => {
  const another = path.join(directory, 'another-project');
  projectsDb.createProjectPath(another);
  sessionsDb.createAppSession('ideas-another-project', 'grok', another);
  await service.capture('ideas-another-project', admin, ['💡 Что можно улучшить дальше: Запоминать выбранный размер.']);
  assert.equal(service.list(admin, 'ideas-another-project').length, 1);
  const count = service.list(admin, 'ideas-session').length;
  const syntheticCredential = ['https://', 'sample', ':', 'sample', '@example.invalid'].join('');
  await service.capture('ideas-session', admin, [`💡 Что можно улучшить дальше: Использовать ${syntheticCredential}`]);
  assert.equal(service.list(admin, 'ideas-session').length, count);
});

test('vault unavailable retains database idea and explicit retry succeeds', async () => {
  let root = path.join(directory, 'missing');
  const local = createImprovementIdeasService({ vaultDir: () => root });
  await local.capture('ideas-session', admin, ['💡 Что можно улучшить дальше: Добавить быстрый поиск.']);
  const idea = local.list(admin, 'ideas-session')[0];
  assert.ok(idea.vaultError);
  root = path.join(directory, 'vault');
  const updated = await local.sync(admin, idea.id);
  assert.equal(updated.vaultError, null);
  assert.ok(updated.vaultPath);
});

test('vault refuses symlink directory and pre-existing unowned file', async () => {
  const root = path.join(directory, 'unsafe-vault');
  await mkdir(root);
  await symlink(path.join(directory, 'vault/wiki'), path.join(root, 'wiki'));
  await assert.rejects(writeIdeasVault(root, projectPath, admin, improvementIdeasDb.list(admin, projectPath)), /Unsafe/);
  const rows = service.list(admin, 'ideas-session');
  const file = path.join(directory, 'vault', rows[0].vaultPath!);
  await writeFile(file, 'Чужой файл');
  await service.sync(admin, rows[0].id);
  assert.equal(await readFile(file, 'utf8'), 'Чужой файл');
  assert.ok(service.list(admin, 'ideas-session')[0].vaultError);
});

test('REST exposes cards and decisions with admin and validation boundary', async () => {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: unknown }).user = { id: req.headers['x-guest'] ? guest : admin, role: req.headers['x-guest'] ? 'user' : 'admin' }; next(); });
  app.use('/ideas', createImprovementIdeasRouter(service));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const response = await fetch(`${origin}/ideas?sessionId=ideas-session`);
    assert.equal(response.status, 200); assert.ok(((await response.json()) as { ideas: unknown[] }).ideas.length);
    assert.equal((await fetch(`${origin}/ideas?sessionId=ideas-session`, { headers: { 'x-guest': 'yes' } })).status, 403);
    assert.equal((await fetch(`${origin}/ideas/1/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'bad' }) })).status, 400);
    const batch = await batchFixture('rest');
    let batchStarts = 0;
    service.setRunControl({ start: () => { batchStarts++; return true; } });
    const postBatch = (body: unknown, headers = {}) => fetch(`${origin}/ideas/implement-batch`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    assert.equal((await postBatch({ sessionId: batch.sessionId, ids: batch.ids }, { 'x-guest': 'yes' })).status, 403);
    assert.equal((await postBatch({ ids: batch.ids })).status, 400);
    assert.equal((await postBatch({ sessionId: batch.sessionId, ids: [] })).status, 400);
    const batchResponse = await postBatch({ sessionId: batch.sessionId, ids: batch.ids });
    assert.equal(batchResponse.status, 200);
    assert.equal(((await batchResponse.json()) as { ideas: unknown[] }).ideas.length, 2);
    assert.equal(batchStarts, 1);
    assert.equal((await fetch(`${origin}/ideas/999/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'implement' }) })).status, 404);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});


async function batchFixture(suffix: string) {
  const sessionId = `batch-${suffix}`;
  sessionsDb.createAppSession(sessionId, 'codex', projectPath);
  await service.capture(sessionId, admin, [`💡 Что можно улучшить дальше: First ${suffix}.`, `💡 Что можно улучшить дальше: Second ${suffix}.`]);
  const rows = service.list(admin, sessionId).filter(row => row.sessionId === sessionId);
  await service.decide(admin, rows[1].id, 'later');
  return { sessionId, rows, ids: rows.map(row => row.id) };
}

test('batch sends one combined message, includes deferred, excludes new ideas and deduplicates retries', async () => {
  const { sessionId, rows, ids } = await batchFixture('once');
  await service.capture(sessionId, admin, ['💡 Что можно улучшить дальше: New after snapshot.']);
  let starts = 0;
  service.setRunControl({ start: input => {
    starts++; assert.equal(input.sessionId, sessionId); assert.equal(input.userId, admin);
    for (const row of rows) assert.ok(input.content.includes(row.text));
    assert.ok(!input.content.includes('New after snapshot'));
    assert.match(input.content, /одной общей задачей/);
    return true;
  } });
  const [result] = await Promise.all([
    service.implementBatch(admin, sessionId, [...ids, ids[0]]),
    service.implementBatch(admin, sessionId, ids),
    service.decide(admin, ids[0], 'implement'),
  ]);
  assert.equal(starts, 1);
  assert.equal(result.length, 2);
  assert.ok(result.every(row => row.status === 'started'));
  assert.equal(service.list(admin, sessionId).find(row => row.text === 'New after snapshot.')?.status, 'proposed');
});

test('rejected batch restores every original status and can retry once', async () => {
  const { sessionId, ids } = await batchFixture('busy');
  const before = ids.map(id => improvementIdeasDb.get(id)!.status);
  service.setRunControl({ start: () => false });
  await assert.rejects(service.implementBatch(admin, sessionId, ids), /занят/);
  assert.deepEqual(ids.map(id => improvementIdeasDb.get(id)!.status), before);
  service.setRunControl({ start: () => { throw new Error('runtime failure'); } });
  await assert.rejects(service.implementBatch(admin, sessionId, ids), /Все идеи сохранены/);
  assert.deepEqual(ids.map(id => improvementIdeasDb.get(id)!.status), before);
  let starts = 0;
  service.setRunControl({ start: () => { starts++; return true; } });
  await service.implementBatch(admin, sessionId, ids);
  assert.equal(starts, 1);
});

test('batch rejects mixed chats, unknown IDs, invalid input, non-admin and disabled mod before starting', async () => {
  const a = await batchFixture('access-a'); const b = await batchFixture('access-b');
  let starts = 0;
  service.setRunControl({ start: () => { starts++; return true; } });
  await assert.rejects(service.implementBatch(admin, a.sessionId, [a.ids[0], b.ids[0]]), /текущего чата/);
  await assert.rejects(service.implementBatch(admin, a.sessionId, [a.ids[0], 999999]), /не найдена/);
  for (const ids of [[], [0], [1.5], ['1'], null]) {
    await assert.rejects(service.implementBatch(admin, a.sessionId, ids as number[]), /список идей/);
  }
  await assert.rejects(service.implementBatch(guest, a.sessionId, a.ids), /Нет доступа/);
  enabled = false;
  try { await assert.rejects(service.implementBatch(admin, a.sessionId, a.ids), /выключен/); }
  finally { enabled = true; }
  assert.equal(starts, 0);
  assert.equal(improvementIdeasDb.get(a.ids[0])!.status, 'proposed');
});

test('batch database claim is atomic on a stale status', async () => {
  const { ids } = await batchFixture('atomic');
  assert.equal(improvementIdeasDb.transitionBatch(ids.map(id => ({ id, status: 'proposed' })), 'starting'), false);
  assert.equal(improvementIdeasDb.get(ids[0])!.status, 'proposed');
  assert.equal(improvementIdeasDb.get(ids[1])!.status, 'later');
});

test('skip, restore, and skipBatch update statuses, vault text, and exclude skipped from implementBatch', async () => {
  const skipVault = path.join(directory, 'vault-skip');
  await mkdir(skipVault, { recursive: true });
  const skipProject = path.join(directory, 'skip-project');
  projectsDb.createProjectPath(skipProject);
  const skipService = createImprovementIdeasService({ vaultDir: () => skipVault, enabled: () => true });
  const sessionId = 'batch-skip-flow';
  sessionsDb.createAppSession(sessionId, 'codex', skipProject);
  await skipService.capture(sessionId, admin, ['💡 Что можно улучшить дальше: First skip-flow.', '💡 Что можно улучшить дальше: Second skip-flow.']);
  const rows = skipService.list(admin, sessionId).filter(row => row.sessionId === sessionId);
  const ids = rows.map(row => row.id);

  const skipped = await skipService.decide(admin, rows[0].id, 'skip');
  assert.equal(skipped.status, 'skipped');
  const vaultText = await readFile(path.join(skipVault, skipped.vaultPath!), 'utf8');
  assert.match(vaultText, /Статус: Пропущено/);

  let startedContent = '';
  skipService.setRunControl({ start: input => { startedContent = input.content; return true; } });
  const implemented = await skipService.implementBatch(admin, sessionId, ids);
  assert.equal(implemented.find(r => r.id === rows[0].id)?.status, 'skipped');
  assert.equal(implemented.find(r => r.id === rows[1].id)?.status, 'started');
  assert.ok(!startedContent.includes(rows[0].text));
  assert.ok(startedContent.includes(rows[1].text));

  const restored = await skipService.decide(admin, rows[0].id, 'restore');
  assert.equal(restored.status, 'proposed');

  const restSession = 'batch-skip-rest';
  sessionsDb.createAppSession(restSession, 'codex', skipProject);
  await skipService.capture(restSession, admin, ['💡 Что можно улучшить дальше: Third skip-rest.', '💡 Что можно улучшить дальше: Fourth skip-rest.']);
  const restIds = skipService.list(admin, restSession).filter(row => row.sessionId === restSession).map(row => row.id);
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: unknown }).user = { id: admin, role: 'admin' }; next(); });
  app.use('/ideas', createImprovementIdeasRouter(skipService));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const response = await fetch(`${origin}/ideas/skip-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: restSession, ids: restIds }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ideas: Array<{ status: string }> };
    assert.equal(body.ideas.length, 2);
    assert.ok(body.ideas.every(item => item.status === 'skipped'));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

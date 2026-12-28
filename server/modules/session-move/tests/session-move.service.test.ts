import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';

import {
  claudeProjectDirName,
  createSessionMoveService,
  grokProjectDirName,
  rewriteJsonlCwd,
  type MoveSessionRow,
  type SessionMoveDependencies,
} from '../session-move.service.js';

type Fixture = {
  root: string;
  from: string;
  to: string;
  claudeRoot: string;
  grokRoot: string;
  geminiHome: string;
  moved: Array<{ sessionId: string; projectPath: string; jsonlPath: string | null }>;
  attention: Array<{ sessionId: string; projectId: string }>;
  broadcasts: string[];
  deps: SessionMoveDependencies;
};

function fixture(row: MoveSessionRow | null, overrides: Partial<SessionMoveDependencies> = {}): Fixture {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'session-move-')));
  const from = path.join(root, 'work', 'claude agent');
  const to = path.join(root, 'work', 'Личное');
  mkdirSync(from, { recursive: true });
  mkdirSync(to, { recursive: true });
  const claudeRoot = path.join(root, '.claude', 'projects');
  const grokRoot = path.join(root, '.grok', 'sessions');
  const geminiHome = path.join(root, '.gemini');
  const moved: Fixture['moved'] = [];
  const attention: Fixture['attention'] = [];
  const broadcasts: string[] = [];
  const deps: SessionMoveDependencies = {
    getSession: () => row,
    getProjectById: (id) => (id === 'p-to' ? { project_id: 'p-to', project_path: to } : null),
    isProcessing: () => false,
    hasQueuedMessage: () => false,
    relatedSessionIds: () => [],
    existingClaudeDirFor: () => null,
    moveInDb: (sessionId, projectPath, jsonlPath) => moved.push({ sessionId, projectPath, jsonlPath }),
    updateAttentionProject: (sessionId, projectId) => attention.push({ sessionId, projectId }),
    broadcast: (sessionId) => broadcasts.push(sessionId),
    claudeProjectsRoot: claudeRoot,
    grokSessionsRoot: grokRoot,
    geminiHome,
    ...overrides,
  };
  return { root, from, to, claudeRoot, grokRoot, geminiHome, moved, attention, broadcasts, deps };
}

const claudeLines = (cwd: string) => [
  JSON.stringify({ type: 'user', cwd, sessionId: 's1', message: { content: 'привет' } }),
  JSON.stringify({ type: 'assistant', cwd, message: { content: `работаю в ${cwd}` } }),
  'битая строка {',
  '',
].join('\n');

test('rewriteJsonlCwd меняет только точный cwd, битые и чужие строки — байт в байт', () => {
  const content = [
    '{"cwd":"/a/b","x":1}',
    '{"type":"session_meta","payload":{"cwd":"/a/b","id":"c1"}}',
    '{"cwd":"/a/b/sub"}',
    'не json "cwd"',
    '{"text":"/a/b упомянут в тексте"}',
  ].join('\n');
  const { content: next, changed } = rewriteJsonlCwd(content, '/a/b', '/new');
  const lines = next.split('\n');
  assert.equal(changed, 2);
  assert.deepEqual(JSON.parse(lines[0]), { cwd: '/new', x: 1 });
  assert.equal(JSON.parse(lines[1]).payload.cwd, '/new');
  assert.equal(lines[2], '{"cwd":"/a/b/sub"}');
  assert.equal(lines[3], 'не json "cwd"');
  assert.equal(lines[4], '{"text":"/a/b упомянут в тексте"}');
});

test('имена папок проектов: Claude — всё не латинское в «-», Grok — URL-кодировка', () => {
  assert.equal(claudeProjectDirName('/Users/dimasik/Antigravity Project/claude agent'), '-Users-dimasik-Antigravity-Project-claude-agent');
  assert.equal(grokProjectDirName('/Users/x/My Project'), '%2FUsers%2Fx%2FMy%20Project');
});

test('Claude: переписка и папка помощников переезжают, cwd переписан, база и статус обновлены', async () => {
  const row: MoveSessionRow = { session_id: 'app-1', provider: 'claude', provider_session_id: 's1', project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const oldDir = path.join(f.claudeRoot, claudeProjectDirName(f.from));
  mkdirSync(path.join(oldDir, 's1', 'subagents'), { recursive: true });
  writeFileSync(path.join(oldDir, 's1', 'subagents', 'agent-a.jsonl'), '{}\n');
  row.jsonl_path = path.join(oldDir, 's1.jsonl');
  writeFileSync(row.jsonl_path, claudeLines(f.from));

  const service = createSessionMoveService(f.deps);
  const result = await service.moveSession('app-1', 'p-to');

  const newFile = path.join(f.claudeRoot, claudeProjectDirName(f.to), 's1.jsonl');
  assert.equal(result.jsonlPath, newFile);
  assert.equal(existsSync(row.jsonl_path), false, 'старая переписка удалена');
  const lines = readFileSync(newFile, 'utf8').split('\n');
  assert.equal(JSON.parse(lines[0]).cwd, f.to);
  assert.equal(JSON.parse(lines[1]).cwd, f.to);
  assert.equal(JSON.parse(lines[1]).message.content, `работаю в ${f.from}`, 'текст разговора не трогаем');
  assert.equal(lines[2], 'битая строка {');
  assert.ok(existsSync(path.join(f.claudeRoot, claudeProjectDirName(f.to), 's1', 'subagents', 'agent-a.jsonl')));
  assert.deepEqual(f.moved, [{ sessionId: 'app-1', projectPath: f.to, jsonlPath: newFile }]);
  assert.deepEqual(f.attention, [{ sessionId: 'app-1', projectId: 'p-to' }]);
  assert.deepEqual(f.broadcasts, ['app-1']);
});

test('Claude: если у проекта уже есть папка переписок — кладём туда', async () => {
  const row: MoveSessionRow = { session_id: 'app-1', provider: 'claude', provider_session_id: 's1', project_path: null, jsonl_path: null };
  const existing = { dir: '' };
  const f = fixture(row, { existingClaudeDirFor: () => existing.dir });
  existing.dir = path.join(f.claudeRoot, 'особая-папка');
  row.project_path = f.from;
  const oldDir = path.join(f.claudeRoot, claudeProjectDirName(f.from));
  mkdirSync(oldDir, { recursive: true });
  row.jsonl_path = path.join(oldDir, 's1.jsonl');
  writeFileSync(row.jsonl_path, claudeLines(f.from));

  const result = await createSessionMoveService(f.deps).moveSession('app-1', 'p-to');
  assert.equal(result.jsonlPath, path.join(existing.dir, 's1.jsonl'));
});

test('Claude: в новой папке уже есть файл с тем же id — отказ, старая переписка цела', async () => {
  const row: MoveSessionRow = { session_id: 'app-1', provider: 'claude', provider_session_id: 's1', project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const oldDir = path.join(f.claudeRoot, claudeProjectDirName(f.from));
  const newDir = path.join(f.claudeRoot, claudeProjectDirName(f.to));
  mkdirSync(oldDir, { recursive: true });
  mkdirSync(newDir, { recursive: true });
  row.jsonl_path = path.join(oldDir, 's1.jsonl');
  writeFileSync(row.jsonl_path, claudeLines(f.from));
  writeFileSync(path.join(newDir, 's1.jsonl'), 'чужое');

  await assert.rejects(createSessionMoveService(f.deps).moveSession('app-1', 'p-to'), { code: 'MOVE_TARGET_EXISTS' });
  assert.equal(readFileSync(row.jsonl_path, 'utf8'), claudeLines(f.from));
  assert.equal(f.moved.length, 0);
});

test('Codex: файл на месте, cwd в session_meta и turn_context переписан', async () => {
  const row: MoveSessionRow = { session_id: 'app-2', provider: 'codex', provider_session_id: 'c1', project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const file = path.join(f.root, '.codex', 'sessions', '2026', '11', '30', 'rollout-c1.jsonl');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, [
    JSON.stringify({ type: 'session_meta', payload: { id: 'c1', cwd: f.from } }),
    JSON.stringify({ type: 'turn_context', payload: { cwd: f.from, model: 'x' } }),
    JSON.stringify({ type: 'response_item', payload: { text: 'hi' } }),
  ].join('\n'));
  row.jsonl_path = file;

  const result = await createSessionMoveService(f.deps).moveSession('app-2', 'p-to');
  assert.equal(result.jsonlPath, file);
  const lines = readFileSync(file, 'utf8').split('\n').map((line) => JSON.parse(line));
  assert.equal(lines[0].payload.cwd, f.to);
  assert.equal(lines[1].payload.cwd, f.to);
  assert.equal(lines[2].payload.text, 'hi');
  assert.equal(f.moved[0].projectPath, f.to);
});

test('Grok: папка сессии переезжает под новый cwd, summary.json info.cwd обновлён', async () => {
  const row: MoveSessionRow = { session_id: 'app-3', provider: 'grok', provider_session_id: 'g1', project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const oldDir = path.join(f.grokRoot, grokProjectDirName(f.from), 'g1');
  mkdirSync(oldDir, { recursive: true });
  writeFileSync(path.join(oldDir, 'chat_history.jsonl'), '{"role":"user"}\n');
  writeFileSync(path.join(oldDir, 'summary.json'), JSON.stringify({ info: { id: 'g1', cwd: f.from }, session_summary: 'x' }));
  row.jsonl_path = path.join(oldDir, 'chat_history.jsonl');

  const result = await createSessionMoveService(f.deps).moveSession('app-3', 'p-to');
  const newDir = path.join(f.grokRoot, grokProjectDirName(f.to), 'g1');
  assert.equal(result.jsonlPath, path.join(newDir, 'chat_history.jsonl'));
  assert.equal(existsSync(oldDir), false);
  const summary = JSON.parse(readFileSync(path.join(newDir, 'summary.json'), 'utf8'));
  assert.equal(summary.info.cwd, f.to);
  assert.equal(summary.session_summary, 'x');
});

test('Gemini: переписка остаётся на месте, workspace_uris в conversation_summaries.db и база обновлены', async () => {
  const row: MoveSessionRow = { session_id: 'app-g', provider: 'gemini', provider_session_id: 'gem-1', project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const agyDir = path.join(f.geminiHome, 'antigravity-cli');
  const logsDir = path.join(agyDir, 'brain', 'gem-1', '.system_generated', 'logs');
  mkdirSync(logsDir, { recursive: true });
  row.jsonl_path = path.join(logsDir, 'transcript_full.jsonl');
  writeFileSync(row.jsonl_path, '{"type":"USER_INPUT"}\n');

  const dbPath = path.join(agyDir, 'conversation_summaries.db');
  const db = new Database(dbPath);
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)');
  db.prepare('INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)').run(
    'gem-1',
    JSON.stringify([pathToFileURL(f.from).href]),
  );
  db.close();

  const result = await createSessionMoveService(f.deps).moveSession('app-g', 'p-to');
  assert.equal(result.jsonlPath, row.jsonl_path);
  assert.equal(existsSync(row.jsonl_path), true);
  assert.deepEqual(f.moved, [{ sessionId: 'app-g', projectPath: f.to, jsonlPath: row.jsonl_path }]);
  assert.deepEqual(f.attention, [{ sessionId: 'app-g', projectId: 'p-to' }]);
  assert.deepEqual(f.broadcasts, ['app-g']);

  const verifyDb = new Database(dbPath, { readonly: true });
  const updated = verifyDb.prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?').get('gem-1') as { workspace_uris: string };
  verifyDb.close();
  assert.deepEqual(JSON.parse(updated.workspace_uris), [pathToFileURL(f.to).href]);
});

test('Gemini: новый чат без conversation_summaries.db переносится без ошибки', async () => {
  const row: MoveSessionRow = { session_id: 'app-g2', provider: 'gemini', provider_session_id: null, project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const result = await createSessionMoveService(f.deps).moveSession('app-g2', 'p-to');
  assert.equal(result.jsonlPath, null);
  assert.deepEqual(f.moved, [{ sessionId: 'app-g2', projectPath: f.to, jsonlPath: null }]);
});

test('чат без переписки на диске (ещё не начат) — только база', async () => {
  const row: MoveSessionRow = { session_id: 'app-4', provider: 'claude', provider_session_id: null, project_path: null, jsonl_path: null };
  const f = fixture(row);
  row.project_path = f.from;
  const result = await createSessionMoveService(f.deps).moveSession('app-4', 'p-to');
  assert.equal(result.jsonlPath, null);
  assert.deepEqual(f.moved, [{ sessionId: 'app-4', projectPath: f.to, jsonlPath: null }]);
});

test('отказы: работает, очередь, эстафета в процессе, движок, тот же проект, нет проекта/чата/папки', async () => {
  const base = (): MoveSessionRow => ({ session_id: 'app-5', provider: 'claude', provider_session_id: 's5', project_path: null, jsonl_path: null });
  const run = async (row: MoveSessionRow | null, overrides: Partial<SessionMoveDependencies>, projectId = 'p-to') => {
    const f = fixture(row, overrides);
    if (row && row.project_path === null) row.project_path = f.from;
    if (row && row.project_path === 'SAME') row.project_path = f.to;
    const promise = createSessionMoveService(f.deps).moveSession('app-5', projectId);
    return { promise, f };
  };

  await assert.rejects((await run(base(), { isProcessing: () => true })).promise, { code: 'SESSION_RUNNING' });
  await assert.rejects((await run(base(), { hasQueuedMessage: () => true })).promise, { code: 'SESSION_QUEUED' });
  await assert.rejects((await run(base(), { hasActiveRelay: () => true })).promise, { code: 'RELAY_IN_PROGRESS' });
  await assert.rejects((await run({ ...base(), provider: 'cursor' }, {})).promise, { code: 'MOVE_UNSUPPORTED' });
  await assert.rejects((await run({ ...base(), project_path: 'SAME' }, {})).promise, { code: 'SAME_PROJECT' });
  await assert.rejects((await run(base(), {}, 'nope')).promise, { code: 'PROJECT_NOT_FOUND' });
  await assert.rejects((await run(null, {})).promise, { code: 'SESSION_NOT_FOUND' });

  const missing = await run(base(), {
    getProjectById: () => ({ project_id: 'p-x', project_path: path.join(os.tmpdir(), 'нет-такой-папки-session-move') }),
  });
  await assert.rejects(missing.promise, { code: 'PROJECT_DIR_MISSING' });
  assert.equal(missing.f.moved.length, 0);
});

test('связанные чаты (цепочка эстафеты + тред + архивный предок) переезжают вместе одной транзакцией', async () => {
  const dummy: MoveSessionRow = { session_id: 'leaf', provider: 'gemini', provider_session_id: 'gem-leaf', project_path: null, jsonl_path: null };
  const f = fixture(dummy);

  // Старый архивный предок без файла на диске → Claude-середина → Gemini-лист + Grok-тред
  const oldClaudeDir = path.join(f.claudeRoot, claudeProjectDirName(f.from));
  mkdirSync(path.join(oldClaudeDir, 'mid-c', 'subagents'), { recursive: true });
  writeFileSync(path.join(oldClaudeDir, 'mid-c', 'subagents', 'helper.jsonl'), '{}\n');
  const midJsonl = path.join(oldClaudeDir, 'mid-c.jsonl');
  writeFileSync(midJsonl, claudeLines(f.from));

  const oldGrokDir = path.join(f.grokRoot, grokProjectDirName(f.from), 'thr-g');
  mkdirSync(oldGrokDir, { recursive: true });
  const grokFile = path.join(oldGrokDir, 'chat_history.jsonl');
  writeFileSync(grokFile, '{"role":"user"}\n');
  writeFileSync(path.join(oldGrokDir, 'summary.json'), JSON.stringify({ info: { id: 'thr-g', cwd: f.from } }));

  const agyDir = path.join(f.geminiHome, 'antigravity-cli');
  mkdirSync(agyDir, { recursive: true });
  const gemDbPath = path.join(agyDir, 'conversation_summaries.db');
  const gemDb = new Database(gemDbPath);
  gemDb.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)');
  gemDb.prepare('INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)').run(
    'gem-leaf',
    JSON.stringify([pathToFileURL(f.from).href]),
  );
  gemDb.close();

  const rows = new Map<string, MoveSessionRow>([
    ['root-arch', { session_id: 'root-arch', provider: 'claude', provider_session_id: 'arch-1', project_path: f.from, jsonl_path: null }],
    ['mid', { session_id: 'mid', provider: 'claude', provider_session_id: 'mid-c', project_path: f.from, jsonl_path: midJsonl }],
    ['leaf', { session_id: 'leaf', provider: 'gemini', provider_session_id: 'gem-leaf', project_path: f.from, jsonl_path: null }],
    ['thread', { session_id: 'thread', provider: 'grok', provider_session_id: 'thr-g', project_path: f.from, jsonl_path: grokFile }],
    // Чат в другом проекте по битой ссылке не должен захватываться.
    ['foreign', { session_id: 'foreign', provider: 'claude', provider_session_id: 'f1', project_path: path.join(f.root, 'other'), jsonl_path: null }],
  ]);

  const edges: Record<string, string[]> = {
    'root-arch': ['mid'],
    mid: ['root-arch', 'leaf', 'foreign'],
    leaf: ['mid', 'thread'],
    thread: ['leaf'],
  };
  let txCount = 0;

  const service = createSessionMoveService({
    ...f.deps,
    getSession: (id) => rows.get(id) ?? null,
    relatedSessionIds: (id) => edges[id] ?? [],
    runInTransaction: (fn) => {
      txCount += 1;
      return fn();
    },
  });

  const result = await service.moveSession('leaf', 'p-to');

  assert.equal(txCount, 1);
  assert.equal(result.sessionId, 'leaf');
  assert.deepEqual(new Set(result.movedSessionIds), new Set(['leaf', 'mid', 'thread', 'root-arch']));
  assert.equal(f.moved.length, 4);
  assert.equal(f.attention.length, 4);
  assert.deepEqual(new Set(f.broadcasts), new Set(['leaf', 'mid', 'thread', 'root-arch']));

  // Claude-середина переехала, старый файл удалён, папка помощников на новом месте
  const newMidFile = path.join(f.claudeRoot, claudeProjectDirName(f.to), 'mid-c.jsonl');
  assert.equal(existsSync(midJsonl), false);
  assert.equal(existsSync(newMidFile), true);
  assert.equal(JSON.parse(readFileSync(newMidFile, 'utf8').split('\n')[0]).cwd, f.to);
  assert.equal(existsSync(path.join(f.claudeRoot, claudeProjectDirName(f.to), 'mid-c', 'subagents', 'helper.jsonl')), true);

  // Grok-тред переехал
  const newGrokDir = path.join(f.grokRoot, grokProjectDirName(f.to), 'thr-g');
  assert.equal(existsSync(oldGrokDir), false);
  assert.equal(JSON.parse(readFileSync(path.join(newGrokDir, 'summary.json'), 'utf8')).info.cwd, f.to);

  // Gemini-лист обновил workspace_uris
  const verifyDb = new Database(gemDbPath, { readonly: true });
  const updated = verifyDb.prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?').get('gem-leaf') as { workspace_uris: string };
  verifyDb.close();
  assert.deepEqual(JSON.parse(updated.workspace_uris), [pathToFileURL(f.to).href]);
});

test('отказы по связанному чату и коллизии останавливают всю группу до первого касания диска', async () => {
  const f = fixture(null);
  const oldDir = path.join(f.claudeRoot, claudeProjectDirName(f.from));
  const newDir = path.join(f.claudeRoot, claudeProjectDirName(f.to));
  mkdirSync(oldDir, { recursive: true });
  mkdirSync(newDir, { recursive: true });
  const mainFile = path.join(oldDir, 'main.jsonl');
  const childFile = path.join(oldDir, 'child.jsonl');
  writeFileSync(mainFile, claudeLines(f.from));
  writeFileSync(childFile, claudeLines(f.from));

  const makeRows = (childProvider = 'claude') => new Map<string, MoveSessionRow>([
    ['main', { session_id: 'main', provider: 'claude', provider_session_id: 'main', project_path: f.from, jsonl_path: mainFile }],
    ['child', { session_id: 'child', provider: childProvider, provider_session_id: 'child', project_path: f.from, jsonl_path: childFile }],
  ]);

  const linkedDeps = (rows: Map<string, MoveSessionRow>, extra: Partial<SessionMoveDependencies> = {}): SessionMoveDependencies => ({
    ...f.deps,
    getSession: (id) => rows.get(id) ?? null,
    relatedSessionIds: (id) => (id === 'main' ? ['child'] : id === 'child' ? ['main'] : []),
    ...extra,
  });

  await assert.rejects(
    createSessionMoveService(linkedDeps(makeRows(), { isProcessing: (id) => id === 'child' })).moveSession('main', 'p-to'),
    { code: 'LINKED_SESSION_RUNNING' },
  );
  await assert.rejects(
    createSessionMoveService(linkedDeps(makeRows(), { hasQueuedMessage: (id) => id === 'child' })).moveSession('main', 'p-to'),
    { code: 'LINKED_SESSION_QUEUED' },
  );
  await assert.rejects(
    createSessionMoveService(linkedDeps(makeRows(), { hasActiveRelay: (id) => id === 'child' })).moveSession('main', 'p-to'),
    { code: 'RELAY_IN_PROGRESS' },
  );
  await assert.rejects(
    createSessionMoveService(linkedDeps(makeRows('cursor'))).moveSession('main', 'p-to'),
    { code: 'LINKED_MOVE_UNSUPPORTED' },
  );

  // Коллизия у связанного чата: главный файл тоже не должен быть скопирован
  writeFileSync(path.join(newDir, 'child.jsonl'), 'уже есть');
  await assert.rejects(
    createSessionMoveService(linkedDeps(makeRows())).moveSession('main', 'p-to'),
    { code: 'MOVE_TARGET_EXISTS' },
  );
  assert.equal(existsSync(path.join(newDir, 'main.jsonl')), false);
  assert.equal(existsSync(mainFile), true);
  assert.equal(f.moved.length, 0);
});

test('сбой записи в базу откатывает все файловые переносы группы обратно', async () => {
  const f = fixture(null);
  const oldClaudeDir = path.join(f.claudeRoot, claudeProjectDirName(f.from));
  mkdirSync(path.join(oldClaudeDir, 'c1', 'subagents'), { recursive: true });
  writeFileSync(path.join(oldClaudeDir, 'c1', 'subagents', 'a.jsonl'), '{}\n');
  const claudeFile = path.join(oldClaudeDir, 'c1.jsonl');
  const claudeOriginal = claudeLines(f.from);
  writeFileSync(claudeFile, claudeOriginal);

  const oldGrokDir = path.join(f.grokRoot, grokProjectDirName(f.from), 'g1');
  mkdirSync(oldGrokDir, { recursive: true });
  const grokFile = path.join(oldGrokDir, 'chat_history.jsonl');
  writeFileSync(grokFile, '{"role":"user"}\n');
  const summaryOriginal = JSON.stringify({ info: { id: 'g1', cwd: f.from } });
  writeFileSync(path.join(oldGrokDir, 'summary.json'), summaryOriginal);

  const codexFile = path.join(f.root, '.codex', 'sessions', '2026', '12', '28', 'rollout-x.jsonl');
  mkdirSync(path.dirname(codexFile), { recursive: true });
  const codexOriginal = JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd: f.from } });
  writeFileSync(codexFile, codexOriginal);

  const agyDir = path.join(f.geminiHome, 'antigravity-cli');
  mkdirSync(agyDir, { recursive: true });
  const gemDbPath = path.join(agyDir, 'conversation_summaries.db');
  const gemDb = new Database(gemDbPath);
  gemDb.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)');
  const originalUris = JSON.stringify([pathToFileURL(f.from).href]);
  gemDb.prepare('INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)').run('gem-r', originalUris);
  gemDb.close();

  const rows = new Map<string, MoveSessionRow>([
    ['c1', { session_id: 'c1', provider: 'claude', provider_session_id: 'c1', project_path: f.from, jsonl_path: claudeFile }],
    ['g1', { session_id: 'g1', provider: 'grok', provider_session_id: 'g1', project_path: f.from, jsonl_path: grokFile }],
    ['x1', { session_id: 'x1', provider: 'codex', provider_session_id: 'x', project_path: f.from, jsonl_path: codexFile }],
    ['gem-r', { session_id: 'gem-r', provider: 'gemini', provider_session_id: 'gem-r', project_path: f.from, jsonl_path: null }],
  ]);

  const service = createSessionMoveService({
    ...f.deps,
    getSession: (id) => rows.get(id) ?? null,
    relatedSessionIds: (id) => (id === 'c1' ? ['g1', 'x1', 'gem-r'] : ['c1']),
    runInTransaction: () => {
      throw new Error('sqlite busy');
    },
  });

  await assert.rejects(service.moveSession('c1', 'p-to'), /sqlite busy/);

  // Всё вернулось на свои места
  assert.equal(readFileSync(claudeFile, 'utf8'), claudeOriginal);
  assert.equal(existsSync(path.join(f.claudeRoot, claudeProjectDirName(f.to), 'c1.jsonl')), false);
  assert.equal(existsSync(path.join(oldClaudeDir, 'c1', 'subagents', 'a.jsonl')), true);
  assert.equal(existsSync(oldGrokDir), true);
  assert.equal(existsSync(path.join(f.grokRoot, grokProjectDirName(f.to), 'g1')), false);
  assert.equal(readFileSync(path.join(oldGrokDir, 'summary.json'), 'utf8'), summaryOriginal);
  assert.equal(readFileSync(codexFile, 'utf8'), codexOriginal);
  const checkDb = new Database(gemDbPath, { readonly: true });
  const uris = (checkDb.prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?').get('gem-r') as { workspace_uris: string }).workspace_uris;
  checkDb.close();
  assert.equal(uris, originalUris);
  assert.equal(f.broadcasts.length, 0);
});

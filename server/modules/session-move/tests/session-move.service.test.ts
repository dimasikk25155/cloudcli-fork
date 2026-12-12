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

test('отказы: работает, очередь, связи, движок, тот же проект, нет проекта/чата/папки', async () => {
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
  await assert.rejects((await run(base(), { relatedSessionIds: () => ['other'] })).promise, { code: 'SESSION_LINKED' });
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

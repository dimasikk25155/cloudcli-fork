import assert from 'node:assert/strict';
import test from 'node:test';

import type { FileOpenCandidate, FileOpenResult, FileOpenView } from '../../../../shared/file-open';

import { fileTabFor, fileTabScreen, folderOfFile, formatBytes, isViewExpired, type FileTabScreen } from './fileTabModel';

const candidate = (path: string, extra: Partial<FileOpenCandidate> = {}): FileOpenCandidate => ({
  path,
  name: path.split('/').pop()!,
  dir: path.replace(/\/[^/]*$/, ''),
  origin: 'mac',
  size: 2048,
  mtime: 1_700_000_000_000,
  inProject: true,
  ...extra,
});
const view = (extra: Partial<FileOpenView> = {}): FileOpenView => ({
  kind: 'html',
  url: '/api/file-preview/abc/report.html',
  downloadUrl: '/api/file-preview/abc/report.html?download=1',
  expiresAt: 10_000,
  editable: true,
  ...extra,
});
const REQUESTED = '/Volumes/Архив Mac/Antigravity Project/autoshop/report.html';
const REAL = '/Volumes/Архив Mac/Antigravity Project/autoshop/research/kz-premium-parts/out/report.html';
const screenOf = (result: FileOpenResult, target = result.requested): FileTabScreen =>
  fileTabScreen({ phase: 'result', result }, { requested: result.requested, target });

test('one project + one path = one tab, titled with the file name', () => {
  const a = fileTabFor('p1', REQUESTED);
  const b = fileTabFor('p1', REQUESTED);
  assert.deepEqual(a, b);
  assert.equal(a.kind, 'file');
  assert.equal(a.title, 'report.html');
  assert.equal(a.ref, 'p1|%2FVolumes%2F%D0%90%D1%80%D1%85%D0%B8%D0%B2%20Mac%2FAntigravity%20Project%2Fautoshop%2Freport.html');
  assert.notEqual(fileTabFor('p2', REQUESTED).ref, a.ref);
  assert.equal(fileTabFor('p1', 'C:\\Neo3 Файлы\\отчёт.pdf').title, 'отчёт.pdf');
});

test('loading shows the skeleton', () => {
  assert.deepEqual(fileTabScreen({ phase: 'loading' }, { requested: REQUESTED, target: REQUESTED }), { kind: 'loading' });
});

test('found at the named path: no «opened from» line, no alternatives', () => {
  const screen = screenOf({ status: 'found', requested: REQUESTED, exact: true, file: candidate(REQUESTED), view: view(), others: [] });
  assert.equal(screen.kind, 'file');
  if (screen.kind !== 'file') return;
  assert.equal(screen.openedFrom, null);
  assert.deepEqual(screen.alternatives, []);
  assert.equal(screen.file.path, REQUESTED);
});

test('found elsewhere: says where from and offers the other matches', () => {
  const others = [candidate('/tmp/blind-kz-out/report.html', { inProject: false }), candidate('/Users/d/x/report.html', { inProject: false })];
  const screen = screenOf({ status: 'found', requested: REQUESTED, exact: false, file: candidate(REAL, { origin: 'archive' }), view: view(), others });
  assert.equal(screen.kind, 'file');
  if (screen.kind !== 'file') return;
  assert.equal(screen.openedFrom, REAL);
  assert.deepEqual(screen.alternatives.map((item) => item.path), ['/tmp/blind-kz-out/report.html', '/Users/d/x/report.html']);
});

test('a file picked from the alternatives is labelled as opened from its own path, and the rest stay offered', () => {
  const remembered = [candidate(REAL), candidate('/tmp/blind-kz-out/report.html')];
  const screen = fileTabScreen(
    { phase: 'result', result: { status: 'found', requested: '/tmp/blind-kz-out/report.html', exact: true, file: candidate('/tmp/blind-kz-out/report.html'), view: view(), others: [] } },
    { requested: REQUESTED, target: '/tmp/blind-kz-out/report.html', alternatives: remembered },
  );
  assert.equal(screen.kind, 'file');
  if (screen.kind !== 'file') return;
  assert.equal(screen.openedFrom, '/tmp/blind-kz-out/report.html');
  assert.deepEqual(screen.alternatives.map((item) => item.path), [REAL]);
});

test('a text file over 2 MB is shown as a card, not read into the page', () => {
  const big = screenOf({ status: 'found', requested: '/a/big.log', exact: true, file: candidate('/a/big.log', { size: 3 * 1024 * 1024 }), view: view({ kind: 'text' }), others: [] });
  const small = screenOf({ status: 'found', requested: '/a/small.log', exact: true, file: candidate('/a/small.log', { size: 1024 }), view: view({ kind: 'text' }), others: [] });
  assert.equal(big.kind === 'file' && big.viewKind, 'binary');
  assert.equal(small.kind === 'file' && small.viewKind, 'text');
});

test('several equally likely files: a choice, not a guess', () => {
  const candidates = [candidate('/a/report.html'), candidate('/b/report.html')];
  const screen = screenOf({ status: 'choose', requested: 'report.html', candidates });
  assert.deepEqual(screen, { kind: 'choose', requested: 'report.html', name: 'report.html', candidates });
});

test('not found: the path, «Спросить агента» first and «Повторить»', () => {
  const screen = screenOf({ status: 'not_found', requested: REQUESTED });
  assert.equal(screen.kind, 'notice');
  if (screen.kind !== 'notice') return;
  assert.equal(screen.title, 'Файл не найден');
  assert.equal(screen.path, REQUESTED);
  assert.equal(screen.primary, 'ask');
  assert.deepEqual(screen.secondary, ['retry']);
});

test('not found on Windows says so', () => {
  const screen = screenOf({ status: 'not_found', requested: 'C:\\Users\\a\\x.txt' });
  assert.equal(screen.kind === 'notice' && screen.title, 'На Windows такого нет');
});

test('archive disk not mounted: names the volume and asks to retry', () => {
  const screen = screenOf({ status: 'archive_offline', requested: REQUESTED, volume: 'Архив Mac' });
  assert.equal(screen.kind, 'notice');
  if (screen.kind !== 'notice') return;
  assert.equal(screen.tone, 'offline');
  assert.match(screen.text, /Архивный диск «Архив Mac» не подключён/);
  assert.match(screen.text, /нажми «Повторить»/);
  assert.equal(screen.primary, 'retry');
});

test('Windows offline: retry', () => {
  const screen = screenOf({ status: 'windows_offline', requested: 'C:\\a\\b.png' });
  assert.equal(screen.kind === 'notice' && screen.title, 'Windows сейчас не на связи');
  assert.equal(screen.kind === 'notice' && screen.primary, 'retry');
});

test('too large: size and limit in words', () => {
  const screen = screenOf({ status: 'too_large', requested: 'C:\\v.mp4', file: candidate('C:\\v.mp4', { origin: 'windows', size: 150 * 1024 * 1024 }), limitBytes: 100 * 1024 * 1024 });
  assert.equal(screen.kind, 'notice');
  if (screen.kind !== 'notice') return;
  assert.equal(screen.title, 'Файл слишком большой для просмотра');
  assert.match(screen.text, /150 МБ/);
  assert.match(screen.text, /100 МБ/);
});

test('forbidden: the server message, closing is the way out', () => {
  const screen = screenOf({ status: 'forbidden', requested: 'C:\\a', message: 'Нет доступа' });
  assert.equal(screen.kind === 'notice' && screen.text, 'Нет доступа');
  assert.equal(screen.kind === 'notice' && screen.primary, 'close');
});

test('network failure: the reason and retry', () => {
  const screen = fileTabScreen({ phase: 'error', message: 'Failed to fetch' }, { requested: REQUESTED, target: REQUESTED });
  assert.equal(screen.kind, 'notice');
  if (screen.kind !== 'notice') return;
  assert.equal(screen.tone, 'error');
  assert.equal(screen.primary, 'retry');
  assert.match(screen.text, /Failed to fetch/);
});

test('a view link is stale shortly before it expires', () => {
  assert.equal(isViewExpired(view({ expiresAt: 100_000 }), 50_000), false);
  assert.equal(isViewExpired(view({ expiresAt: 100_000 }), 99_000), true);
});

test('sizes read like the old window', () => {
  assert.equal(formatBytes(512), '512 Б');
  assert.equal(formatBytes(2048), '2 КБ');
  assert.equal(formatBytes(1.5 * 1024 * 1024), '1.5 МБ');
  assert.equal(formatBytes(null), '');
});

test('a Windows folder result is the folder screen; «Папка» of a file goes to the Mac window or to the Windows listing', () => {
  const folder = { path: 'C:\\d\\x', name: 'x', origin: 'windows' as const, parent: 'C:\\d', entries: [], truncated: false };
  assert.deepEqual(fileTabScreen({ phase: 'result', result: { status: 'folder', requested: 'C:\\d\\x', folder } }, { requested: 'C:\\d\\x', target: 'C:\\d\\x' }), { kind: 'folder', folder });
  assert.deepEqual(folderOfFile({ path: 'C:\\Users\\Администратор\\Downloads\\a.mp4', origin: 'windows' }), { where: 'windows', path: 'C:\\Users\\Администратор\\Downloads' });
  assert.deepEqual(folderOfFile({ path: 'C:\\a.mp4', origin: 'windows' }), { where: 'windows', path: 'C:\\' });
  assert.deepEqual(folderOfFile({ path: '/Users/d/p/a.png', origin: 'mac' }), { where: 'mac', path: '/Users/d/p' });
  assert.deepEqual(folderOfFile({ path: '/Volumes/T7/a.png', origin: 'archive' }), { where: 'mac', path: '/Volumes/T7' });
});

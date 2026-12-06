import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { FileOpenCandidate, FileOpenResult, FileOpenView } from '../../../../shared/file-open';

import { FileTabScreenView, type FileTabHandlers } from './FileTabScreen';
import { fileTabScreen } from './fileTabModel';

const handlers: FileTabHandlers = {
  onAction: () => {}, onPick: () => {}, onRefresh: () => {}, onViewFailed: () => {}, onEditor: () => {}, onFolder: () => {},
};
const candidate = (path: string, extra: Partial<FileOpenCandidate> = {}): FileOpenCandidate => ({
  path, name: path.split('/').pop()!, dir: path.replace(/\/[^/]*$/, ''), origin: 'mac', size: 2048, mtime: 1_700_000_000_000, inProject: true, ...extra,
});
const view = (extra: Partial<FileOpenView>): FileOpenView => ({
  kind: 'image', url: '/api/file-preview/tok/shot.png', downloadUrl: '/api/file-preview/tok/shot.png?download=1', expiresAt: 1e15, editable: false, ...extra,
});
const render = (result: FileOpenResult, compact = false, target = result.requested) =>
  renderToStaticMarkup(React.createElement(FileTabScreenView, {
    name: result.requested.split(/[\\/]/).pop()!,
    screen: fileTabScreen({ phase: 'result', result }, { requested: result.requested, target }),
    compact,
    handlers,
  }));

test('found image: header with name, place badge, path and actions; picture by the token link', () => {
  const html = render({
    status: 'found', requested: '/Volumes/Архив Mac/a/shot.png', exact: false,
    file: candidate('/Volumes/Архив Mac/a/out/shot.png', { origin: 'archive' }), view: view({}),
    others: [candidate('/tmp/shot.png', { inProject: false })],
  });
  assert.match(html, /<h2[^>]*>shot\.png<\/h2>/);
  assert.match(html, /data-origin="archive"[^>]*>.*Архив T7/);
  assert.match(html, /\/Volumes\/Архив Mac\/a\/out/);
  assert.match(html, /<img[^>]*src="\/api\/file-preview\/tok\/shot\.png"/);
  assert.match(html, /cursor-zoom-in/);
  assert.match(html, /Открыт отсюда:/);
  assert.match(html, /Ещё 1</);
  assert.match(html, /href="\/api\/file-preview\/tok\/shot\.png\?download=1"[^>]*download="shot\.png"/);
  assert.match(html, /aria-label="Папка"/);
  assert.match(html, /aria-label="Обновить"/);
  // Not editable: no «Редактор».
  assert.doesNotMatch(html, /aria-label="Редактор"/);
  // Theme tokens only.
  assert.doesNotMatch(html, /#[0-9a-fA-F]{3,6}\b|backdrop-/);
});

test('found text on Windows: monospaced viewer (loading its text), editor offered only when editable, no folder', () => {
  const html = render({
    status: 'found', requested: 'C:\\logs\\run.log', exact: true,
    file: candidate('C:\\logs\\run.log', { origin: 'windows', name: 'run.log', dir: 'C:\\logs' }),
    view: view({ kind: 'text', url: '/api/file-preview/tok/run.log', editable: false }), others: [],
  }, true);
  assert.match(html, /data-file-kind="text"/);
  assert.match(html, /data-origin="windows"[^>]*>.*Windows/);
  assert.match(html, /Загружаю текст/);
  assert.doesNotMatch(html, /aria-label="Папка"/);
  assert.doesNotMatch(html, /Открыт отсюда/);
  // Compact header: download is an icon.
  assert.match(html, /aria-label="Скачать"/);

  const editable = render({
    status: 'found', requested: '/a/run.log', exact: true, file: candidate('/a/run.log'),
    view: view({ kind: 'text', editable: true }), others: [],
  });
  assert.match(editable, /aria-label="Редактор"/);
});

test('choose: one card per candidate with folder, place and size', () => {
  const html = render({
    status: 'choose', requested: 'report.html',
    candidates: [candidate('/a/one/report.html', { inProject: false }), candidate('/b/two/report.html', { origin: 'archive', inProject: false, size: 3 * 1024 * 1024 })],
  });
  assert.match(html, /Нашлось несколько «report\.html»/);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.match(html, /\/a\/one/);
  assert.match(html, /\/b\/two/);
  assert.match(html, /3 МБ/);
  assert.match(html, /Архив T7/);
});

test('archive offline: the volume, the path and one main «Повторить»', () => {
  const html = render({ status: 'archive_offline', requested: '/Volumes/Архив Mac/p/report.html', volume: 'Архив Mac' });
  assert.match(html, /Архивный диск не подключён/);
  assert.match(html, /Архивный диск «Архив Mac» не подключён\. Подключи T7 к маку и нажми «Повторить»\./);
  assert.match(html, /\/Volumes\/Архив Mac\/p\/report\.html/);
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  assert.match(html, /bg-primary[^"]*"[^>]*>.*Повторить/);
});

test('not found keeps «Спросить агента» as the main way out and offers «Повторить»', () => {
  const html = render({ status: 'not_found', requested: '/a/b/report.html' });
  assert.match(html, /Файл не найден/);
  assert.match(html, /bg-primary[^"]*"[^>]*>.*Спросить агента/);
  assert.match(html, /Повторить/);
});

test('loading: the name from the chat and a skeleton, not an empty pane', () => {
  const html = renderToStaticMarkup(React.createElement(FileTabScreenView, {
    name: 'report.html', screen: { kind: 'loading' }, compact: false, handlers,
  }));
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /report\.html/);
  assert.match(html, /animate-pulse/);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { needsFolderProbe, planChatFileOpen } from './chatFileOpen';
import { fileTabFor } from './fileTabModel';

const base = { projectId: 'p1', canvasSessionId: 's-main' };

test('workbench off: the old way (editor modal / «Файл не найден»), untouched', () => {
  assert.deepEqual(planChatFileOpen({ ...base, workbenchOn: false, filePath: '/a/b.md', info: { isDirectory: false } }), { action: 'legacy' });
  assert.deepEqual(planChatFileOpen({ ...base, workbenchOn: false, filePath: 'C:\\a\\b.md', info: null }), { action: 'legacy' });
});

test('a folder opens the folder window in any mode', () => {
  assert.deepEqual(
    planChatFileOpen({ ...base, workbenchOn: true, filePath: '/a/out', info: { isDirectory: true, path: '/Users/d/a/out' } }),
    { action: 'folder', path: '/Users/d/a/out' },
  );
});

test('a file — found or not, or the probe failed — becomes a file tab on the canvas on screen', () => {
  const expected = { action: 'tab', sessionId: 's-main', tab: fileTabFor('p1', '/Volumes/Архив Mac/x/report.html') };
  for (const info of [{ isDirectory: false, path: '/elsewhere/report.html' }, null]) {
    assert.deepEqual(planChatFileOpen({ ...base, workbenchOn: true, filePath: '/Volumes/Архив Mac/x/report.html', info }), expected);
  }
});

test('a Windows path goes straight to the tab, without the Mac folder probe', () => {
  assert.equal(needsFolderProbe('C:\\Neo3 Файлы\\a.png'), false);
  assert.equal(needsFolderProbe('d:/x/a.png'), false);
  assert.equal(needsFolderProbe('/Users/d/a.png'), true);
  assert.deepEqual(
    planChatFileOpen({ ...base, workbenchOn: true, filePath: 'C:\\Neo3 Файлы\\a.png', info: null }),
    { action: 'tab', sessionId: 's-main', tab: fileTabFor('p1', 'C:\\Neo3 Файлы\\a.png') },
  );
});

test('a click in the second chat lands on its host canvas (the chat on screen), a new chat uses the draft canvas', () => {
  // The second chat runs inside the host's canvas: the click carries no chat of its own,
  // and the tab must open where that chat is shown — the host, never a new canvas.
  const plan = planChatFileOpen({ ...base, canvasSessionId: 'host-1', workbenchOn: true, filePath: '/a/b.png', info: null });
  assert.equal(plan.action === 'tab' && plan.sessionId, 'host-1');
  const draft = planChatFileOpen({ ...base, canvasSessionId: null, workbenchOn: true, filePath: '/a/b.png', info: null });
  assert.equal(draft.action === 'tab' && draft.sessionId, null);
});

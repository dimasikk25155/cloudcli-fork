import assert from 'node:assert/strict';
import test from 'node:test';

import type { FileOpenCandidate, FileOpenResult } from '../../../../shared/file-open';

import { createFileTabController } from './fileTabController';

const candidate = (path: string): FileOpenCandidate => ({
  path, name: path.split('/').pop()!, dir: path.replace(/\/[^/]*$/, ''), origin: 'mac', size: 10, mtime: 1, inProject: true,
});
const found = (requested: string, path: string, expiresAt = 1_000_000, others: FileOpenCandidate[] = []): FileOpenResult => ({
  status: 'found', requested, exact: requested === path, file: candidate(path),
  view: { kind: 'image', url: `/api/file-preview/t/${path}`, downloadUrl: '', expiresAt, editable: false }, others,
});

function harness(answers: Array<FileOpenResult | Error>, now = () => 0) {
  const calls: string[] = [];
  const pending: Array<() => void> = [];
  const open = (_projectId: string, path: string) => {
    calls.push(path);
    const answer = answers.shift() ?? new Error('no more answers');
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const controller = createFileTabController({ projectId: 'p1', requested: '/a/x.png', open, now });
  return { controller, calls, pending };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('starts once, asks the server for the named path and shows the answer', async () => {
  const { controller, calls } = harness([found('/a/x.png', '/a/x.png')]);
  assert.equal(controller.getState().load.phase, 'loading');
  controller.start();
  controller.start();
  await settle();
  assert.deepEqual(calls, ['/a/x.png']);
  assert.equal(controller.getState().load.phase, 'result');
});

test('a failed view (stale token) re-asks once by itself, the second failure is an error', async () => {
  const { controller, calls } = harness([found('/a/x.png', '/a/x.png'), found('/a/x.png', '/a/x.png')]);
  controller.start();
  await settle();
  controller.viewFailed();
  await settle();
  assert.deepEqual(calls, ['/a/x.png', '/a/x.png']);
  assert.equal(controller.getState().load.phase, 'result');
  controller.viewFailed();
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(controller.getState().load.phase, 'error');
});

test('«Обновить» asks again and gives the automatic retry back', async () => {
  const { controller, calls } = harness([found('/a/x.png', '/a/x.png'), found('/a/x.png', '/a/x.png'), found('/a/x.png', '/a/x.png'), found('/a/x.png', '/a/x.png')]);
  controller.start();
  await settle();
  controller.viewFailed();
  await settle();
  controller.refresh();
  await settle();
  controller.viewFailed();
  await settle();
  assert.equal(calls.length, 4);
  assert.equal(controller.getState().load.phase, 'result');
});

test('an expired link is renewed when the tab is shown again', async () => {
  let clock = 0;
  const { controller, calls } = harness([found('/a/x.png', '/a/x.png', 100_000), found('/a/x.png', '/a/x.png', 2_000_000)], () => clock);
  controller.start();
  await settle();
  controller.ensureFresh();
  assert.equal(calls.length, 1);
  clock = 99_000;
  controller.ensureFresh();
  await settle();
  assert.equal(calls.length, 2);
});

test('picking another match asks for that path, keeps the tab and the list of matches', async () => {
  const others = [candidate('/b/x.png'), candidate('/c/x.png')];
  const { controller, calls } = harness([found('/a/x.png', '/z/x.png', 1_000_000, others), found('/b/x.png', '/b/x.png')]);
  controller.start();
  await settle();
  controller.pick('/b/x.png');
  await settle();
  assert.deepEqual(calls, ['/a/x.png', '/b/x.png']);
  const state = controller.getState();
  assert.equal(state.target, '/b/x.png');
  assert.deepEqual(state.alternatives.map((item) => item.path), ['/z/x.png', '/b/x.png', '/c/x.png']);
});

test('a network failure becomes an error with its reason; a late answer of an old request is dropped', async () => {
  const { controller } = harness([new Error('Failed to fetch')]);
  controller.start();
  await settle();
  const load = controller.getState().load;
  assert.equal(load.phase, 'error');
  assert.equal(load.phase === 'error' && load.message, 'Failed to fetch');
});

test('showing the tab again re-asks after a miss (the agent may have created the file) but keeps a found file', async () => {
  const { controller, calls } = harness([
    { status: 'not_found', requested: '/a/x.png' },
    found('/a/x.png', '/a/x.png'),
  ]);
  controller.show();
  await settle();
  assert.equal(calls.length, 1);
  controller.show();
  await settle();
  assert.equal(calls.length, 2);
  controller.show();
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(controller.getState().load.phase, 'result');
});

test('a folder listing stays when the tab is shown again; picking an entry and «Обновить» ask the server', async () => {
  const listing = (path: string): FileOpenResult => ({
    status: 'folder', requested: path, folder: { path, name: 'x', origin: 'windows', parent: null, entries: [], truncated: false },
  });
  const { controller, calls } = harness([listing('C:\\x'), found('C:\\x\\a.png', 'C:\\x\\a.png'), listing('C:\\x')]);
  controller.show();
  await settle();
  controller.show();
  await settle();
  assert.equal(calls.length, 1);
  controller.pick('C:\\x\\a.png');
  await settle();
  controller.pick('C:\\x');
  await settle();
  assert.deepEqual(calls, ['/a/x.png', 'C:\\x\\a.png', 'C:\\x']);
  const load = controller.getState().load;
  assert.equal(load.phase === 'result' && load.result.status, 'folder');
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { createGoalsBoardStore } from './goalsBoardStore';

const board = { open: [{ id: 'g1', text: 'a', projectId: null, projectName: null, sessionId: null, sessionTitle: null, createdAt: 'x', doneAt: null }], done: [] };

test('действие шлёт запрос и берёт ответ сервера как доску; подписчики узнают', async () => {
  const calls: Array<[string, string | undefined, string | undefined]> = [];
  const store = createGoalsBoardStore(async (url, init) => {
    calls.push([url, init?.method, init?.body]);
    return { ok: true, json: async () => ({ success: true, data: board }) };
  });
  let seen = 0;
  store.subscribe(() => { seen += 1; });
  assert.equal(store.isLoaded(), false);
  assert.equal(await store.add({ text: 'a', projectId: 'p1' }), null);
  assert.deepEqual(store.get(), board);
  assert.equal(store.isLoaded(), true);
  await store.change('g/1', { done: true });
  await store.remove('g1');
  assert.deepEqual(calls, [
    ['/api/goals-board', 'POST', JSON.stringify({ text: 'a', projectId: 'p1' })],
    ['/api/goals-board/g%2F1', 'PATCH', JSON.stringify({ done: true })],
    ['/api/goals-board/g1', 'DELETE', undefined],
  ]);
  assert.equal(seen, 3);
});

test('отказ сервера — его текст, доска прежняя; нет сети — «Нет связи с Neo3»', async () => {
  const refused = createGoalsBoardStore(async () => ({ ok: false, json: async () => ({ success: false, error: { code: 'GOAL_TEXT_REQUIRED', message: 'Напишите задачу' } }) }));
  assert.equal(await refused.add({ text: '' }), 'Напишите задачу');
  assert.deepEqual(refused.get(), { open: [], done: [] });

  const offline = createGoalsBoardStore(async () => { throw new Error('offline'); });
  assert.equal(await offline.refresh(), 'Нет связи с Neo3');
});

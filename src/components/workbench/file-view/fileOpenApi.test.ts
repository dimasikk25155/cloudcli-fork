import assert from 'node:assert/strict';
import test from 'node:test';

import { openFile } from './fileOpenApi';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('POSTs the path to the project file-open route and returns the result', async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const result = await openFile('p 1', '/a/b.md', async (url, init) => {
    seen.push({ url, init });
    return reply(200, { status: 'not_found', requested: '/a/b.md' });
  });
  assert.deepEqual(result, { status: 'not_found', requested: '/a/b.md' });
  assert.equal(seen[0].url, '/api/projects/p%201/file-open');
  assert.equal(seen[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(seen[0].init.body)), { path: '/a/b.md' });
});

test('a refusal for the project is a «forbidden» result, not a crash', async () => {
  const result = await openFile('p1', '/a', async () => reply(403, { status: 'forbidden', requested: '/a', message: 'Нет доступа к проекту' }));
  assert.deepEqual(result, { status: 'forbidden', requested: '/a', message: 'Нет доступа к проекту' });
});

test('other failures throw with the server message', async () => {
  await assert.rejects(openFile('p1', '/a', async () => reply(404, { error: 'Проект не найден' })), /Проект не найден/);
  await assert.rejects(openFile('p1', '/a', async () => reply(500, 'oops')), /500/);
  await assert.rejects(openFile('p1', '/a', async () => reply(200, { nope: true })), /непонят/);
});

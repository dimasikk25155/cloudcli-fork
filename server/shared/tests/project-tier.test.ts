import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ensureProjectLocal } from '@/shared/project-tier.js';

type Call = { file: string; args: string[]; timeout: number };

async function world() {
  const dir = await mkdtemp(path.join(tmpdir(), 'project-tier-'));
  const real = path.join(dir, 'real');
  await mkdir(real);
  const link = path.join(dir, 'link');
  await symlink(real, link);
  return { real, link };
}

function stub(result: { stdout?: string; error?: Record<string, unknown> }) {
  const calls: Call[] = [];
  const execFileImpl = (file: string, args: string[], options: { timeout: number }, cb: (e: unknown, out?: { stdout: string; stderr: string }) => void) => {
    calls.push({ file, args, timeout: options.timeout });
    if (result.error) cb(Object.assign(new Error('boom'), result.error), { stdout: result.stdout ?? '', stderr: '' });
    else cb(null, { stdout: result.stdout ?? '', stderr: '' });
  };
  return { calls, execFileImpl };
}

test('a plain folder: ok, no script call, no messages', async () => {
  const { real } = await world();
  const { calls, execFileImpl } = stub({});
  const said: string[] = [];
  assert.deepEqual(await ensureProjectLocal(real, (t) => said.push(t), { execFileImpl }), { ok: true });
  assert.equal(calls.length, 0);
  assert.equal(said.length, 0);
});

test('NEO3_T7_TIER=off: a symlink is left alone', async () => {
  const { link } = await world();
  const { calls, execFileImpl } = stub({});
  process.env.NEO3_T7_TIER = 'off';
  try {
    assert.deepEqual(await ensureProjectLocal(link, () => {}, { execFileImpl }), { ok: true });
  } finally {
    delete process.env.NEO3_T7_TIER;
  }
  assert.equal(calls.length, 0);
});

test('a missing path is not a link: ok', async () => {
  const { execFileImpl, calls } = stub({});
  assert.deepEqual(await ensureProjectLocal('/nonexistent/zzz', () => {}, { execFileImpl }), { ok: true });
  assert.equal(calls.length, 0);
});

test('a symlink: two messages around restore, 15 min timeout, ok', async () => {
  const { link } = await world();
  const { calls, execFileImpl } = stub({ stdout: JSON.stringify({ restored: true, seconds: 42, message: 'ok' }) });
  const said: string[] = [];
  assert.deepEqual(await ensureProjectLocal(link, (t) => said.push(t), { execFileImpl }), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, '/usr/bin/python3');
  assert.deepEqual(calls[0].args.slice(1), ['restore', link, '--json']);
  assert.equal(calls[0].timeout, 15 * 60 * 1000);
  assert.equal(said.length, 2);
  assert.match(said[0], /Проект на T7 — возвращаю на мак/);
  assert.match(said[1], /вернул на мак \(42 с\)/);
  assert.match(said[1], /node_modules/);
});

test('exit code 4: T7 not connected', async () => {
  const { link } = await world();
  const { execFileImpl } = stub({ error: { code: 4 } });
  assert.deepEqual(await ensureProjectLocal(link, () => {}, { execFileImpl }), {
    ok: false,
    message: 'Проект на T7, а T7 не подключён — подключи диск',
  });
});

test('other failure and timeout give a short reason', async () => {
  const { link } = await world();
  const failed = await ensureProjectLocal(link, () => {}, { execFileImpl: stub({ error: { code: 1 } }).execFileImpl });
  assert.equal(failed.ok, false);
  assert.match((failed as { message: string }).message, /не удалось вернуть/i);
  const timedOut = await ensureProjectLocal(link, () => {}, { execFileImpl: stub({ error: { killed: true, signal: 'SIGTERM' } }).execFileImpl });
  assert.equal(timedOut.ok, false);
  assert.match((timedOut as { message: string }).message, /15 мин/);
});

test('exit 0 with restored:false: already local, ok, no second message', async () => {
  const { link } = await world();
  const { execFileImpl } = stub({ stdout: JSON.stringify({ restored: false, seconds: 0, message: 'Проект уже на маке' }) });
  const said: string[] = [];
  assert.deepEqual(await ensureProjectLocal(link, (t) => said.push(t), { execFileImpl }), { ok: true });
  assert.equal(said.length, 1);
});

test('exit 1 or 2: the script message from the JSON is the reason', async () => {
  const { link } = await world();
  for (const code of [1, 2]) {
    const { execFileImpl } = stub({ stdout: JSON.stringify({ restored: false, seconds: 1, message: 'сверка не сошлась' }), error: { code } });
    const result = await ensureProjectLocal(link, () => {}, { execFileImpl });
    assert.equal(result.ok, false);
    assert.match((result as { message: string }).message, /сверка не сошлась/);
  }
});

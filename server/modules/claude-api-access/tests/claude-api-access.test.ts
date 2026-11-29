import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { CLAUDE_API_KEY_NAME, readClaudeApiAccess } from '@/shared/claude-api-access.js';
import {
  checkKeyWithProvider,
  createClaudeApiAccessRouter,
  createClaudeApiAccessService,
} from '@/modules/claude-api-access/index.js';

const FAKE_KEY = 'sk-or-v1-fakefakefakefakefakefakefake0000';

function setup(answer: number | 'network' = 200) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neo3-claude-api-svc-'));
  const configFile = path.join(dir, 'cloudcli', 'claude-api-access.json');
  const secretsFile = path.join(dir, '.secrets.env');
  fs.writeFileSync(secretsFile, 'OTHER_KEY=keep-me\n', { mode: 0o600 });
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    if (answer === 'network') throw new Error('offline');
    return new Response('{}', { status: answer });
  }) as unknown as typeof fetch;
  const service = createClaudeApiAccessService({ configFile, secretsFile, fetchImpl });
  return { dir, configFile, secretsFile, calls, service };
}

test('save → key in the secrets file, choice in the config, run sees the access', async () => {
  const { configFile, secretsFile, calls, service } = setup(200);
  const result = await service.save({ provider: 'openrouter', key: ` ${FAKE_KEY} `, models: { sonnet: 'anthropic/claude-sonnet-5' } });

  assert.equal(result.enabled, true);
  assert.equal(result.keySaved, true);
  assert.equal(result.keyCheck, 'ok');
  assert.equal(JSON.stringify(result).includes(FAKE_KEY), false, 'the status never carries the key');
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/key');
  assert.equal(calls[1].url, 'https://openrouter.ai/api/v1/messages');
  assert.deepEqual(result.modelCheck, { state: 'ok', model: 'anthropic/claude-sonnet-5' });

  const config = fs.readFileSync(configFile, 'utf8');
  assert.equal(config.includes(FAKE_KEY), false, 'the config file holds no key');
  assert.equal(fs.statSync(configFile).mode & 0o777, 0o600);
  const secrets = fs.readFileSync(secretsFile, 'utf8');
  assert.match(secrets, /OTHER_KEY=keep-me/);
  assert.match(secrets, new RegExp(`${CLAUDE_API_KEY_NAME}=${FAKE_KEY}`));

  const access = readClaudeApiAccess({ configFile, secretsFile });
  assert.equal(access?.models.sonnet, 'anthropic/claude-sonnet-5');
  assert.equal(access?.key, FAKE_KEY);
});

test('a key the provider refuses is not saved', async () => {
  const { configFile, secretsFile, service } = setup(401);
  await assert.rejects(service.save({ provider: 'openrouter', key: FAKE_KEY }), { code: 'KEY_REJECTED' });
  assert.equal(fs.existsSync(configFile), false);
  assert.equal(fs.readFileSync(secretsFile, 'utf8').includes(FAKE_KEY), false);
});

test('provider unreachable → saved, marked unverified', async () => {
  const { service } = setup('network');
  const result = await service.save({ provider: 'anthropic', key: 'sk-ant-api03-fake' });
  assert.equal(result.keyCheck, 'unverified');
  assert.equal(result.enabled, true);
});

test('Anthropic check uses x-api-key, not a bearer token', async () => {
  const seen: Array<Record<string, string>> = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    seen.push(init?.headers as Record<string, string>);
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal(await checkKeyWithProvider('anthropic', 'sk-ant-x', fetchImpl), 'ok');
  assert.equal(seen[0]['x-api-key'], 'sk-ant-x');
  assert.equal(seen[0].Authorization, undefined);
});

test('no key anywhere → refused; switching provider demands the new key', async () => {
  const { service } = setup(200);
  await assert.rejects(service.save({ provider: 'openrouter' }), { code: 'KEY_REQUIRED' });
  await service.save({ provider: 'openrouter', key: FAKE_KEY });
  // Same provider: the saved key is enough to change models.
  const again = await service.save({ provider: 'openrouter', models: { opus: 'anthropic/claude-opus-5' } });
  assert.equal(again.models.opus, 'anthropic/claude-opus-5');
  await assert.rejects(service.save({ provider: 'anthropic' }), { code: 'KEY_REQUIRED' });
});

test('bad input is refused with fixed texts', async () => {
  const { service } = setup(200);
  await assert.rejects(service.save({ provider: 'openai', key: FAKE_KEY }), { code: 'BAD_PROVIDER' });
  await assert.rejects(service.save({ provider: 'openrouter', key: 'two words' }), { code: 'BAD_KEY' });
  await assert.rejects(
    service.save({ provider: 'openrouter', key: FAKE_KEY, models: { opus: 'no slash' } }),
    { code: 'BAD_MODEL' },
  );
});

test('disable → back to the subscription, the key stays for later', async () => {
  const { configFile, secretsFile, service } = setup(200);
  await service.save({ provider: 'openrouter', key: FAKE_KEY });
  const off = await service.disable();
  assert.equal(off.enabled, false);
  assert.equal(off.keySaved, true);
  assert.equal(readClaudeApiAccess({ configFile, secretsFile }), null);
  // Switching back on needs no key re-typed.
  const on = await service.save({ provider: 'openrouter' });
  assert.equal(on.enabled, true);
});

test('HTTP: GET/PUT/DELETE never echo the key, errors are {error, code}', async (t) => {
  const { service } = setup(200);
  const app = express();
  app.use(express.json());
  app.use('/api/claude-api-access', createClaudeApiAccessRouter(service));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/claude-api-access`;

  const bad = await fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'openrouter' }) });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { code?: string }).code, 'KEY_REQUIRED');

  const put = await fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'openrouter', key: FAKE_KEY }) });
  const putText = await put.text();
  assert.equal(put.status, 200);
  assert.equal(putText.includes(FAKE_KEY), false);

  const get = await fetch(base);
  const status = (await get.json()) as { enabled?: boolean; keySaved?: boolean };
  assert.equal(status.enabled, true);
  assert.equal(status.keySaved, true);

  const del = await fetch(base, { method: 'DELETE' });
  assert.equal(((await del.json()) as { enabled?: boolean }).enabled, false);
});

test('model refused by its provider (403) → still saved, reported as refused', async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neo3-claude-api-model-'));
  const fetchImpl = (async (url: string) => new Response('{}', { status: url.endsWith('/messages') ? 403 : 200 })) as unknown as typeof fetch;
  const service = createClaudeApiAccessService({
    configFile: path.join(dir, 'c.json'),
    secretsFile: path.join(dir, '.secrets.env'),
    fetchImpl,
  });
  const result = await service.save({ provider: 'openrouter', key: FAKE_KEY });
  assert.equal(result.enabled, true);
  assert.equal(result.modelCheck?.state, 'refused');
});

test('Anthropic key → no OpenRouter model probe', async () => {
  const { calls, service } = setup(200);
  const result = await service.save({ provider: 'anthropic', key: 'sk-ant-api03-fake' });
  assert.equal(result.modelCheck, null);
  assert.equal(calls.length, 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GeminiProviderAuth,
  TransientAuthCheckError,
  isTransientAuthCheckError,
  type AgyAuthCommandResult,
} from '@/modules/providers/list/gemini/gemini-auth.provider.js';
import { createProviderAuthService } from '@/modules/providers/services/provider-auth.service.js';

const okResult = (stdout: string): AgyAuthCommandResult => ({
  stdout,
  stderr: '',
  exitCode: 0,
  signal: null,
  errorCode: null,
  killed: false,
});

const timeoutResult = (): AgyAuthCommandResult => ({
  stdout: '',
  stderr: '',
  exitCode: null,
  signal: 'SIGTERM',
  errorCode: 'ETIMEDOUT',
  killed: true,
  errorMessage: 'Command timed out',
});

const signedOutResult = (): AgyAuthCommandResult => ({
  stdout: 'Not signed in. Run `agy login` to authenticate.\n',
  stderr: '',
  exitCode: 1,
  signal: null,
  errorCode: null,
  killed: false,
});

const enoentResult = (): AgyAuthCommandResult => ({
  stdout: '',
  stderr: '',
  exitCode: null,
  signal: null,
  errorCode: 'ENOENT',
  killed: false,
  errorMessage: 'spawn agy ENOENT',
});

test('GeminiProviderAuth reports authenticated oauth login from agy login --status', async () => {
  let seenEnv: NodeJS.ProcessEnv | undefined;
  const auth = new GeminiProviderAuth(
    async (_cliPath, args, env) => {
      assert.deepEqual(args, ['login', '--status']);
      seenEnv = env;
      return okResult('Signed in as user@example.com (Google OAuth).\n');
    },
    async (base) => ({ ...base, HTTPS_PROXY: 'http://127.0.0.1:12809' }),
    0,
  );

  const status = await auth.getStatus();
  assert.equal(status.installed, true);
  assert.equal(status.authenticated, true);
  assert.equal(status.email, 'user@example.com');
  assert.equal(status.method, 'oauth');
  assert.equal(seenEnv?.HTTPS_PROXY, 'http://127.0.0.1:12809');
});

test('GeminiProviderAuth retries once on timeout and succeeds on second attempt', async () => {
  let calls = 0;
  const auth = new GeminiProviderAuth(
    async () => {
      calls += 1;
      return calls === 1
        ? timeoutResult()
        : okResult('Signed in as user@example.com (Google OAuth).\n');
    },
    async (base) => base ?? {},
    0,
  );

  const status = await auth.getStatus();
  assert.equal(calls, 2);
  assert.equal(status.authenticated, true);
  assert.equal(status.email, 'user@example.com');
});

test('GeminiProviderAuth throws TransientAuthCheckError when both attempts time out', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  let calls = 0;
  try {
    const auth = new GeminiProviderAuth(
      async () => {
        calls += 1;
        return timeoutResult();
      },
      async (base) => base ?? {},
      0,
    );

    await assert.rejects(
      () => auth.getStatus(),
      (error: unknown) => isTransientAuthCheckError(error) && error instanceof TransientAuthCheckError,
    );
    assert.equal(calls, 2);
  } finally {
    if (previousKey !== undefined) process.env.GEMINI_API_KEY = previousKey;
  }
});

test('GeminiProviderAuth does not retry an explicit signed-out response', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  let calls = 0;
  try {
    const auth = new GeminiProviderAuth(
      async () => {
        calls += 1;
        return signedOutResult();
      },
      async (base) => base ?? {},
      0,
    );

    const status = await auth.getStatus();
    assert.equal(calls, 1);
    assert.equal(status.installed, true);
    assert.equal(status.authenticated, false);
  } finally {
    if (previousKey !== undefined) process.env.GEMINI_API_KEY = previousKey;
  }
});

test('GeminiProviderAuth reports not installed on ENOENT', async () => {
  const auth = new GeminiProviderAuth(
    async () => enoentResult(),
    async (base) => base ?? {},
    0,
  );

  const status = await auth.getStatus();
  assert.equal(status.installed, false);
  assert.equal(status.authenticated, false);
});

test('providerAuthService retains last known good status on transient failure when useCache is true', async () => {
  let clock = 1_000_000;
  let shouldTimeout = false;
  const service = createProviderAuthService({
    now: () => clock,
    resolveProvider: () => ({
      auth: {
        async getStatus() {
          if (shouldTimeout) {
            throw new TransientAuthCheckError('Antigravity auth check timed out', { installed: true });
          }
          return {
            installed: true,
            provider: 'gemini',
            authenticated: true,
            email: 'user@example.com',
            method: 'oauth',
          };
        },
      },
    }),
  });

  const initial = await service.getProviderAuthStatus('gemini', { useCache: true });
  assert.equal(initial.authenticated, true);

  // Expire the 60s cache, then simulate a transient timeout.
  clock += 65_000;
  shouldTimeout = true;
  const retained = await service.getProviderAuthStatus('gemini', { useCache: true });
  assert.equal(retained.authenticated, true);
  assert.equal(retained.email, 'user@example.com');

  // Direct status check (Settings) reports the transient error without poisoning cache.
  const direct = await service.getProviderAuthStatus('gemini', { useCache: false });
  assert.equal(direct.authenticated, false);
  assert.match(direct.error ?? '', /timed out/i);

  // Cached `/models` check still sees the retained authenticated status.
  const stillRetained = await service.getProviderAuthStatus('gemini', { useCache: true });
  assert.equal(stillRetained.authenticated, true);
});

test('providerAuthService rethrows transient failure on cold cache when useCache is true so /models omits auth', async () => {
  const service = createProviderAuthService({
    resolveProvider: () => ({
      auth: {
        async getStatus() {
          throw new TransientAuthCheckError('Antigravity auth check timed out', { installed: true });
        },
      },
    }),
  });

  await assert.rejects(
    () => service.getProviderAuthStatus('gemini', { useCache: true }),
    (error: unknown) => isTransientAuthCheckError(error),
  );
});

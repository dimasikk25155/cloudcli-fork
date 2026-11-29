import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CLAUDE_API_KEY_NAME,
  DEFAULT_OPENROUTER_MODELS,
  OPENROUTER_BASE_URL,
  applyClaudeApiEnv,
  claudeFamilyOf,
  readClaudeApiAccess,
  readClaudeApiKey,
  resolveClaudeApiModel,
} from '@/shared/claude-api-access.js';

// «Claude без подписки»: what a Claude run receives once the owner put an API
// key in Settings. The OpenRouter contract is the documented one: base URL
// without /v1, key in ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY explicitly empty.

const FAKE_KEY = 'sk-or-v1-fakefakefakefakefakefakefake0000';

function tmpFiles(config: unknown, secrets: string | null) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neo3-claude-api-'));
  const configFile = path.join(dir, 'claude-api-access.json');
  const secretsFile = path.join(dir, '.secrets.env');
  if (config !== null) fs.writeFileSync(configFile, typeof config === 'string' ? config : JSON.stringify(config));
  if (secrets !== null) fs.writeFileSync(secretsFile, secrets);
  return { configFile, secretsFile };
}

test('nothing configured → no API access, the subscription runs as before', () => {
  assert.equal(readClaudeApiAccess(tmpFiles(null, null)), null);
  assert.equal(readClaudeApiAccess(tmpFiles('{broken', `${CLAUDE_API_KEY_NAME}=${FAKE_KEY}\n`)), null);
});

test('switched on but the key line is missing → no API access', () => {
  const files = tmpFiles({ enabled: true, provider: 'openrouter' }, 'OTHER=1\n');
  assert.equal(readClaudeApiAccess(files), null);
});

test('switched off keeps the key but gives no access', () => {
  const files = tmpFiles({ enabled: false, provider: 'openrouter' }, `${CLAUDE_API_KEY_NAME}=${FAKE_KEY}\n`);
  assert.equal(readClaudeApiAccess(files), null);
  assert.equal(readClaudeApiKey(files.secretsFile), FAKE_KEY);
});

test('switched on with a key → provider, default models and the key', () => {
  const files = tmpFiles(
    { enabled: true, provider: 'openrouter', models: { sonnet: 'openai/gpt-6', opus: 'bad model id' } },
    `# keys\nexport ${CLAUDE_API_KEY_NAME}='${FAKE_KEY}'\n`,
  );
  const access = readClaudeApiAccess(files);
  assert.ok(access);
  assert.equal(access.provider, 'openrouter');
  assert.equal(access.key, FAKE_KEY);
  assert.equal(access.models.sonnet, 'openai/gpt-6');
  // An invalid id never reaches the CLI: the default stands in for it.
  assert.equal(access.models.opus, DEFAULT_OPENROUTER_MODELS.opus);
});

test('claudeFamilyOf recognises Neo3 aliases and full Claude ids', () => {
  assert.equal(claudeFamilyOf('opus[1m]'), 'opus');
  assert.equal(claudeFamilyOf('sonnet[1m]'), 'sonnet');
  assert.equal(claudeFamilyOf('fable'), 'fable');
  assert.equal(claudeFamilyOf('claude-sonnet-5-5'), 'sonnet');
  assert.equal(claudeFamilyOf('claude-haiku-5-5'), 'haiku');
  assert.equal(claudeFamilyOf('minimax-m3'), null);
});

test('OpenRouter: Neo3 model → the chosen OpenRouter id, [1m] kept where the window is 1M', () => {
  const access = { provider: 'openrouter' as const, models: DEFAULT_OPENROUTER_MODELS };
  assert.equal(resolveClaudeApiModel('opus[1m]', access), 'anthropic/claude-opus-5.5[1m]');
  assert.equal(resolveClaudeApiModel('sonnet', access), 'anthropic/claude-sonnet-5.5');
  assert.equal(resolveClaudeApiModel('fable', access), 'anthropic/claude-fable-5.2[1m]');
  assert.equal(resolveClaudeApiModel('something-else', access), 'something-else');
});

test('Anthropic key: the model id is left alone', () => {
  const access = { provider: 'anthropic' as const, models: DEFAULT_OPENROUTER_MODELS };
  assert.equal(resolveClaudeApiModel('opus[1m]', access), 'opus[1m]');
});

test('OpenRouter env: documented contract, competing logins removed, input untouched', () => {
  const env = {
    PATH: '/bin',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-should-go',
    ANTHROPIC_BASE_URL: 'https://elsewhere.example',
    ANTHROPIC_MODEL: 'stale',
  };
  const next = applyClaudeApiEnv(env, { provider: 'openrouter', models: DEFAULT_OPENROUTER_MODELS, key: FAKE_KEY });
  assert.equal(next.ANTHROPIC_BASE_URL, OPENROUTER_BASE_URL);
  assert.equal(next.ANTHROPIC_BASE_URL.endsWith('/v1'), false);
  assert.equal(next.ANTHROPIC_AUTH_TOKEN, FAKE_KEY);
  assert.equal(next.ANTHROPIC_API_KEY, '');
  assert.equal(next.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(next.ANTHROPIC_MODEL, undefined);
  assert.equal(next.ANTHROPIC_DEFAULT_SONNET_MODEL, 'anthropic/claude-sonnet-5.5[1m]');
  assert.equal(next.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'anthropic/claude-haiku-5.5');
  assert.equal(next.PATH, '/bin');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-should-go');
});

test('Anthropic env: only ANTHROPIC_API_KEY, no foreign base URL or token', () => {
  const next = applyClaudeApiEnv(
    { ANTHROPIC_AUTH_TOKEN: 'x', ANTHROPIC_BASE_URL: 'https://elsewhere.example' },
    { provider: 'anthropic', models: DEFAULT_OPENROUTER_MODELS, key: 'sk-ant-api03-fake' },
  );
  assert.equal(next.ANTHROPIC_API_KEY, 'sk-ant-api03-fake');
  assert.equal(next.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(next.ANTHROPIC_BASE_URL, undefined);
});

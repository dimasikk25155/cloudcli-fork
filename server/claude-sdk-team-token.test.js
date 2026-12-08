import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { mapCliOptionsToSDK } from './claude-sdk.js';

// Teammates sign in to Claude with the separate team token from the secrets
// file (`claude setup-token`), so the keychain can be closed to their runs.

const effortModels = { OPTIONS: [], DEFAULT: 'opus[1m]' };

test('jailed run with a closed keychain gets the team token; others do not', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-team-token-'));
  const previous = process.env.NEO3_SECRETS_FILE;
  t.after(async () => {
    if (previous === undefined) delete process.env.NEO3_SECRETS_FILE;
    else process.env.NEO3_SECRETS_FILE = previous;
    await rm(dir, { recursive: true, force: true });
  });
  process.env.NEO3_SECRETS_FILE = path.join(dir, 'secrets.env');
  await writeFile(process.env.NEO3_SECRETS_FILE, 'NEO3_TEAM_CLAUDE_TOKEN=sk-ant-oat01-team\n');

  const jailed = mapCliOptionsToSDK({
    model: 'opus[1m]', effortModels, claudeApiAccess: null, jail: { root: dir, keychainClosed: true },
  });
  assert.equal(jailed.env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-team');
  assert.equal(jailed.env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');

  // Keychain still open (no token when the jail was built): own sign-in.
  const open = mapCliOptionsToSDK({ model: 'opus[1m]', effortModels, claudeApiAccess: null, jail: { root: dir } });
  assert.equal(open.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);

  // Dima's own runs never carry the team token.
  const dima = mapCliOptionsToSDK({ model: 'opus[1m]', effortModels, claudeApiAccess: null });
  assert.equal(dima.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);

  // API-key route keeps its key.
  const api = mapCliOptionsToSDK({
    model: 'opus[1m]', effortModels, jail: { root: dir, keychainClosed: true },
    claudeApiAccess: { provider: 'anthropic', models: {}, key: 'sk-ant-api03-fake' },
  });
  assert.equal(api.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(api.env.ANTHROPIC_API_KEY, 'sk-ant-api03-fake');
});

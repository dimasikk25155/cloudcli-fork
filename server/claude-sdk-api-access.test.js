import assert from 'node:assert/strict';
import test from 'node:test';

import { mapCliOptionsToSDK } from './claude-sdk.js';

// «Claude без подписки»: with an API key set in Settings, a plain Claude chat
// goes out through it; Kimi/local/BYO keep their own endpoints. The access is
// passed through the `claudeApiAccess` seam so the test never reads real files.

const effortModels = { OPTIONS: [], DEFAULT: 'opus[1m]' };
const models = {
  opus: 'anthropic/claude-opus-5.5',
  sonnet: 'anthropic/claude-sonnet-5.5',
  haiku: 'anthropic/claude-haiku-5.5',
  fable: 'anthropic/claude-fable-5.2',
};
const openrouter = { provider: 'openrouter', models, key: 'sk-or-v1-fake' };

test('no access → the subscription route is untouched', () => {
  const options = mapCliOptionsToSDK({ model: 'opus[1m]', effortModels, claudeApiAccess: null });
  assert.equal(options.model, 'opus[1m]');
  assert.notEqual(options.env.ANTHROPIC_BASE_URL, 'https://openrouter.ai/api');
});

test('OpenRouter: model mapped, key as bearer, api key empty, Neo3 marker kept', () => {
  const options = mapCliOptionsToSDK({ model: 'sonnet[1m]', effortModels, claudeApiAccess: openrouter });
  assert.equal(options.model, 'anthropic/claude-sonnet-5.5[1m]');
  assert.equal(options.env.ANTHROPIC_BASE_URL, 'https://openrouter.ai/api');
  assert.equal(options.env.ANTHROPIC_AUTH_TOKEN, 'sk-or-v1-fake');
  assert.equal(options.env.ANTHROPIC_API_KEY, '');
  assert.equal(options.env.NEO3_SESSION, '1');
});

test('Anthropic key: same model, ANTHROPIC_API_KEY set', () => {
  const options = mapCliOptionsToSDK({
    model: 'opus[1m]',
    effortModels,
    claudeApiAccess: { provider: 'anthropic', models, key: 'sk-ant-api03-fake' },
  });
  assert.equal(options.model, 'opus[1m]');
  assert.equal(options.env.ANTHROPIC_API_KEY, 'sk-ant-api03-fake');
});

test('a local model keeps its own endpoint even when the API key route is on', () => {
  const options = mapCliOptionsToSDK({ model: 'local-qwen36-35b', effortModels, claudeApiAccess: openrouter });
  assert.equal(options.model, 'qwen36-uncensored');
  assert.notEqual(options.env.ANTHROPIC_BASE_URL, 'https://openrouter.ai/api');
});

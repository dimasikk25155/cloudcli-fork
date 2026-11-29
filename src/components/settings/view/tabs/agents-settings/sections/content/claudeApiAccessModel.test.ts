import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildSavePayload,
  describeSaveResult,
  describeStatus,
  formFromStatus,
  validateForm,
  type ClaudeApiAccessStatus,
} from './claudeApiAccessModel.js';

const defaults = {
  opus: 'anthropic/claude-opus-5.5',
  sonnet: 'anthropic/claude-sonnet-5.5',
  haiku: 'anthropic/claude-haiku-5.5',
  fable: 'anthropic/claude-fable-5.2',
};
const off: ClaudeApiAccessStatus = { enabled: false, provider: 'openrouter', models: defaults, defaults, keySaved: false, updatedAt: null };

test('first save needs a key; a saved key of the same provider is enough', () => {
  const form = formFromStatus(off);
  assert.match(validateForm(form, off) ?? '', /OpenRouter/);
  assert.equal(validateForm({ ...form, key: 'sk-or-v1-x' }, off), null);
  const saved = { ...off, keySaved: true };
  assert.equal(validateForm(form, saved), null);
  assert.match(validateForm({ ...form, provider: 'anthropic' }, saved) ?? '', /Anthropic/);
});

test('bad OpenRouter model id is caught before sending', () => {
  const form = { ...formFromStatus(off), key: 'sk-or-v1-x', models: { ...defaults, sonnet: 'claude sonnet' } };
  assert.match(validateForm(form, off) ?? '', /Sonnet/);
});

test('payload: empty key not sent, models only for OpenRouter', () => {
  assert.deepEqual(Object.keys(buildSavePayload({ provider: 'openrouter', key: ' ', models: defaults })), ['provider', 'models']);
  assert.deepEqual(buildSavePayload({ provider: 'anthropic', key: 'sk-ant-x', models: defaults }), { provider: 'anthropic', key: 'sk-ant-x' });
});

test('status line says whether the subscription or the key is used', () => {
  assert.match(describeStatus(off), /по подписке/);
  assert.match(describeStatus({ ...off, enabled: true, keySaved: true }), /через OpenRouter/);
});

test('a refused model is a warning with a way out', () => {
  const result = describeSaveResult({
    ...off, enabled: true, keySaved: true, keyCheck: 'ok', modelCheck: { state: 'refused', model: defaults.sonnet },
  });
  assert.equal(result.tone, 'warn');
  assert.match(result.text, /403/);
  assert.match(result.text, /deepseek/);
  assert.equal(describeSaveResult({ ...off, enabled: true, keySaved: true, keyCheck: 'ok', modelCheck: { state: 'ok', model: 'x' } }).tone, 'ok');
});

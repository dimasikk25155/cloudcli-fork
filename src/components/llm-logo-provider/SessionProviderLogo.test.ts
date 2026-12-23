import assert from 'node:assert/strict';
import test from 'node:test';

import { isQwenModel, resolveLogoProvider } from './SessionProviderLogo';

test('isQwenModel recognizes local and raw Ollama Qwen model ids only', () => {
  assert.equal(isQwenModel('local-qwen36-35b'), true);
  assert.equal(isQwenModel('local-qwen35-9b'), true);
  assert.equal(isQwenModel('qwen36-uncensored'), true);
  assert.equal(isQwenModel('qwen35-agent'), true);
  assert.equal(isQwenModel('opus[1m]'), false);
  assert.equal(isQwenModel('grok-4.7'), false);
  assert.equal(isQwenModel('gemini-4-neon'), false);
  assert.equal(isQwenModel(null), false);
  assert.equal(isQwenModel(undefined), false);
});

test('resolveLogoProvider swaps Claude icon for Qwen on local Qwen models', () => {
  assert.equal(resolveLogoProvider('claude', 'local-qwen36-35b'), 'qwen');
  assert.equal(resolveLogoProvider('claude', 'qwen36-uncensored'), 'qwen');
  assert.equal(resolveLogoProvider('claude', 'local-qwen35-9b'), 'qwen');
  assert.equal(resolveLogoProvider('qwen'), 'qwen');
  assert.equal(resolveLogoProvider('claude', 'opus[1m]'), 'claude');
  assert.equal(resolveLogoProvider('claude', undefined), 'claude');
  assert.equal(resolveLogoProvider('grok', 'local-qwen36-35b'), 'grok');
  assert.equal(resolveLogoProvider('gemini', 'gemini-4-neon'), 'gemini');
});

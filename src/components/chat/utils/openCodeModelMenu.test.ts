import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMPOSER_MODEL_GROUP_LABELS,
  listProviderInComposer,
  openCodeVoiceCommand,
} from './openCodeModelMenu.js';

test('OpenCode stays out of the composer until asked', () => {
  assert.equal(listProviderInComposer('opencode', false), false);
  assert.equal(listProviderInComposer('opencode', true), true);
  assert.equal(listProviderInComposer('grok', false), true);
  assert.equal(listProviderInComposer('claude', false), true);
  assert.equal(listProviderInComposer('codex', false), true);
});

test('shown OpenCode models have their own category, not xAI', () => {
  assert.equal(COMPOSER_MODEL_GROUP_LABELS.opencode, 'OpenCode');
  assert.equal(COMPOSER_MODEL_GROUP_LABELS.grok, 'xAI');
});

test('a voice phrase shows or hides the OpenCode list', () => {
  assert.equal(openCodeVoiceCommand('Покажи опенкод'), 'show');
  assert.equal(openCodeVoiceCommand('покажи модели open code.'), 'show');
  assert.equal(openCodeVoiceCommand('прими opencode'), 'show');
  assert.equal(openCodeVoiceCommand('ну включи мне список опенкод'), 'show');
  assert.equal(openCodeVoiceCommand('скрой опенкод'), 'hide');
  assert.equal(openCodeVoiceCommand('выключи модели OpenCode'), 'hide');
  assert.equal(openCodeVoiceCommand('напиши пост и покажи опенкод'), null);
  assert.equal(openCodeVoiceCommand('Grok 4.7'), null);
});

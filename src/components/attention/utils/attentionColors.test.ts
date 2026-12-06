import assert from 'node:assert/strict';
import test from 'node:test';

import { ATTENTION_DOT_COLOR, ATTENTION_TEXT_COLOR } from './attentionColors';

test('светофор: жёлтый — работает, оранжевый — ждёт, зелёный — готово, красный — упало', () => {
  assert.match(ATTENTION_DOT_COLOR.working, /yellow/);
  assert.match(ATTENTION_DOT_COLOR.waiting, /orange/);
  assert.match(ATTENTION_DOT_COLOR.done, /emerald/);
  assert.match(ATTENTION_DOT_COLOR.failed, /destructive/);
  assert.equal(new Set(Object.values(ATTENTION_DOT_COLOR)).size, 4);
  assert.equal(new Set(Object.values(ATTENTION_TEXT_COLOR)).size, 4);
});

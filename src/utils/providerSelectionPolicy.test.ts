import assert from 'node:assert/strict';
import test from 'node:test';

import {
  canonicalGeminiModel,
  geminiEffortFromLegacyModel,
  isSelectableModel,
  selectableModels,
} from './providerSelectionPolicy.js';

const geminiCatalog = {
  DEFAULT: 'gemini-4-hydrogen',
  OPTIONS: [
    { value: 'gemini-4-hydrogen', label: 'Gemini 4' },
    { value: 'gemini-4-hydrogen-low', label: 'Gemini 4 (быстрая)' },
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4' },
    { value: 'gemini-2.5-pro', label: 'retired' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
  ],
};

test('the Gemini menu is one Gemini 4 row plus any later family, not four efforts', () => {
  assert.deepEqual(
    selectableModels('gemini', geminiCatalog).map((option) => option.value),
    ['gemini-4-hydrogen', 'claude-opus-4-6'],
  );
  assert.equal(isSelectableModel('gemini', { value: 'gemini-4-hydrogen-xhigh' }), false);
  assert.equal(isSelectableModel('gemini', { value: 'gemini-3.5-flash' }), false);
});

test('an old Gemini 4 effort id becomes the one model and keeps its level', () => {
  assert.equal(canonicalGeminiModel('gemini-4-hydrogen-low'), 'gemini-4-hydrogen');
  assert.equal(geminiEffortFromLegacyModel('gemini-4-hydrogen-low'), 'low');
  assert.equal(canonicalGeminiModel('gemini-4-hydrogen'), 'gemini-4-hydrogen');
  assert.equal(geminiEffortFromLegacyModel('gemini-4-hydrogen'), null);
  assert.equal(geminiEffortFromLegacyModel('gemini-4-hydrogen-xhigh'), 'xhigh');
});

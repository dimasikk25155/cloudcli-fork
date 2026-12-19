import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clampPulseWidth,
  DEFAULT_HOME_BOARD_CONFIG,
  normalizeHomeBoardConfig,
  PULSE_MAX_WIDTH,
  PULSE_MIN_WIDTH,
} from './homeBoardStore.js';

test('clampPulseWidth clamps values to [280, 440]', () => {
  assert.equal(clampPulseWidth(120), PULSE_MIN_WIDTH);
  assert.equal(clampPulseWidth(900), PULSE_MAX_WIDTH);
  assert.equal(clampPulseWidth(365.4), 365);
  assert.equal(clampPulseWidth('not-a-number'), DEFAULT_HOME_BOARD_CONFIG.pulseWidth);
});

test('normalizeHomeBoardConfig validates JSON string, deduplicates IDs, and falls back safely', () => {
  assert.equal(normalizeHomeBoardConfig('invalid-json'), null);
  assert.equal(normalizeHomeBoardConfig([]), null);

  const normalized = normalizeHomeBoardConfig(JSON.stringify({
    density: 'spacious',
    showPreview: false,
    projectOrder: ['a', 'b', 'a', ''],
    sessionOrderByProject: { a: ['s1', 's2', 's1'], bad: 'nope' },
    pinnedProjectIds: ['p1', 'p1'],
    pinnedSessionIds: ['s9'],
    pulseMode: 'closed',
    pulseWidth: 500,
  }));

  assert.deepEqual(normalized, {
    density: 'spacious',
    showPreview: false,
    projectOrder: ['a', 'b'],
    sessionOrderByProject: { a: ['s1', 's2'] },
    pinnedProjectIds: ['p1'],
    pinnedSessionIds: ['s9'],
    pulseMode: 'closed',
    pulseWidth: PULSE_MAX_WIDTH,
  });
});

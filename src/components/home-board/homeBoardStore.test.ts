import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CARD_MAX_H,
  CARD_MAX_W,
  CARD_MIN_H,
  CARD_MIN_W,
  clampCardRect,
  clampPulseWidth,
  DEFAULT_HOME_BOARD_CONFIG,
  deriveProjectOrderFromRects,
  normalizeHomeBoardConfig,
  PULSE_MAX_WIDTH,
  PULSE_MIN_WIDTH,
  shouldAdoptIncomingHomeBoardConfig,
  snapToGrid,
  stampHomeBoardConfig,
} from './homeBoardStore.js';

test('clampPulseWidth clamps values to [280, 440]', () => {
  assert.equal(clampPulseWidth(120), PULSE_MIN_WIDTH);
  assert.equal(clampPulseWidth(900), PULSE_MAX_WIDTH);
  assert.equal(clampPulseWidth(365.4), 365);
  assert.equal(clampPulseWidth('not-a-number'), DEFAULT_HOME_BOARD_CONFIG.pulseWidth);
});

test('snapToGrid and clampCardRect snap to 8px grid and enforce bounds', () => {
  assert.equal(snapToGrid(19), 16);
  assert.equal(snapToGrid(21), 24);
  assert.equal(snapToGrid(Number.NaN), 0);

  const fallback = { x: 16, y: 24, w: 328, h: 224 };
  assert.deepEqual(
    clampCardRect({ x: -30, y: 19, w: 100, h: 9999 }, fallback),
    { x: 0, y: 16, w: CARD_MIN_W, h: CARD_MAX_H },
  );
  assert.deepEqual(
    clampCardRect({ x: 35, y: -5, w: 1500, h: 40 }, fallback),
    { x: 32, y: 0, w: CARD_MAX_W, h: CARD_MIN_H },
  );
});

test('normalizeHomeBoardConfig validates JSON string, deduplicates IDs, and falls back safely', () => {
  assert.equal(normalizeHomeBoardConfig('invalid-json'), null);
  assert.equal(normalizeHomeBoardConfig([]), null);

  const normalized = normalizeHomeBoardConfig(JSON.stringify({
    density: 'spacious',
    showPreview: false,
    layoutMode: 'grid',
    cardRects: {
      p1: { x: 17, y: -4, w: 300, h: 190 },
      bad: { x: 'nope', y: 0, w: 300, h: 200 },
    },
    cardZOrder: ['p2', 'p1', 'p2', ''],
    projectOrder: ['a', 'b', 'a', ''],
    sessionOrderByProject: { a: ['s1', 's2', 's1'], bad: 'nope' },
    pinnedProjectIds: ['p1', 'p1'],
    pinnedSessionIds: ['s9'],
    pulseMode: 'closed',
    pulseWidth: 500,
  }));

  assert.deepEqual(normalized, {
    updatedAt: 0,
    density: 'spacious',
    showPreview: false,
    layoutMode: 'grid',
    cardRects: {
      p1: { x: 16, y: 0, w: 304, h: 192 },
    },
    cardZOrder: ['p2', 'p1'],
    projectOrder: ['a', 'b'],
    sessionOrderByProject: { a: ['s1', 's2'] },
    pinnedProjectIds: ['p1'],
    pinnedSessionIds: ['s9'],
    pulseMode: 'closed',
    pulseWidth: PULSE_MAX_WIDTH,
  });

  const withDefaults = normalizeHomeBoardConfig({ density: 'compact', updatedAt: 1700000000000 });
  assert.equal(withDefaults?.updatedAt, 1700000000000);
  assert.equal(withDefaults?.layoutMode, 'freeform');
  assert.deepEqual(withDefaults?.cardRects, {});
  assert.deepEqual(withDefaults?.cardZOrder, []);
});

test('stampHomeBoardConfig and shouldAdoptIncomingHomeBoardConfig prevent stale rollbacks', () => {
  const base = { ...DEFAULT_HOME_BOARD_CONFIG };
  const v1 = stampHomeBoardConfig(base, {
    ...base,
    cardRects: { p1: { x: 16, y: 0, w: 328, h: 200 } },
  }, 1000);
  assert.equal(v1.updatedAt, 1000);

  // Even if the clock does not advance, updatedAt strictly increases.
  const v2 = stampHomeBoardConfig(v1, {
    ...v1,
    cardRects: { p1: { x: 80, y: 0, w: 328, h: 200 } },
  }, 900);
  assert.equal(v2.updatedAt, 1001);

  assert.equal(shouldAdoptIncomingHomeBoardConfig(v1, v2), true);
  assert.equal(shouldAdoptIncomingHomeBoardConfig(v2, v1), false);
  assert.equal(shouldAdoptIncomingHomeBoardConfig(v2, v2), false);

  // Legacy (updatedAt=0) server config with real rects wins over empty default local config.
  const legacyServer = { ...base, cardRects: { p1: { x: 16, y: 0, w: 328, h: 200 } } };
  assert.equal(shouldAdoptIncomingHomeBoardConfig(base, legacyServer), true);
  assert.equal(shouldAdoptIncomingHomeBoardConfig(legacyServer, base), false);
});

test('deriveProjectOrderFromRects reads desktop freeform layout row by row, left to right', () => {
  const order = deriveProjectOrderFromRects({
    'tyres-kz': { x: 1552, y: 8, w: 328, h: 112 },
    'claude-agent': { x: 16, y: 0, w: 328, h: 280 },
    'tiktok-ads': { x: 1176, y: 8, w: 328, h: 280 },
    casamanuell: { x: 840, y: 0, w: 304, h: 304 },
    eurasia: { x: 440, y: 360, w: 328, h: 208 },
    consigliere: { x: 16, y: 360, w: 328, h: 168 },
    olya: { x: 1568, y: 416, w: 328, h: 240 },
    miho: { x: 1248, y: 960, w: 328, h: 160 },
  });

  assert.deepEqual(order, [
    'claude-agent',
    'casamanuell',
    'tiktok-ads',
    'tyres-kz',
    'consigliere',
    'eurasia',
    'olya',
    'miho',
  ]);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SIDEBAR_FONT_SCALE_DEFAULT,
  SIDEBAR_FONT_SCALE_MAX,
  SIDEBAR_FONT_SCALE_MIN,
  SIDEBAR_FONT_SCALE_STORAGE_KEY,
  clampSidebarFontScale,
  readSidebarFontScale,
  writeSidebarFontScale,
} from './sidebarFontScale.js';

const withStorage = (fn: (store: Map<string, string>) => void) => {
  const store = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    },
  });
  try {
    fn(store);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
};

test('clampSidebarFontScale: держит границы 85..135 с шагом 5', () => {
  assert.equal(clampSidebarFontScale(50), SIDEBAR_FONT_SCALE_MIN);
  assert.equal(clampSidebarFontScale(200), SIDEBAR_FONT_SCALE_MAX);
  assert.equal(clampSidebarFontScale(112), 110);
  assert.equal(clampSidebarFontScale(113), 115);
  assert.equal(clampSidebarFontScale('abc'), SIDEBAR_FONT_SCALE_DEFAULT);
});

test('read/writeSidebarFontScale: хранит в localStorage и удаляет при 100%', () => {
  withStorage((store) => {
    assert.equal(readSidebarFontScale(), SIDEBAR_FONT_SCALE_DEFAULT);
    assert.equal(writeSidebarFontScale(115), 115);
    assert.equal(store.get(SIDEBAR_FONT_SCALE_STORAGE_KEY), '115');
    assert.equal(readSidebarFontScale(), 115);

    assert.equal(writeSidebarFontScale(SIDEBAR_FONT_SCALE_DEFAULT), SIDEBAR_FONT_SCALE_DEFAULT);
    assert.equal(store.has(SIDEBAR_FONT_SCALE_STORAGE_KEY), false);
    assert.equal(readSidebarFontScale(), SIDEBAR_FONT_SCALE_DEFAULT);
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_INBOX_DEFAULT_WIDTH,
  SIDEBAR_INBOX_MAX_WIDTH,
  SIDEBAR_INBOX_MIN_WIDTH,
  SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH,
  SIDEBAR_INBOX_RAIL_MAX_WIDTH,
  SIDEBAR_INBOX_RAIL_MIN_WIDTH,
  SIDEBAR_INBOX_RAIL_STORAGE_KEY,
  SIDEBAR_INBOX_WIDTH_STORAGE_KEY,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  clampInboxRailWidth,
  clampSidebarInboxWidth,
  clampSidebarWidth,
  inboxRailMaxWidthFor,
  inboxRailWidthForKey,
  parseStoredSidebarWidth,
  readInboxRailWidth,
  readSidebarInboxWidth,
  readSidebarWidth,
  sidebarInboxMaxWidthFor,
  sidebarInboxWidthForKey,
  sidebarMaxWidthFor,
  sidebarWidthForKey,
  writeInboxRailWidth,
  writeSidebarInboxWidth,
  writeSidebarWidth,
} from './sidebarWidth.js';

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

test('clampSidebarWidth: держит ширину между минимумом и максимумом', () => {
  assert.equal(clampSidebarWidth(100), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(5000), SIDEBAR_MAX_WIDTH);
  assert.equal(clampSidebarWidth(333.6), 334);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_DEFAULT_WIDTH);
});

test('clampSidebarWidth: в узком окне чату остаётся место', () => {
  assert.equal(sidebarMaxWidthFor(1920), SIDEBAR_MAX_WIDTH);
  assert.equal(sidebarMaxWidthFor(900), 900 - 480);
  assert.equal(clampSidebarWidth(560, 900), 420);
  // Совсем узкое окно — не меньше минимума.
  assert.equal(sidebarMaxWidthFor(600), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(400, 600), SIDEBAR_MIN_WIDTH);
});

test('parseStoredSidebarWidth: мусор и пусто — прежние 288', () => {
  assert.equal(parseStoredSidebarWidth(null), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(parseStoredSidebarWidth(''), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(parseStoredSidebarWidth('abc'), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(parseStoredSidebarWidth('400'), 400);
  assert.equal(parseStoredSidebarWidth('9999'), SIDEBAR_MAX_WIDTH);
});

test('read/writeSidebarWidth: запоминает на устройстве, обычная ширина — без записи', () => {
  withStorage((store) => {
    assert.equal(readSidebarWidth(), SIDEBAR_DEFAULT_WIDTH);
    writeSidebarWidth(420);
    assert.equal(store.get(SIDEBAR_WIDTH_STORAGE_KEY), '420');
    assert.equal(readSidebarWidth(), 420);
    writeSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    assert.equal(store.has(SIDEBAR_WIDTH_STORAGE_KEY), false);
    assert.equal(readSidebarWidth(), SIDEBAR_DEFAULT_WIDTH);
  });
});

test('readSidebarWidth: без localStorage — обычная ширина, без исключения', () => {
  assert.equal(readSidebarWidth(), SIDEBAR_DEFAULT_WIDTH);
});

test('sidebarWidthForKey: стрелки, Shift, Home/End, Enter', () => {
  assert.equal(sidebarWidthForKey('ArrowRight', 300, false), 316);
  assert.equal(sidebarWidthForKey('ArrowLeft', 300, true), 236);
  assert.equal(sidebarWidthForKey('ArrowLeft', 230, false), SIDEBAR_MIN_WIDTH);
  assert.equal(sidebarWidthForKey('Home', 400, false), SIDEBAR_MIN_WIDTH);
  assert.equal(sidebarWidthForKey('End', 300, false, 1000), 520);
  assert.equal(sidebarWidthForKey('Enter', 500, false), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(sidebarWidthForKey('a', 300, false), null);
});

test('clampSidebarInboxWidth и клавиатура для двухколоночного режима', () => {
  assert.equal(clampSidebarInboxWidth(100), SIDEBAR_INBOX_MIN_WIDTH);
  assert.equal(clampSidebarInboxWidth(5000), SIDEBAR_INBOX_MAX_WIDTH);
  assert.equal(clampSidebarInboxWidth(Number.NaN), SIDEBAR_INBOX_DEFAULT_WIDTH);
  assert.equal(sidebarInboxMaxWidthFor(1000), 520);
  assert.equal(clampSidebarInboxWidth(700, 1000), 520);

  assert.equal(sidebarInboxWidthForKey('ArrowRight', 500, false), 516);
  assert.equal(sidebarInboxWidthForKey('ArrowLeft', 540, true), 476);
  assert.equal(sidebarInboxWidthForKey('ArrowLeft', 500, true), SIDEBAR_INBOX_MIN_WIDTH);
  assert.equal(sidebarInboxWidthForKey('Home', 600, false), SIDEBAR_INBOX_MIN_WIDTH);
  assert.equal(sidebarInboxWidthForKey('End', 500, false, 1100), 620);
  assert.equal(sidebarInboxWidthForKey('Enter', 600, false), SIDEBAR_INBOX_DEFAULT_WIDTH);
  assert.equal(sidebarInboxWidthForKey('x', 500, false), null);
});

test('read/writeSidebarInboxWidth хранит ширину отдельно от дерева', () => {
  withStorage((store) => {
    assert.equal(readSidebarInboxWidth(), SIDEBAR_INBOX_DEFAULT_WIDTH);
    writeSidebarInboxWidth(610);
    assert.equal(store.get(SIDEBAR_INBOX_WIDTH_STORAGE_KEY), '610');
    assert.equal(readSidebarInboxWidth(), 610);
    writeSidebarInboxWidth(SIDEBAR_INBOX_DEFAULT_WIDTH);
    assert.equal(store.has(SIDEBAR_INBOX_WIDTH_STORAGE_KEY), false);
    assert.equal(readSidebarInboxWidth(), SIDEBAR_INBOX_DEFAULT_WIDTH);
  });
});

test('clampInboxRailWidth и клавиатура для внутренней колонки проектов', () => {
  assert.equal(clampInboxRailWidth(80), SIDEBAR_INBOX_RAIL_MIN_WIDTH);
  assert.equal(clampInboxRailWidth(999), SIDEBAR_INBOX_RAIL_MAX_WIDTH);
  assert.equal(clampInboxRailWidth(Number.NaN), SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH);
  // Контейнер 460px → минимум 220px остаётся списку сессий → максимум рейла 240px.
  assert.equal(inboxRailMaxWidthFor(460), 240);
  assert.equal(clampInboxRailWidth(300, 460), 240);

  assert.equal(inboxRailWidthForKey('ArrowRight', 260, false), 276);
  assert.equal(inboxRailWidthForKey('ArrowLeft', 240, true), SIDEBAR_INBOX_RAIL_MIN_WIDTH);
  assert.equal(inboxRailWidthForKey('Home', 250, false), SIDEBAR_INBOX_RAIL_MIN_WIDTH);
  assert.equal(inboxRailWidthForKey('End', 200, false, 500), 280);
  assert.equal(inboxRailWidthForKey('Enter', 300, false), SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH);
  assert.equal(inboxRailWidthForKey('z', 200, false), null);
});

test('read/writeInboxRailWidth хранит ширину рейла проектов отдельно', () => {
  withStorage((store) => {
    assert.equal(readInboxRailWidth(), SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH);
    writeInboxRailWidth(284);
    assert.equal(store.get(SIDEBAR_INBOX_RAIL_STORAGE_KEY), '284');
    assert.equal(readInboxRailWidth(), 284);
    writeInboxRailWidth(SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH);
    assert.equal(store.has(SIDEBAR_INBOX_RAIL_STORAGE_KEY), false);
    assert.equal(readInboxRailWidth(), SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH);
  });
});

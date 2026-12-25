import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SIDEBAR_AUTOHIDE_KEY,
  autoHideActive,
  isTextEntry,
  readSidebarAutoHide,
  shouldKeepOpen,
  writeSidebarAutoHide,
} from './sidebarAutoHide';

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    map,
  };
};

test('по умолчанию панель закреплена (автоскрытие выключено), on — автоскрытие', () => {
  const storage = memoryStorage();
  assert.equal(readSidebarAutoHide(storage), false);
  writeSidebarAutoHide(storage, true);
  assert.equal(storage.map.get(SIDEBAR_AUTOHIDE_KEY), 'on');
  assert.equal(readSidebarAutoHide(storage), true);
  writeSidebarAutoHide(storage, false);
  assert.equal(storage.map.get(SIDEBAR_AUTOHIDE_KEY), 'off');
  assert.equal(readSidebarAutoHide(storage), false);
});

test('нет хранилища или оно бросает — по умолчанию, без исключения', () => {
  assert.equal(readSidebarAutoHide(null), false);
  assert.equal(readSidebarAutoHide({ getItem: () => { throw new Error('denied'); } }), false);
  assert.doesNotThrow(() => writeSidebarAutoHide({ setItem: () => { throw new Error('quota'); } }, false));
});

test('работает только на компьютере с мышью и при включённой настройке', () => {
  assert.equal(autoHideActive({ enabled: true, isMobile: false, canHover: true }), true);
  assert.equal(autoHideActive({ enabled: false, isMobile: false, canHover: true }), false);
  assert.equal(autoHideActive({ enabled: true, isMobile: true, canHover: true }), false);
  assert.equal(autoHideActive({ enabled: true, isMobile: false, canHover: false }), false);
});

test('не прятать, пока тянут край или печатают в панели', () => {
  assert.equal(shouldKeepOpen({ resizing: false, typingInside: false }), false);
  assert.equal(shouldKeepOpen({ resizing: true, typingInside: false }), true);
  assert.equal(shouldKeepOpen({ resizing: false, typingInside: true }), true);
});

test('текстовое поле — поиск и переименование, не кнопки и галочки', () => {
  const el = (tagName: string, attrs: Record<string, string> = {}) =>
    ({ tagName, getAttribute: (name: string) => attrs[name] ?? null }) as unknown as Element;
  assert.equal(isTextEntry(el('INPUT')), true);
  assert.equal(isTextEntry(el('INPUT', { type: 'search' })), true);
  assert.equal(isTextEntry(el('INPUT', { type: 'checkbox' })), false);
  assert.equal(isTextEntry(el('TEXTAREA')), true);
  assert.equal(isTextEntry(el('BUTTON')), false);
  assert.equal(isTextEntry(el('DIV', { contenteditable: 'true' })), true);
  assert.equal(isTextEntry(null), false);
});

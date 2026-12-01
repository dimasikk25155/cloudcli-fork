import assert from 'node:assert/strict';
import test from 'node:test';

import { displayChatTitle, parseRelayTitle, relayChildTitle } from './relayRules.js';

test('continuation title is short «Upd», later steps are numbered', () => {
  assert.equal(relayChildTitle('Переезд с Mac на Windows'), 'Upd: Переезд с Mac на Windows');
  assert.equal(relayChildTitle('Upd: Переезд'), 'Upd 2: Переезд');
  assert.equal(relayChildTitle('Upd 2: Переезд'), 'Upd 3: Переезд');
  assert.equal(relayChildTitle('Продолжение: Переезд'), 'Upd 2: Переезд');
  assert.equal(relayChildTitle(''), 'Upd');
  assert.equal(relayChildTitle(null), 'Upd');
});

test('old «Продолжение: X» titles display as «Upd: X», others unchanged', () => {
  assert.equal(displayChatTitle('Продолжение: Переезд с Mac на Windows'), 'Upd: Переезд с Mac на Windows');
  assert.equal(displayChatTitle('Продолжение: Продолжение: Сайт'), 'Upd 2: Сайт');
  assert.equal(displayChatTitle('Продолжение: Upd: Сайт'), 'Upd 2: Сайт');
  assert.equal(relayChildTitle('Продолжение: Продолжение: Сайт'), 'Upd 3: Сайт');
  assert.equal(displayChatTitle('Сайт кафе'), 'Сайт кафе');
  assert.equal(displayChatTitle('Upd 2: Сайт'), 'Upd 2: Сайт');
  assert.equal(displayChatTitle('Updater fix: x'), 'Updater fix: x');
  assert.deepEqual(parseRelayTitle('Updater: x'), { topic: 'Updater: x', step: 0 });
});

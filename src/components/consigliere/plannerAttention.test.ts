import assert from 'node:assert/strict';
import test from 'node:test';

import { pickAllDeadlineItems, pickAttentionItems } from './plannerAttention.js';

test('picks overdue, today and next 3 days; skips farther events, far subs and cards', () => {
  const items = pickAttentionItems({
    events: [
      { row: 7, title: 'Соцзащита', date: '2026-09-01', time: '10:00', kind: 'overdue', when: '01.09 в 10:00' },
      { row: 4, title: 'Завтра', date: '2026-09-04', time: '', kind: 'upcoming', when: '04.09' },
      { row: 8, title: 'Сегодня', date: '2026-09-03', time: '', kind: 'due', when: '03.09' },
      { row: 11, title: 'Через неделю', date: '2026-09-10', time: '', kind: 'upcoming', when: '10.09' },
      { row: 12, title: 'Ровно через 3 дня', date: '2026-09-06', time: '', kind: 'upcoming', when: '06.09' },
    ],
    cards: [{ row: 2 }],
    subs: [
      { row: 3, name: 'Proxy', day: '5', amount: '199', daysLeft: 2, kind: 'upcoming' },
      { row: 5, name: 'Cursor', day: '10', amount: '20', daysLeft: 7, kind: 'upcoming' },
      { row: 6, name: 'Старая', day: '1', amount: '10', daysLeft: 28, kind: 'overdue' },
    ],
  }, '2026-09-03');

  assert.deepEqual(
    items.map((item) => item.key),
    ['event:7', 'event:4', 'event:8', 'event:12', 'sub:3', 'sub:6'],
  );
  assert.match(items[0].label, /Соцзащита/);
  assert.match(items.find((item) => item.key === 'sub:3')?.label || '', /Подписка «Proxy»/);
});

test('pickAllDeadlineItems returns full chronological list of events and cards', () => {
  const items = pickAllDeadlineItems({
    events: [
      { row: 8, title: 'Налог 2400 ₽', date: '2026-12-28', time: '10:00', kind: 'upcoming', when: '28.12 в 10:00' },
      { row: 9, title: 'Соцзащита', date: '2027-01-12', time: '10:00', kind: 'upcoming', when: '12.01 в 10:00' },
    ],
    cards: [
      { row: 3, name: 'Т-Банк', amount: '101139', dueDate: '2027-01-03', daysLeft: 20, nextPayDate: '', nextPayAmount: '', kind: 'upcoming' },
      { row: 2, name: 'Альфа', amount: '40000', dueDate: '2027-02-08', daysLeft: 56, nextPayDate: '2027-01-05', nextPayAmount: '', kind: 'upcoming' },
    ],
    subs: [],
  }, '2026-12-14');

  assert.deepEqual(
    items.map((item) => item.key),
    ['event:8', 'card:3', 'event:9', 'card:2'],
  );
  assert.deepEqual(
    items.filter((item) => item.within30Days).map((item) => item.key),
    ['event:8', 'card:3', 'event:9'],
  );
  assert.match(items[1].detail, /101[\s\u00a0]139 ₽/);
  assert.match(items[1].detail, /до 03\.01/);
  assert.match(items[3].detail, /мин\. платёж 05\.01/);
});

test('empty planner is a clean bell', () => {
  assert.deepEqual(pickAttentionItems(null), []);
  assert.deepEqual(pickAttentionItems({ events: [], subs: [] }), []);
  assert.deepEqual(pickAllDeadlineItems(null), []);
});

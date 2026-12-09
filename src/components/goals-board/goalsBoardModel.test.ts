import assert from 'node:assert/strict';
import test from 'node:test';

import type { BoardGoal } from '../../../shared/goals-board';

import { chatLabel, doneWhen, groupGoals, summarizeForChip } from './goalsBoardModel';

const goal = (id: string, text: string, projectId: string | null = null, extra: Partial<BoardGoal> = {}): BoardGoal => ({
  id,
  text,
  projectId,
  projectName: projectId ? `Проект ${projectId}` : null,
  sessionId: null,
  sessionTitle: null,
  createdAt: '2026-12-09T10:00:00.000Z',
  doneAt: null,
  ...extra,
});

test('группы: открытый проект первым, затем «Общее», затем остальные в порядке доски', () => {
  const goals = [goal('1', 'a', 'p2'), goal('2', 'b'), goal('3', 'c', 'p1'), goal('4', 'd', 'p2'), goal('5', 'e', 'p3')];
  const groups = groupGoals(goals, 'p1');
  assert.deepEqual(groups.map((group) => [group.title, group.current, group.goals.map((g) => g.id)]), [
    ['Проект p1', true, ['3']],
    ['Общее', false, ['2']],
    ['Проект p2', false, ['1', '4']],
    ['Проект p3', false, ['5']],
  ]);
});

test('без открытого проекта «Общее» идёт первым', () => {
  const groups = groupGoals([goal('1', 'a', 'p2'), goal('2', 'b')], null);
  assert.deepEqual(groups.map((group) => group.key), ['general', 'project:p2']);
  assert.deepEqual(groupGoals([], 'p1'), []);
});

test('значок: всего, в проекте и первая задача — проекта, иначе общая, иначе любая', () => {
  const board = { open: [goal('1', 'чужая', 'p2'), goal('2', 'общая'), goal('3', 'своя', 'p1')], done: [] };
  assert.deepEqual(summarizeForChip(board, 'p1'), { total: 3, inProject: 1, headline: 'своя' });
  assert.deepEqual(summarizeForChip(board, 'p9'), { total: 3, inProject: 0, headline: 'общая' });
  assert.deepEqual(summarizeForChip({ open: [goal('1', 'чужая', 'p2')], done: [] }, null), { total: 1, inProject: 0, headline: 'чужая' });
  assert.deepEqual(summarizeForChip({ open: [], done: [] }, 'p1'), { total: 0, inProject: 0, headline: null });
});

test('подпись чата: своё имя, иначе известное клиенту, иначе «чат»', () => {
  assert.equal(chatLabel({ sessionTitle: 'Доска' }, 'другое'), 'Доска');
  assert.equal(chatLabel({ sessionTitle: null }, '  Шины  '), 'Шины');
  assert.equal(chatLabel({ sessionTitle: null }), 'чат');
});

test('когда сделано: сегодня с временем, вчера, иначе дата', () => {
  const now = new Date(2026, 11, 9, 15, 0);
  assert.match(doneWhen(new Date(2026, 11, 9, 9, 5).toISOString(), now), /^сегодня 09:05$/);
  assert.equal(doneWhen(new Date(2026, 11, 8, 23, 0).toISOString(), now), 'вчера');
  assert.match(doneWhen(new Date(2026, 11, 1, 12, 0).toISOString(), now), /^1 дек/);
  assert.equal(doneWhen(null, now), '');
});

test('закреп: неизвестное значение — «не закреплено», значок сворачивает и разворачивает закреплённую', async () => {
  const { dockAfterChipClick, parseGoalsDock } = await import('./goalsBoardModel');
  assert.equal(parseGoalsDock(null), 'off');
  assert.equal(parseGoalsDock('pinned'), 'off');
  assert.equal(parseGoalsDock('open'), 'open');
  assert.equal(parseGoalsDock('collapsed'), 'collapsed');
  assert.equal(dockAfterChipClick('open'), 'collapsed');
  assert.equal(dockAfterChipClick('collapsed'), 'open');
  assert.equal(dockAfterChipClick('off'), 'off');
});

test('размер закреплённой доски: тянем края и углы, вписываем в окно', async () => {
  const m = await import('./goalsBoardModel');
  const bounds = { width: 1280, height: 800, minTop: 60 };
  const start = { left: 900, top: 66, width: 360, height: 400 };

  // Левый край влево — шире, правый край на месте.
  const wider = m.resizeGoalsBox(start, { w: true }, -200, 0, bounds);
  assert.deepEqual(wider, { left: 700, top: 66, width: 560, height: 400 });
  // Нижний левый угол — шире и выше.
  assert.deepEqual(m.resizeGoalsBox(start, { s: true, w: true }, -100, 150, bounds), { left: 800, top: 66, width: 460, height: 550 });
  // Верх не залезает на шапку, низ — за окно.
  const tall = m.resizeGoalsBox(start, { n: true }, 0, -500, bounds);
  assert.equal(tall.top, 60);
  assert.equal(m.resizeGoalsBox(start, { s: true }, 0, 5000, bounds).top + m.resizeGoalsBox(start, { s: true }, 0, 5000, bounds).height, 792);
  // Меньше минимума не сжимается, противоположный край стоит.
  const small = m.resizeGoalsBox(start, { w: true, s: true }, 1000, -1000, bounds);
  assert.equal(small.width, m.GOALS_DOCK_MIN_W);
  assert.equal(small.height, m.GOALS_DOCK_MIN_H);
  assert.equal(small.left + small.width, 1260);
  // Правый верхний угол двигает верх вниз и правый край влево.
  assert.deepEqual(m.resizeGoalsBox(start, { n: true, e: true }, -60, 40, bounds), { left: 900, top: 106, width: 300, height: 360 });

  // Хранится от правого края: окно сузилось — доска осталась справа и влезла.
  const rect = m.boxToDockRect(wider, 1280);
  assert.deepEqual(rect, { right: 20, top: 66, width: 560, height: 400 });
  assert.deepEqual(m.parseGoalsDockRect(JSON.stringify(rect)), rect);
  const narrow = m.clampGoalsBox(m.dockRectToBox(rect, 900), { width: 900, height: 600, minTop: 60 });
  assert.deepEqual(narrow, { left: 320, top: 66, width: 560, height: 400 });
  const tiny = m.clampGoalsBox(m.dockRectToBox(rect, 500), { width: 500, height: 400, minTop: 60 });
  assert.deepEqual(tiny, { left: 8, top: 60, width: 484, height: 332 });

  assert.equal(m.parseGoalsDockRect(null), null);
  assert.equal(m.parseGoalsDockRect('{"right":1}'), null);
  assert.equal(m.parseGoalsDockRect('мусор'), null);
});

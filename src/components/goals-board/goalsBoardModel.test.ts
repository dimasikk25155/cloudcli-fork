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

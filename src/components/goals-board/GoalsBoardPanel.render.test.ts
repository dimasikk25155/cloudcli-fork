import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { BoardGoal } from '../../../shared/goals-board';

import GoalsBoardPanel from './GoalsBoardPanel.js';

const noop = async () => null;
const actions = { add: noop, change: noop, remove: noop };

const goal = (id: string, text: string, extra: Partial<BoardGoal> = {}): BoardGoal => ({
  id, text, projectId: null, projectName: null, sessionId: null, sessionTitle: null, createdAt: 'x', doneAt: null, ...extra,
});

test('пустая доска: поле «добавить», выбор проекта, подсказка', () => {
  const html = renderToStaticMarkup(React.createElement(GoalsBoardPanel, {
    board: { open: [], done: [] },
    actions,
    currentProject: { projectId: 'p1', name: 'Neo3' },
    currentSession: { id: 's1', title: 'Доска' },
  }));
  assert.match(html, /placeholder="Новая цель или задача…"/);
  assert.match(html, />Добавить</);
  assert.match(html, />Neo3</);
  assert.match(html, />Общее</);
  assert.match(html, /к этому чату/);
  assert.match(html, /Пока пусто/);
});

test('задачи по группам, ссылка на чат, «Сделано · N» свёрнуто', () => {
  const html = renderToStaticMarkup(React.createElement(GoalsBoardPanel, {
    board: {
      open: [
        goal('g1', 'Запустить рекламу'),
        goal('g2', 'Доска целей', { projectId: 'p1', projectName: 'Neo3', sessionId: 's1', sessionTitle: 'Чат про доску' }),
      ],
      done: [goal('g3', 'Старое', { doneAt: '2026-12-08T10:00:00.000Z' })],
    },
    actions,
    currentProject: { projectId: 'p1', name: 'Neo3' },
  }));
  const neo3 = html.indexOf('data-goal-group="project:p1"');
  const general = html.indexOf('data-goal-group="general"');
  assert.ok(neo3 >= 0 && general > neo3, 'открытый проект выше «Общего»');
  assert.match(html, /Чат про доску/);
  assert.match(html, /aria-label="Сделано: Запустить рекламу"/);
  assert.match(html, /Сделано · 1/);
  assert.doesNotMatch(html, /Старое/, 'сделанные свёрнуты');
});

test('без открытого проекта нет выбора «куда» и «к этому чату»', () => {
  const html = renderToStaticMarkup(React.createElement(GoalsBoardPanel, { board: { open: [], done: [] }, actions }));
  assert.doesNotMatch(html, /aria-label="Куда"/);
  assert.doesNotMatch(html, /к этому чату/);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Project } from '../../types/app.js';
import type { AttentionItem } from '../attention/types.js';
import type { RecentChatRow } from '../sidebar/utils/recentChats.js';

import HomeBoardView from './HomeBoardView.js';
import PulsePanel from './PulsePanel.js';
import { DEFAULT_HOME_BOARD_CONFIG } from './homeBoardStore.js';

(globalThis as { React?: typeof React }).React = React;

const noop = () => undefined;

const project: Project = {
  projectId: 'claude-agent',
  displayName: 'claude agent',
  fullPath: '/tmp/claude-agent',
  path: '/tmp/claude-agent',
  sessions: [],
};

const item: AttentionItem = {
  sessionId: 's-1',
  projectId: 'claude-agent',
  projectName: 'claude agent',
  provider: 'claude',
  title: 'Новый дизайн',
  state: 'waiting',
  reason: 'ask',
  detail: { question: 'Закрепить панель справа?' },
  updatedAt: new Date().toISOString(),
  unread: true,
};

const row: RecentChatRow = {
  sessionId: 's-1',
  projectId: 'claude-agent',
  projectName: 'claude agent',
  title: 'Новый дизайн',
  provider: 'claude',
  state: 'waiting',
  unread: true,
  activityAt: Date.now() - 120_000,
  project,
  item,
};

test('HomeBoardView renders project card with preview and All projects button', () => {
  const html = renderToStaticMarkup(React.createElement(HomeBoardView, {
    projects: [project],
    rows: [row],
    dismissedRows: [],
    excludedProjectIds: [],
    config: DEFAULT_HOME_BOARD_CONFIG,
    filter: 'all',
    query: '',
    undo: null,
    onFilterChange: noop,
    onQueryChange: noop,
    onDensityChange: noop,
    onShowPreviewChange: noop,
    onTogglePinProject: noop,
    onTogglePinSession: noop,
    onReorderProjects: noop,
    onReorderSessions: noop,
    onResetOrder: noop,
    onOpenSession: noop,
    onCloseChat: noop,
    onRestoreDismissed: noop,
    onToggleExcludeProject: noop,
    onResetFeed: noop,
    onUndo: noop,
    onProjectSelect: noop,
    onNewSession: noop,
    onShowSettings: noop,
  }));

  assert.match(html, /data-home-board/);
  assert.match(html, /data-home-board-project="claude-agent"/);
  assert.match(html, /Закрепить панель справа\?/);
  assert.match(html, /Все проекты/);
});

test('PulsePanel renders edge tab when closed and pinned panel with resize handle when pinned', () => {
  const closedHtml = renderToStaticMarkup(React.createElement(PulsePanel, {
    mode: 'closed',
    width: 332,
    rows: [row],
    projects: [project],
    pinnedSessionIds: [],
    activeFilter: 'all',
    onOpen: noop,
    onClose: noop,
    onTogglePin: noop,
    onWidthChange: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
    onQuickStart: noop,
  }));
  assert.match(closedHtml, /data-pulse-edge-tab/);
  assert.match(closedHtml, /ПУЛЬС/);

  const pinnedHtml = renderToStaticMarkup(React.createElement(PulsePanel, {
    mode: 'pinned',
    width: 350,
    rows: [row],
    projects: [project],
    pinnedSessionIds: ['s-1'],
    activeFilter: 'all',
    onOpen: noop,
    onClose: noop,
    onTogglePin: noop,
    onWidthChange: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
    onQuickStart: noop,
  }));
  assert.match(pinnedHtml, /data-pulse-panel="pinned"/);
  assert.match(pinnedHtml, /role="separator"/);
  assert.match(pinnedHtml, /Закреплена/);
  assert.match(pinnedHtml, /Быстрый старт сессии/);
  assert.match(pinnedHtml, /350px/);
});

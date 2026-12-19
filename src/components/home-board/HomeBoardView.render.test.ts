import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Project } from '../../types/app.js';
import type { AttentionItem } from '../attention/types.js';
import type { RecentChatRow } from '../sidebar/utils/recentChats.js';

import HomeBoardView from './HomeBoardView.js';
import MobileHomeBoardView from './MobileHomeBoardView.js';
import MobilePulseSheet from './MobilePulseSheet.js';
import PulsePanel from './PulsePanel.js';
import { DEFAULT_HOME_BOARD_CONFIG } from './homeBoardStore.js';

(globalThis as { React?: typeof React }).React = React;

const noop = () => undefined;
const noopAsync = async () => undefined;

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

const baseBoardProps = {
  projects: [project],
  rows: [row],
  dismissedRows: [],
  excludedProjectIds: [],
  filter: 'all' as const,
  query: '',
  undo: null,
  onFilterChange: noop,
  onQueryChange: noop,
  onDensityChange: noop,
  onShowPreviewChange: noop,
  onLayoutModeChange: noop,
  onCardRectChange: noop,
  onResetCardRect: noop,
  onBringCardToFront: noop,
  onResetAllLayout: noop,
  onTogglePinProject: noop,
  onTogglePinSession: noop,
  onReorderProjects: noop,
  onReorderSessions: noop,
  onResetOrder: noop,
  onOpenSession: noop,
  onCloseChat: noop,
  onRenameSession: noopAsync,
  onArchiveSession: noop,
  onRestoreDismissed: noop,
  onToggleExcludeProject: noop,
  onResetFeed: noop,
  onUndo: noop,
  onProjectSelect: noop,
  onNewSession: noop,
  onShowSettings: noop,
};

test('HomeBoardView renders freeform canvas with resize handle and without pin buttons', () => {
  const html = renderToStaticMarkup(React.createElement(HomeBoardView, {
    ...baseBoardProps,
    config: DEFAULT_HOME_BOARD_CONFIG,
  }));

  assert.match(html, /data-home-board/);
  assert.match(html, /data-home-board-freeform="normal"/);
  assert.match(html, /data-home-board-project="claude-agent"/);
  assert.match(html, /data-card-resize-handle="claude-agent"/);
  assert.match(html, /Закрепить панель справа\?/);
  assert.match(html, /Все проекты/);
  assert.match(html, /aria-label="Скрыть с доски"/);
  assert.doesNotMatch(html, /aria-label="Закрепить проект"/);
  assert.doesNotMatch(html, /aria-label="Открепить проект"/);
  assert.doesNotMatch(html, /aria-label="Закрепить сессию"/);
  assert.doesNotMatch(html, /aria-label="Открепить сессию"/);
});

test('HomeBoardView renders grid layout when layoutMode is grid', () => {
  const html = renderToStaticMarkup(React.createElement(HomeBoardView, {
    ...baseBoardProps,
    config: { ...DEFAULT_HOME_BOARD_CONFIG, layoutMode: 'grid' },
  }));

  assert.match(html, /data-home-board-grid="normal"/);
  assert.doesNotMatch(html, /data-home-board-freeform/);
  assert.doesNotMatch(html, /data-card-resize-handle/);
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

test('MobileHomeBoardView and MobilePulseSheet render Variant 1 feed and bottom sheet', () => {
  const feedHtml = renderToStaticMarkup(React.createElement(MobileHomeBoardView, {
    projects: [project],
    rows: [row],
    dismissedRows: [],
    excludedProjectIds: [],
    config: DEFAULT_HOME_BOARD_CONFIG,
    filter: 'all',
    query: '',
    undo: null,
    onFilterChange: noop,
    onTogglePinProject: noop,
    onTogglePinSession: noop,
    onOpenSession: noop,
    onCloseChat: noop,
    onResetFeed: noop,
    onUndo: noop,
    onNewSession: noop,
    onToggleExcludeProject: noop,
    onRenameSession: noopAsync,
    onArchiveSession: noop,
    onOpenPulse: noop,
  }));
  assert.match(feedHtml, /data-mobile-home-board/);
  assert.match(feedHtml, /data-mobile-pulse-trigger/);
  assert.match(feedHtml, /data-mobile-board-project="claude-agent"/);
  assert.match(feedHtml, /Все проекты/);
  assert.doesNotMatch(feedHtml, /aria-label="Закрепить проект"/);

  const sheetClosedHtml = renderToStaticMarkup(React.createElement(MobilePulseSheet, {
    open: false,
    rows: [row],
    projects: [project],
    pinnedSessionIds: [],
    activeFilter: 'all',
    onClose: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
    onQuickStart: noop,
  }));
  assert.equal(sheetClosedHtml, '');

  const sheetOpenHtml = renderToStaticMarkup(React.createElement(MobilePulseSheet, {
    open: true,
    rows: [row],
    projects: [project],
    pinnedSessionIds: ['s-1'],
    activeFilter: 'all',
    onClose: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
    onQuickStart: noop,
  }));
  assert.match(sheetOpenHtml, /data-mobile-pulse-sheet/);
  assert.match(sheetOpenHtml, /Ждут ответа/);
  assert.match(sheetOpenHtml, /Быстрый старт сессии/);
});

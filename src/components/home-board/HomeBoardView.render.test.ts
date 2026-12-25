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
import { DEFAULT_PULSE_SPOILERS, normalizePulseSpoilers } from './pulseSpoilers.js';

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
  assert.match(html, /Рабочий стол/);
  assert.doesNotMatch(html, /Командная доска/);
  assert.doesNotMatch(html, /data-pulse-toggle/);
  assert.match(html, /Закрепить панель справа\?/);
  assert.match(html, /Все проекты/);
  assert.match(html, /data-board-archive-button/);
  assert.match(html, /aria-label="Архивировать сессию"/);
  assert.doesNotMatch(html, /aria-label="Скрыть с рабочего стола"/);
  assert.doesNotMatch(html, /aria-label="Закрепить проект"/);
  assert.doesNotMatch(html, /aria-label="Открепить проект"/);
  assert.doesNotMatch(html, /aria-label="Закрепить сессию"/);
  assert.doesNotMatch(html, /aria-label="Открепить сессию"/);
});

test('HomeBoardView shows archived count on header button and archive undo banner', () => {
  const html = renderToStaticMarkup(React.createElement(HomeBoardView, {
    ...baseBoardProps,
    config: DEFAULT_HOME_BOARD_CONFIG,
    archivedSessions: [
      {
        sessionId: 'arch-1',
        provider: 'claude',
        projectId: 'claude-agent',
        projectPath: '/tmp/claude-agent',
        projectDisplayName: 'claude agent',
        sessionTitle: 'Старая сессия',
        createdAt: null,
        updatedAt: null,
        lastActivity: null,
        isProjectArchived: false,
      },
    ],
    undo: { kind: 'archive', sessionId: 's-1', title: 'Новый дизайн' },
  }));

  assert.match(html, /data-board-archive-button[\s\S]*?>1</);
  assert.match(html, /Чат в архиве \(убран с рабочего стола и из проектов\)/);
  assert.match(html, />Вернуть</);
});

test('HomeBoardView preserves wide saved card coordinates, hides one-click align button, and shows layout undo banner', () => {
  const html = renderToStaticMarkup(React.createElement(HomeBoardView, {
    ...baseBoardProps,
    config: {
      ...DEFAULT_HOME_BOARD_CONFIG,
      cardRects: {
        'claude-agent': { x: 1552, y: 16, w: 328, h: 240 },
      },
    },
    layoutUndo: {
      cardRects: { 'claude-agent': { x: 1552, y: 16, w: 328, h: 240 } },
      cardZOrder: ['claude-agent'],
      projectOrder: [],
      sessionOrderByProject: {},
    },
    onUndoLayoutReset: noop,
  }));

  // Wide saved coordinate stays intact instead of collapsing onto narrower canvasWidth (1080).
  assert.match(html, /left:1552px/);
  // Dangerous one-click «Выровнять» button is removed from the top bar.
  assert.doesNotMatch(html, />Выровнять</);
  // Undo banner renders when a layout reset occurred.
  assert.match(html, /data-layout-undo-banner/);
  assert.match(html, /Вернуть расстановку/);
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

test('normalizePulseSpoilers parses valid values and falls back to defaults', () => {
  assert.deepEqual(normalizePulseSpoilers(null), DEFAULT_PULSE_SPOILERS);
  assert.deepEqual(normalizePulseSpoilers('{bad-json'), DEFAULT_PULSE_SPOILERS);
  assert.deepEqual(
    normalizePulseSpoilers(JSON.stringify({ goals: false, bots: true, extra: 'ignored' })),
    {
      pinned: true,
      goals: false,
      waiting: true,
      billing: true,
      deadlines: false,
      bots: true,
    },
  );
});

test('PulsePanel renders Pinned sessions at the very top (open by default) above Goals and Waiting, even when pinnedRows are outside recent rows', () => {
  const offBoardPinnedRow: RecentChatRow = {
    ...row,
    sessionId: 's-pinned-old',
    title: 'Закреп вне ленты',
    item: { ...item, sessionId: 's-pinned-old', title: 'Закреп вне ленты', state: 'done', unread: false },
    state: 'done',
    unread: false,
  };
  const pinnedHtml = renderToStaticMarkup(React.createElement(PulsePanel, {
    width: 350,
    rows: [row],
    pinnedSessionIds: ['s-pinned-old'],
    pinnedRows: [offBoardPinnedRow],
    activeFilter: 'all',
    widgetsEnabled: false,
    onWidthChange: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
  }));
  assert.match(pinnedHtml, /data-pulse-panel="pinned"/);
  assert.match(pinnedHtml, /data-pulse-toggle-all/);
  assert.match(pinnedHtml, /role="separator"/);
  assert.match(pinnedHtml, /data-pulse-spoiler="pinned" data-pulse-spoiler-open="true"/);
  assert.match(pinnedHtml, /data-pulse-spoiler="goals" data-pulse-spoiler-open="true"/);
  assert.match(pinnedHtml, /data-pulse-spoiler="waiting" data-pulse-spoiler-open="true"/);
  assert.match(pinnedHtml, /data-pulse-spoiler="billing" data-pulse-spoiler-open="true"/);
  assert.match(pinnedHtml, /data-pulse-spoiler="deadlines" data-pulse-spoiler-open="false"/);
  assert.match(pinnedHtml, /data-pulse-spoiler="bots" data-pulse-spoiler-open="false"/);
  assert.match(pinnedHtml, /Закреплённые сессии/);
  assert.match(pinnedHtml, /Закреп вне ленты/);
  assert.match(pinnedHtml, /Цели/);
  assert.match(pinnedHtml, /Ждут ответа/);
  assert.match(pinnedHtml, /Счета и списания/);
  assert.match(pinnedHtml, /Ближайшие 30 дней/);
  assert.match(pinnedHtml, /Боты/);
  assert.match(pinnedHtml, /350px/);
  assert.doesNotMatch(pinnedHtml, /Быстрый старт сессии/);
  assert.doesNotMatch(pinnedHtml, /data-pulse-edge-tab/);
  assert.doesNotMatch(pinnedHtml, /data-pulse-pin-toggle/);

  // Pinned sessions must appear at the very top, before Goals and Waiting.
  const pinnedPos = pinnedHtml.indexOf('data-pulse-spoiler="pinned"');
  const goalsPos = pinnedHtml.indexOf('data-pulse-spoiler="goals"');
  const waitingPos = pinnedHtml.indexOf('data-pulse-spoiler="waiting"');
  assert.ok(pinnedPos > 0 && goalsPos > pinnedPos && waitingPos > goalsPos);
});

test('MobileHomeBoardView hides Pulse for non-admins and MobilePulseSheet shows deadlines and bots without quick start', () => {
  const adminFeedHtml = renderToStaticMarkup(React.createElement(MobileHomeBoardView, {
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
  assert.match(adminFeedHtml, /data-mobile-home-board/);
  assert.match(adminFeedHtml, /Рабочий стол/);
  assert.doesNotMatch(adminFeedHtml, /Командная доска/);
  assert.match(adminFeedHtml, /data-mobile-pulse-trigger/);
  assert.match(adminFeedHtml, /data-mobile-board-project="claude-agent"/);
  assert.match(adminFeedHtml, /Все проекты/);
  assert.match(adminFeedHtml, /aria-label="Архивировать сессию"/);
  assert.doesNotMatch(adminFeedHtml, /aria-label="Закрепить проект"/);

  const employeeFeedHtml = renderToStaticMarkup(React.createElement(MobileHomeBoardView, {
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
  }));
  assert.doesNotMatch(employeeFeedHtml, /data-mobile-pulse-trigger/);
  assert.doesNotMatch(employeeFeedHtml, /Пульс/);

  const sheetClosedHtml = renderToStaticMarkup(React.createElement(MobilePulseSheet, {
    open: false,
    rows: [row],
    pinnedSessionIds: [],
    activeFilter: 'all',
    onClose: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
  }));
  assert.equal(sheetClosedHtml, '');

  const sheetOpenHtml = renderToStaticMarkup(React.createElement(MobilePulseSheet, {
    open: true,
    rows: [row],
    pinnedSessionIds: ['s-1'],
    activeFilter: 'all',
    onClose: noop,
    onFilterClick: noop,
    onOpenSession: noop,
    onTogglePinSession: noop,
  }));
  assert.match(sheetOpenHtml, /data-mobile-pulse-sheet/);
  assert.match(sheetOpenHtml, /data-pulse-spoiler="pinned" data-pulse-spoiler-open="true"/);
  assert.match(sheetOpenHtml, /data-pulse-spoiler="goals" data-pulse-spoiler-open="true"/);
  assert.match(sheetOpenHtml, /data-pulse-spoiler="waiting" data-pulse-spoiler-open="true"/);
  assert.match(sheetOpenHtml, /data-pulse-spoiler="deadlines" data-pulse-spoiler-open="false"/);
  assert.match(sheetOpenHtml, /data-pulse-spoiler="bots" data-pulse-spoiler-open="false"/);
  assert.match(sheetOpenHtml, /Цели/);
  assert.match(sheetOpenHtml, /Ждут ответа/);
  assert.match(sheetOpenHtml, /Ближайшие 30 дней/);
  assert.match(sheetOpenHtml, /Боты/);
  assert.match(sheetOpenHtml, /Закреплённые сессии/);
  assert.doesNotMatch(sheetOpenHtml, /Быстрый старт сессии/);
  const mobilePinnedPos = sheetOpenHtml.indexOf('data-pulse-spoiler="pinned"');
  const mobileGoalsPos = sheetOpenHtml.indexOf('data-pulse-spoiler="goals"');
  assert.ok(mobilePinnedPos > 0 && mobileGoalsPos > mobilePinnedPos);
});

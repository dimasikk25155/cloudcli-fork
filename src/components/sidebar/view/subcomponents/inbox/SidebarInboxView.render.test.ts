import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Project } from '../../../../../types/app.js';
import type { SessionWithProvider } from '../../../types/types.js';

import SidebarInboxView from './SidebarInboxView.js';

(globalThis as { React?: typeof React }).React = React;

const noop = () => undefined;
const t = ((key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key)) as never;

const projects: Project[] = [
  {
    projectId: 'p1',
    displayName: 'claude agent',
    fullPath: '/Users/dimasik/Antigravity Project/claude agent',
    sessions: [],
    sessionMeta: { total: 2 },
  },
  {
    projectId: 'p2',
    displayName: 'tyres',
    fullPath: '/Users/dimasik/Antigravity Project/tyres',
    sessions: [],
    sessionMeta: { total: 1 },
  },
];

const now = new Date('2026-12-17T15:30:00.000Z');

const sessionsByProject: Record<string, SessionWithProvider[]> = {
  p1: [
    {
      id: 's1',
      summary: 'Макет как в Firstmail',
      __provider: 'claude',
      model: 'opus[1m]',
      messageCount: 14,
      createdAt: '2026-12-17T12:00:00.000Z',
      lastActivity: '2026-12-17T14:15:00.000Z',
    },
    {
      id: 's2',
      summary: 'Прокси для Dolphin',
      __provider: 'grok',
      agentName: 'Штаб',
      createdAt: '2026-12-16T09:00:00.000Z',
      lastActivity: '2026-12-16T18:20:00.000Z',
    },
  ],
  p2: [
    {
      id: 's3',
      summary: 'Каталог шин',
      __provider: 'opencode',
      createdAt: '2026-12-15T10:00:00.000Z',
      lastActivity: '2026-12-15T11:00:00.000Z',
    },
  ],
};

const renderInbox = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    React.createElement(SidebarInboxView, {
      isPWA: false,
      isMobile: false,
      isLoading: false,
      projects,
      filteredProjects: projects,
      selectedProject: projects[0],
      selectedSession: sessionsByProject.p1[0],
      activeSessions: new Map(),
      currentTime: now,
      runningSessionsCount: 1,
      getProjectSessions: (project: Project) => sessionsByProject[project.projectId] ?? [],
      loadingMoreProjects: new Set(),
      sessionPreviewKeepIds: null,
      recentListProps: {
        rows: [],
        total: 0,
        query: '',
        selectedSessionId: null,
        isMobile: false,
        showStatus: true,
        undo: null,
        error: null,
        onOpen: noop,
        onClose: noop,
        onUndo: noop,
        t,
      },
      archivedSessions: [],
      isArchivedSessionsLoading: false,
      searchFilter: '',
      onSearchFilterChange: noop,
      onClearSearchFilter: noop,
      searchMode: 'projects',
      onSearchModeChange: noop,
      projectSortOrder: 'recent',
      onProjectSortOrderChange: noop,
      sessionSortOrder: 'created',
      onSessionSortOrderChange: noop,
      editingSession: null,
      editingSessionName: '',
      onEditingSessionNameChange: noop,
      onStartEditingSession: noop,
      onCancelEditingSession: noop,
      onSaveEditingSession: noop,
      onDeleteSession: noop,
      onArchivedSessionClick: noop,
      onRestoreArchivedSession: noop,
      onDeleteArchivedSession: noop,
      onProjectSelect: noop,
      onSessionSelect: noop,
      onNewSession: noop,
      onLoadMoreSessions: noop,
      onRefresh: noop,
      isRefreshing: false,
      onCreateProject: noop,
      onCollapseSidebar: noop,
      onShowSettings: noop,
      onGoHome: noop,
      onToggleSidebarLayout: noop,
      t,
      ...over,
    } as never),
  );

test('десктоп: рисует две колонки с разделителем, ярлыки проектов, статус-бар и чистые карточки без текста модели', () => {
  const html = renderInbox();
  assert.match(html, /data-sidebar-inbox-view/);
  assert.match(html, /style="font-size:14px"/);
  assert.match(html, /data-inbox-projects-rail/);
  assert.match(html, /data-inbox-rail-resize-handle/);
  assert.match(html, /data-inbox-sessions-pane/);
  assert.match(html, /data-inbox-status-bar/);
  assert.match(html, /data-neon-glyph=/);
  assert.match(html, /h-7 w-7/);
  assert.doesNotMatch(html, /Ждут везде/);
  assert.doesNotMatch(html, /data-inbox-project-badge/);

  // По умолчанию активна папка «Недавние» и нижние кнопки «Все» и «Архив» (без «Ждут»).
  const folders = [...html.matchAll(/data-inbox-folder="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(folders, ['recent', 'all', 'archived']);
  assert.match(html, /НЕДАВНИЕ/);

  assert.match(html, /data-inbox-project="p1"/);
  assert.match(html, /data-inbox-project="p2"/);
  assert.match(html, /data-inbox-session-row="s1"/);
  assert.match(html, /data-inbox-session-row="s2"/);
  assert.match(html, /Макет как в Firstmail/);
  assert.doesNotMatch(html, /opus\[1m\] · 14 сообщ\./);
  assert.doesNotMatch(html, /Claude · opus\[1m\]/);
  assert.match(html, /агент: Штаб/);
  assert.match(html, /aria-current="true"/);
  assert.match(html, /Работает: 1/);
});

test('избранные проекты поднимаются наверх и помечаются звёздочкой', () => {
  const html = renderInbox({
    isProjectStarred: (id: string) => id === 'p2',
    onToggleStarProject: noop,
  });
  const projectOrder = [...html.matchAll(/data-inbox-project="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(projectOrder, ['p2', 'p1']);
  assert.match(html, /data-inbox-project-star="p2"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-inbox-project-star="p2"/);
});

test('мобилка: рисует выбранную колонку без сжатия в две', () => {
  const html = renderInbox({ isMobile: true });
  assert.doesNotMatch(html, /data-inbox-projects-rail/);
  assert.match(html, /data-inbox-sessions-pane/);
  assert.match(html, /Проекты · claude agent/);
});

test('все поля поиска в инбоксе имеют type=search и autoComplete=off', () => {
  const html = renderInbox();
  assert.match(html, /data-inbox-tab="all-sessions"[^>]*>[\s\S]*Все сессии/);
  assert.match(html, /type="search"/);
  const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(inputs.length >= 1);
  for (const input of inputs) {
    assert.match(input, /type="search"/);
    assert.match(input, /autoComplete="off"|autocomplete="off"/);
    assert.doesNotMatch(input, /type="text"/);
  }
});

test('при переключении на верхнюю вкладку показывается заголовок «ВСЕ СЕССИИ»', () => {
  const html = renderInbox({ searchMode: 'recent' });
  assert.match(html, /ВСЕ СЕССИИ/);
  assert.match(html, /data-recent-list/);
});

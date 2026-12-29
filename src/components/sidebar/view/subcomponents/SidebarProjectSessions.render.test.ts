import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Project } from '../../../../types/app.js';
import type { SessionWithProvider } from '../../types/types.js';

import SidebarProjectSessions from './SidebarProjectSessions.js';

(globalThis as { React?: typeof React }).React = React;

const noop = () => undefined;
const t = ((key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key)) as never;

const project: Project = {
  projectId: 'claude-agent',
  displayName: 'claude agent',
  fullPath: '/tmp/claude-agent',
  path: '/tmp/claude-agent',
  sessions: [],
};

const makeSessions = (count: number): SessionWithProvider[] =>
  Array.from({ length: count }, (_, idx) => ({
    id: `s-${idx + 1}`,
    summary: `Сессия ${idx + 1}`,
    lastActivity: '2026-12-25T10:00:00Z',
    __provider: 'claude',
  }));

const baseProps = {
  project,
  isExpanded: true,
  sessions: makeSessions(10),
  selectedSession: null,
  initialSessionsLoaded: true,
  hasMoreSessions: true,
  isLoadingMoreSessions: false,
  sessionPreviewKeepIds: new Set<string>(),
  activeSessions: new Map(),
  currentTime: new Date('2026-12-25T12:00:00Z'),
  editingSession: null,
  editingSessionName: '',
  onEditingSessionNameChange: noop,
  onStartEditingSession: noop,
  onCancelEditingSession: noop,
  onSaveEditingSession: noop,
  onDeleteSession: noop,
  onProjectSelect: noop,
  onSessionSelect: noop,
  onLoadMoreSessions: noop,
  onNewSession: noop,
  onReorderSessions: noop,
  t,
};

test('renders «Архив» button right below «Показать ещё» with archived count', () => {
  const html = renderToStaticMarkup(
    React.createElement(SidebarProjectSessions, {
      ...baseProps,
      archivedCount: 14,
      onOpenArchive: noop,
    }),
  );

  const showMoreIdx = html.indexOf('Показать ещё');
  const archiveBtnIdx = html.indexOf('data-project-archive-button="claude-agent"');
  assert.ok(showMoreIdx > 0, '«Показать ещё» button renders');
  assert.ok(archiveBtnIdx > showMoreIdx, '«Архив» button sits below «Показать ещё»');
  assert.match(html, /data-project-archive-button="claude-agent"[\s\S]*?Архив[\s\S]*?>14</);
});

test('renders «Архив» button even when all active sessions are archived (empty active list)', () => {
  const html = renderToStaticMarkup(
    React.createElement(SidebarProjectSessions, {
      ...baseProps,
      sessions: [],
      hasMoreSessions: false,
      archivedCount: 3,
      onOpenArchive: noop,
    }),
  );

  assert.doesNotMatch(html, /Показать ещё/);
  assert.match(html, /data-project-archive-button="claude-agent"[\s\S]*?Архив[\s\S]*?>3</);
});

test('omits count badge when project has 0 archived sessions and omits button when handler absent', () => {
  const withZero = renderToStaticMarkup(
    React.createElement(SidebarProjectSessions, {
      ...baseProps,
      sessions: makeSessions(2),
      hasMoreSessions: false,
      archivedCount: 0,
      onOpenArchive: noop,
    }),
  );
  assert.match(withZero, /data-project-archive-button="claude-agent"[\s\S]*?Архив/);
  assert.doesNotMatch(withZero, /data-project-archive-button="claude-agent"[\s\S]*?>0</);

  const withoutHandler = renderToStaticMarkup(
    React.createElement(SidebarProjectSessions, {
      ...baseProps,
      sessions: makeSessions(2),
      hasMoreSessions: false,
    }),
  );
  assert.doesNotMatch(withoutHandler, /data-project-archive-button/);
});

test('auto-hides sessions older than 7 days and renders «Старше 7 дн» button', () => {
  const html = renderToStaticMarkup(
    React.createElement(SidebarProjectSessions, {
      ...baseProps,
      sessions: [
        {
          id: 'fresh-1',
          summary: 'Свежий чат',
          lastActivity: '2026-12-24T12:00:00Z',
          __provider: 'claude',
        },
        {
          id: 'stale-1',
          summary: 'Старый чат 18d',
          lastActivity: '2026-12-07T12:00:00Z',
          __provider: 'claude',
        },
        {
          id: 'stale-kept',
          summary: 'Закреплённый старый',
          lastActivity: '2026-12-01T12:00:00Z',
          __provider: 'claude',
        },
      ],
      hasMoreSessions: true,
      sessionPreviewKeepIds: new Set(['stale-kept']),
      archivedCount: 5,
      onOpenArchive: noop,
    }),
  );

  assert.match(html, /Свежий чат/);
  assert.match(html, /Закреплённый старый/);
  assert.doesNotMatch(html, /Старый чат 18d/);
  assert.doesNotMatch(html, /Показать ещё/);
  assert.match(html, /data-project-stale-button="claude-agent"[\s\S]*?Старше 7 дн[\s\S]*?>1\+</);
});

test('shows stale sessions when searching (sessionPreviewKeepIds is null)', () => {
  const html = renderToStaticMarkup(
    React.createElement(SidebarProjectSessions, {
      ...baseProps,
      sessions: [
        {
          id: 'stale-1',
          summary: 'Старый чат 18d',
          lastActivity: '2026-12-07T12:00:00Z',
          __provider: 'claude',
        },
      ],
      hasMoreSessions: false,
      sessionPreviewKeepIds: null,
    }),
  );

  assert.match(html, /Старый чат 18d/);
  assert.doesNotMatch(html, /data-project-stale-button/);
});

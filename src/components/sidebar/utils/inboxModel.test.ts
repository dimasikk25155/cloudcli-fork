import assert from 'node:assert/strict';
import test from 'node:test';

import type { SessionActivityMap } from '../../../hooks/useSessionProtection.js';
import type { AttentionItem } from '../../attention/types.js';
import type { SessionWithProvider } from '../types/types.js';

import {
  buildInboxSessionPreview,
  computeGlobalAttentionCount,
  computeProjectInboxStats,
  filterInboxSessions,
  formatInboxTimestamp,
  sortInboxProjects,
} from './inboxModel.js';

const session = (over: Partial<SessionWithProvider> & { id: string }): SessionWithProvider => ({
  __provider: 'claude',
  createdAt: '2026-12-17T10:00:00.000Z',
  lastActivity: '2026-12-17T12:00:00.000Z',
  summary: `Чат ${over.id}`,
  ...over,
});

const attention = (over: Partial<AttentionItem> & { sessionId: string }): AttentionItem => ({
  projectId: 'p1',
  projectName: 'Neo3',
  provider: 'claude',
  title: null,
  state: 'waiting',
  reason: 'ask',
  detail: null,
  updatedAt: '2026-12-17T12:05:00.000Z',
  unread: true,
  ...over,
});

const emptyActive: SessionActivityMap = new Map();

test('formatInboxTimestamp: сегодня HH:MM, в этом году — день и месяц, прошлый год — DD.MM.YY', () => {
  const now = new Date(2026, 11, 17, 19, 30, 0);
  const todayIso = new Date(2026, 11, 17, 9, 5, 0).toISOString();
  const earlierIso = new Date(2026, 11, 15, 14, 0, 0).toISOString();
  const lastYearIso = new Date(2025, 0, 7, 10, 0, 0).toISOString();

  assert.equal(formatInboxTimestamp(todayIso, now), '09:05');
  assert.equal(formatInboxTimestamp(earlierIso, now), '15 дек');
  assert.equal(formatInboxTimestamp(lastYearIso, now), '07.01.25');
  assert.equal(formatInboxTimestamp('', now), '');
  assert.equal(formatInboxTimestamp('not-a-date', now), '');
});

test('buildInboxSessionPreview: берёт вопрос, ошибку, выдержку, связь или агента без спама модели', () => {
  const s = session({ id: 's1', agentName: 'Штаб', model: 'opus[1m]', messageCount: 18 });

  assert.equal(
    buildInboxSessionPreview(s, attention({ sessionId: 's1', detail: { question: 'Делать  релиз?', excerpt: 'текст' } }), []),
    'Делать релиз?',
  );
  assert.equal(
    buildInboxSessionPreview(s, attention({ sessionId: 's1', detail: { error: 'ENOENT config.json' } }), []),
    'ENOENT config.json',
  );
  assert.equal(
    buildInboxSessionPreview(s, attention({ sessionId: 's1', detail: { excerpt: 'Проверил туннель' } }), []),
    'Проверил туннель',
  );
  assert.equal(
    buildInboxSessionPreview(s, undefined, [{ key: 'threads', text: 'треды: 2', targets: [] }]),
    'треды: 2',
  );
  assert.equal(buildInboxSessionPreview(s, undefined, []), 'агент: Штаб');
  assert.equal(buildInboxSessionPreview({ model: 'opus[1m]', messageCount: 18 }, undefined, []), '');
  assert.equal(buildInboxSessionPreview({}, undefined, []), '');
});

test('computeProjectInboxStats и computeGlobalAttentionCount: считают waiting, failed, unreadDone и running', () => {
  const s1 = session({ id: 's1' });
  const s2 = session({ id: 's2' });
  const s3 = session({ id: 's3' });
  const s4 = session({ id: 's4' });
  const attMap = new Map<string, AttentionItem>([
    ['s1', attention({ sessionId: 's1', state: 'waiting', reason: 'ask' })],
    ['s2', attention({ sessionId: 's2', state: 'failed', reason: 'error', unread: true })],
    ['s3', attention({ sessionId: 's3', state: 'done', reason: null, unread: true })],
    ['s4', attention({ sessionId: 's4', state: 'done', reason: null, unread: false })],
  ]);
  const active: SessionActivityMap = new Map([
    ['s4', { statusText: null, activityKind: 'thinking', toolName: null, canInterrupt: true, startedAt: 1 }],
  ]);

  const statsOn = computeProjectInboxStats({ sessionMeta: { total: 19 } }, [s1, s2, s3, s4], attMap, active, true);
  assert.equal(statsOn.totalSessions, 19);
  assert.equal(statsOn.waitingCount, 1);
  assert.equal(statsOn.failedCount, 1);
  assert.equal(statsOn.unreadDoneCount, 1);
  assert.equal(statsOn.runningCount, 1);
  assert.equal(statsOn.badgeCount, 3);
  assert.equal(statsOn.hasActivity, true);

  // Когда мод «Ждут тебя» выключен — бейдж показывает только работающие сессии.
  const statsOff = computeProjectInboxStats({ sessionMeta: { total: 4 } }, [s1, s2, s3, s4], attMap, active, false);
  assert.equal(statsOff.badgeCount, 1);
  assert.equal(statsOff.waitingCount, 0);

  assert.equal(computeGlobalAttentionCount([...attMap.values()], true), 3);
  assert.equal(computeGlobalAttentionCount([...attMap.values()], false), 0);
});

test('filterInboxSessions: фильтрует по папке, провайдеру, тексту, ставит закреплённые первыми и прячет перенесённые', () => {
  const s1 = session({ id: 's1', summary: 'Починить прокси', __provider: 'grok', lastPromptAt: '2026-12-17T10:00:00Z' });
  const s2 = session({ id: 's2', summary: 'Дизайн Firstmail', __provider: 'claude', lastPromptAt: '2026-12-17T12:00:00Z' });
  const s3 = session({
    id: 's3',
    summary: 'Старый чат',
    __provider: 'claude',
    links: {
      children: [{
        sessionId: 's2',
        relation: 'relay',
        name: 'Upd',
        provider: 'claude',
        createdAt: '2026-12-17T11:00:00.000Z',
        isArchived: false,
      }],
    },
  });
  const attMap = new Map<string, AttentionItem>([
    ['s1', attention({ sessionId: 's1', state: 'waiting', detail: { excerpt: 'порт 1080' } })],
  ]);

  const recent = filterInboxSessions([s1, s2, s3], {
    folder: 'recent',
    providerFilter: 'all',
    sessionQuery: '',
    sessionSortOrder: 'created',
    pinnedIds: ['s1'],
    attentionBySessionId: attMap,
    activeSessions: emptyActive,
    attentionOn: true,
    keepIds: new Set(),
  });
  // s3 скрыт (перенесён в s2), s1 закреплён — идёт первым
  assert.deepEqual(recent.map((s) => s.id), ['s1', 's2']);

  // Во «Все сессии» показаны все чаты проекта (включая старый s3), без учёта closedIds
  const all = filterInboxSessions([s1, s2, s3], {
    folder: 'all',
    providerFilter: 'all',
    sessionQuery: '',
    sessionSortOrder: 'prompt',
    pinnedIds: ['s1'],
    attentionBySessionId: attMap,
    activeSessions: emptyActive,
    attentionOn: true,
    keepIds: new Set(),
    closedIds: new Set(['s2']),
  });
  assert.deepEqual(all.map((s) => s.id), ['s1', 's3']);

  const waiting = filterInboxSessions([s1, s2], {
    folder: 'waiting',
    providerFilter: 'all',
    sessionQuery: '',
    sessionSortOrder: 'created',
    pinnedIds: [],
    attentionBySessionId: attMap,
    activeSessions: emptyActive,
    attentionOn: true,
    keepIds: new Set(),
  });
  assert.deepEqual(waiting.map((s) => s.id), ['s1']);

  const byExcerpt = filterInboxSessions([s1, s2], {
    folder: 'all',
    providerFilter: 'grok',
    sessionQuery: '1080',
    sessionSortOrder: 'created',
    pinnedIds: [],
    attentionBySessionId: attMap,
    activeSessions: emptyActive,
    attentionOn: true,
    keepIds: new Set(),
  });
  assert.deepEqual(byExcerpt.map((s) => s.id), ['s1']);
});

test('sortInboxProjects: поднимает избранные проекты наверх с сохранением порядка', () => {
  const list = [
    { projectId: 'a', displayName: 'A' },
    { projectId: 'b', displayName: 'B' },
    { projectId: 'c', displayName: 'C' },
    { projectId: 'd', displayName: 'D' },
  ];
  const sorted = sortInboxProjects(list, (id) => id === 'c' || id === 'b');
  assert.deepEqual(sorted.map((p) => p.projectId), ['b', 'c', 'a', 'd']);
});

test('filterInboxSessions: recent hides sessions older than maxAgeMs unless kept or searching', () => {
  const nowMs = Date.parse('2026-12-29T12:00:00Z');
  const maxAgeMs = 7 * 24 * 60 * 60 * 1000;
  const fresh = session({ id: 'fresh', lastActivity: '2026-12-27T12:00:00Z', createdAt: '2026-12-27T12:00:00Z' });
  const stale = session({ id: 'stale', summary: 'Старый диалог', lastActivity: '2026-12-11T12:00:00Z', createdAt: '2026-12-11T12:00:00Z' });
  const keptStale = session({ id: 'kept', lastActivity: '2026-12-11T12:00:00Z', createdAt: '2026-12-11T12:00:00Z' });

  const base = {
    folder: 'recent' as const,
    providerFilter: 'all' as const,
    sessionQuery: '',
    sessionSortOrder: 'created' as const,
    pinnedIds: [] as string[],
    attentionBySessionId: new Map(),
    activeSessions: emptyActive,
    attentionOn: true,
    keepIds: new Set(['kept']),
    maxAgeMs,
    nowMs,
  };

  assert.deepEqual(filterInboxSessions([fresh, stale, keptStale], base).map((s) => s.id), ['fresh', 'kept']);
  assert.deepEqual(filterInboxSessions([fresh, stale, keptStale], { ...base, sessionQuery: 'старый' }).map((s) => s.id), ['stale']);
  assert.deepEqual(filterInboxSessions([fresh, stale, keptStale], { ...base, folder: 'all' }).map((s) => s.id), ['fresh', 'stale', 'kept']);
});

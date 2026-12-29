import assert from 'node:assert/strict';
import test from 'node:test';

import type { AttentionItem } from '../../attention/types.js';
import type { Project } from '../../../types/app.js';

import {
  buildDismissedRecentChats,
  buildRecentChats,
  canRestore,
  isSidebarView,
  maxRecentActivityAt,
  readSidebarView,
  recentActivityAt,
  recentBaselineForTopN,
  recentCloseReducer,
  RECENT_CLOSE_INITIAL,
  RECENT_ERROR_MS,
  recentStoreSource,
  SIDEBAR_VIEW_STORAGE_KEY,
  writeSidebarView,
} from './recentChats.js';

const item = (over: Partial<AttentionItem> & { sessionId: string }): AttentionItem => ({
  projectId: 'p1',
  projectName: 'Проект из статуса',
  provider: 'claude',
  title: 'Название из статуса',
  state: 'done',
  reason: null,
  detail: null,
  updatedAt: '2026-12-01T10:00:00Z',
  unread: false,
  ...over,
});

const project = (over: Record<string, unknown>): Project => ({
  projectId: 'p1',
  displayName: 'Tyres KZ',
  fullPath: '/tyres',
  sessions: [],
  ...over,
} as unknown as Project);

test('every status item becomes a row, even when the chat is not loaded and the project is not pinned', () => {
  const rows = buildRecentChats({
    items: [item({ sessionId: 'a' }), item({ sessionId: 'b', projectId: 'unknown' })],
    projects: [project({ sessions: [] })],
  });
  assert.deepEqual(rows.map((row) => row.sessionId).sort(), ['a', 'b']);
  assert.equal(rows.find((row) => row.sessionId === 'b')?.project, null);
});

test('the newest event leads: an agent answer lifts a chat above a later question with an older answer', () => {
  const rows = buildRecentChats({
    items: [
      // Dima asked at 12:00 (lastPromptAt) but the agent's status is from 09:00.
      item({ sessionId: 'asked', updatedAt: '2026-12-01T09:00:00Z' }),
      // The agent answered at 11:00.
      item({ sessionId: 'answered', updatedAt: '2026-12-01T11:00:00Z' }),
    ],
    projects: [project({
      sessions: [{ id: 'asked', lastPromptAt: '2026-12-01T08:00:00Z' }],
    })],
  });
  assert.deepEqual(rows.map((row) => row.sessionId), ['answered', 'asked']);

  const flipped = buildRecentChats({
    items: [
      item({ sessionId: 'asked', updatedAt: '2026-12-01T09:00:00Z' }),
      item({ sessionId: 'answered', updatedAt: '2026-12-01T11:00:00Z' }),
    ],
    projects: [project({ sessions: [{ id: 'asked', lastPromptAt: '2026-12-01T12:00:00Z' }] })],
  });
  assert.deepEqual(flipped.map((row) => row.sessionId), ['asked', 'answered']);
});

test('recentActivityAt takes the later of status time and last prompt; garbage is 0', () => {
  const at = recentActivityAt(
    item({ sessionId: 'a', updatedAt: '2026-12-01T09:00:00Z' }),
    { id: 'a', lastPromptAt: '2026-12-01T10:00:00Z' },
  );
  assert.equal(at, Date.parse('2026-12-01T10:00:00Z'));
  assert.equal(recentActivityAt(item({ sessionId: 'a', updatedAt: 'nope' }), null), 0);
});

test('finished chats are never dropped by age or state; ties break by session id', () => {
  const rows = buildRecentChats({
    items: [
      item({ sessionId: 'old', state: 'done', updatedAt: '2025-01-01T00:00:00Z' }),
      item({ sessionId: 'b', updatedAt: '2026-12-01T10:00:00Z' }),
      item({ sessionId: 'a', updatedAt: '2026-12-01T10:00:00Z' }),
    ],
    projects: [],
  });
  assert.deepEqual(rows.map((row) => row.sessionId), ['a', 'b', 'old']);
});

test('closed chats, relayed chats and threads are hidden; the open chat is kept', () => {
  const projects = [project({
    sessions: [
      { id: 'relayed', links: { children: [{ sessionId: 'next', relation: 'relay', isArchived: false }] } },
      { id: 'relayedArchived', links: { children: [{ sessionId: 'x', relation: 'relay', isArchived: true }] } },
      { id: 'thread', links: { parent: { sessionId: 'root', relation: 'thread' }, children: [] } },
      { id: 'btw', links: { parent: { sessionId: 'root', relation: 'btw' }, children: [] } },
    ],
  })];
  const items = ['relayed', 'relayedArchived', 'thread', 'btw', 'closed', 'next'].map((sessionId) => item({ sessionId }));
  const ids = (keepId?: string) => buildRecentChats({
    items, projects, closedIds: new Set(['closed']), keepId,
  }).map((row) => row.sessionId).sort();
  assert.deepEqual(ids(), ['btw', 'next', 'relayedArchived']);
  assert.deepEqual(ids('relayed'), ['btw', 'next', 'relayed', 'relayedArchived']);
  assert.deepEqual(ids('thread'), ['btw', 'next', 'relayedArchived', 'thread']);
});

test('project name prefers the loaded displayName; title falls back through summary, name, status', () => {
  const rows = buildRecentChats({
    items: [
      item({ sessionId: 'a', title: 'из статуса' }),
      item({ sessionId: 'b', title: 'из статуса', projectId: 'zzz', projectName: 'Чужой' }),
      item({ sessionId: 'c', title: null }),
    ],
    projects: [project({ sessions: [{ id: 'a', summary: 'Продолжение: мой чат' }] })],
  });
  const by = (id: string) => rows.find((row) => row.sessionId === id)!;
  assert.equal(by('a').projectName, 'Tyres KZ');
  assert.equal(by('a').title, 'Upd: мой чат');
  assert.equal(by('b').projectName, 'Чужой');
  assert.equal(by('b').title, 'из статуса');
  assert.equal(by('c').title, '');
  assert.equal(by('a').provider, 'claude');
});

test('search is case-insensitive over project and chat names', () => {
  const items = [
    item({ sessionId: 'a', title: 'Починить Колёса' }),
    item({ sessionId: 'b', title: 'другое', projectName: 'Eurasia' }),
  ];
  const run = (query: string) => buildRecentChats({ items, projects: [], query }).map((row) => row.sessionId);
  assert.deepEqual(run('  колёса '), ['a']);
  assert.deepEqual(run('EURASIA'), ['b']);
  assert.deepEqual(run(''), ['a', 'b']);
});

test('unread is passed through', () => {
  const [row] = buildRecentChats({ items: [item({ sessionId: 'a', unread: true })], projects: [] });
  assert.equal(row.unread, true);
});

test('sidebar view storage: default projects, round trip, garbage ignored', () => {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
  };
  (globalThis as { localStorage?: unknown }).localStorage = (globalThis as { window: { localStorage: unknown } }).window.localStorage;
  try {
    assert.equal(readSidebarView(), 'projects');
    writeSidebarView('recent');
    assert.equal(store.get(SIDEBAR_VIEW_STORAGE_KEY), 'recent');
    assert.equal(readSidebarView(), 'recent');
    store.set(SIDEBAR_VIEW_STORAGE_KEY, 'bogus');
    assert.equal(readSidebarView(), 'projects');
    assert.equal(isSidebarView('recent'), true);
    assert.equal(isSidebarView('running'), false);
  } finally {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('close reducer: close shows undo, failure returns the row with an error, restore clears', () => {
  const closed = recentCloseReducer(RECENT_CLOSE_INITIAL, { type: 'close', sessionId: 's1', title: 'Чат' });
  assert.deepEqual([...closed.closedIds], ['s1']);
  assert.deepEqual(closed.undo, { sessionId: 's1', title: 'Чат' });

  const failed = recentCloseReducer(closed, { type: 'closeFailed', sessionId: 's1' });
  assert.equal(failed.closedIds.size, 0);
  assert.equal(failed.undo, null);
  assert.equal(failed.error, 'archive');

  const again = recentCloseReducer(failed, { type: 'close', sessionId: 's2', title: 'Другой' });
  assert.equal(again.error, null);

  const restored = recentCloseReducer(again, { type: 'restored', sessionId: 's2' });
  assert.equal(restored.closedIds.size, 0);
  assert.equal(restored.undo, null);

  // Undo expiry hides the bar but the chat stays closed.
  const expired = recentCloseReducer(again, { type: 'undoExpired', sessionId: 's2' });
  assert.equal(expired.undo, null);
  assert.deepEqual([...expired.closedIds], ['s2']);
  // A stale expiry of an older close must not hide the newer bar.
  const stale = recentCloseReducer(again, { type: 'undoExpired', sessionId: 'old' });
  assert.deepEqual(stale.undo, { sessionId: 's2', title: 'Другой' });
});

test('restore: a second tap while the request runs does nothing; a failure drops the bar and shows an error', () => {
  const closed = recentCloseReducer(RECENT_CLOSE_INITIAL, { type: 'close', sessionId: 's1', title: 'Чат' });
  assert.equal(canRestore(closed), true);

  const started = recentCloseReducer(closed, { type: 'restoreStarted', sessionId: 's1' });
  assert.equal(started.restoring, 's1');
  assert.deepEqual(started.undo, { sessionId: 's1', title: 'Чат' }, 'the bar stays while the request runs');
  assert.equal(canRestore(started), false);
  // The second tap: same state object, nothing happens.
  assert.equal(recentCloseReducer(started, { type: 'restoreStarted', sessionId: 's1' }), started);

  const failed = recentCloseReducer(started, { type: 'restoreFailed', sessionId: 's1' });
  assert.equal(failed.undo, null, 'the bar goes away');
  assert.equal(failed.restoring, null);
  assert.equal(failed.error, 'restore');
  assert.deepEqual([...failed.closedIds], ['s1'], 'the chat stays archived');
  assert.equal(canRestore(failed), false);

  const ok = recentCloseReducer(started, { type: 'restored', sessionId: 's1' });
  assert.equal(ok.restoring, null);
  assert.equal(ok.closedIds.size, 0);
  assert.equal(canRestore(RECENT_CLOSE_INITIAL), false, 'no bar — nothing to restore');
});

test('sync: an id leaves closedIds once the server stops listing the chat, so a chat restored any way comes back', () => {
  const closed = recentCloseReducer(RECENT_CLOSE_INITIAL, { type: 'close', sessionId: 's1', title: 'Чат' });
  // Archive not confirmed yet: the server still lists it — stays hidden.
  const pending = recentCloseReducer(closed, { type: 'sync', presentIds: new Set(['s1', 's2']) });
  assert.equal(pending, closed, 'nothing changed — same state');
  // Archive confirmed: the server dropped it.
  const confirmed = recentCloseReducer(closed, { type: 'sync', presentIds: new Set(['s2']) });
  assert.equal(confirmed.closedIds.size, 0);
  assert.deepEqual(confirmed.undo, { sessionId: 's1', title: 'Чат' }, '«Вернуть» stays for its 6 s');
  // Restored from the «Архив» tab: the server lists it again and it is a row again.
  const items = [item({ sessionId: 's1' }), item({ sessionId: 's2' })];
  assert.deepEqual(
    buildRecentChats({ items, projects: [], closedIds: confirmed.closedIds }).map((row) => row.sessionId),
    ['s1', 's2'],
  );
});

test('the archive error clears on the next action', () => {
  const closed = recentCloseReducer(RECENT_CLOSE_INITIAL, { type: 'close', sessionId: 's1', title: 'Чат' });
  const failed = recentCloseReducer(closed, { type: 'closeFailed', sessionId: 's1' });
  assert.equal(failed.error, 'archive');
  assert.equal(recentCloseReducer(failed, { type: 'clearError' }).error, null);
  const next = recentCloseReducer(failed, { type: 'close', sessionId: 's2', title: 'Другой' });
  assert.equal(next.error, null);
  assert.ok(RECENT_ERROR_MS >= 4_000 && RECENT_ERROR_MS <= 8_000, 'the error goes away by itself in about 6 s');
});

test('store source: off reads nothing and never subscribes; on follows the store', () => {
  let subscribed = 0;
  let snapshot = { items: [item({ sessionId: 'a' })], loaded: true };
  const listeners = new Set<() => void>();
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      subscribed += 1;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const off = recentStoreSource(store, false);
  const offSnapshot = off.getSnapshot();
  let calls = 0;
  const unsubscribe = off.subscribe(() => { calls += 1; });
  snapshot = { items: [item({ sessionId: 'b' })], loaded: true };
  listeners.forEach((listener) => listener());
  assert.equal(subscribed, 0, 'the «Проекты» tab does not listen to the status store');
  assert.equal(calls, 0);
  assert.equal(off.getSnapshot(), offSnapshot, 'constant snapshot — no re-render');
  assert.equal(recentStoreSource(store, false).getSnapshot(), offSnapshot);
  assert.deepEqual(offSnapshot.items, []);
  unsubscribe();

  const on = recentStoreSource(store, true);
  on.subscribe(() => { calls += 1; });
  listeners.forEach((listener) => listener());
  assert.equal(subscribed, 1);
  assert.equal(calls, 1);
  assert.equal(on.getSnapshot(), snapshot);
});

test('sinceAt cutoff hides older chats and only shows newer ones', () => {
  const cutoff = Date.parse('2026-12-10T10:00:00Z');
  const rows = buildRecentChats({
    items: [
      item({ sessionId: 'old', updatedAt: '2026-12-10T09:59:59Z' }),
      item({ sessionId: 'exact', updatedAt: '2026-12-10T10:00:00Z' }),
      item({ sessionId: 'newer', updatedAt: '2026-12-10T10:00:01Z' }),
    ],
    projects: [],
    sinceAt: cutoff,
  });
  assert.deepEqual(rows.map((row) => row.sessionId), ['newer']);
});

test('excludedProjectIds filters out excluded projects while keeping others', () => {
  const rows = buildRecentChats({
    items: [
      item({ sessionId: 'mdi', projectId: '1f3a0b63-5041-4b75-a5c8-b3aec34b0878' }),
      item({ sessionId: 'keep', projectId: 'p1' }),
    ],
    projects: [],
    excludedProjectIds: new Set(['1f3a0b63-5041-4b75-a5c8-b3aec34b0878']),
  });
  assert.deepEqual(rows.map((row) => row.sessionId), ['keep']);
});

test('tab-local dismissed hides chat until new activity happens and buildDismissedRecentChats lists hidden rows', () => {
  const t1 = Date.parse('2026-12-10T10:00:00Z');
  const t2 = Date.parse('2026-12-10T11:00:00Z');
  const dismissed = { s1: t1, s2: t2 };
  const items = [
    item({ sessionId: 's1', updatedAt: '2026-12-10T10:00:00Z' }),
    item({ sessionId: 's2', updatedAt: '2026-12-10T10:30:00Z' }),
    item({ sessionId: 's3', updatedAt: '2026-12-10T12:00:00Z' }),
  ];

  assert.deepEqual(
    buildRecentChats({ items, projects: [], dismissed }).map((r) => r.sessionId),
    ['s3'],
  );
  assert.deepEqual(
    buildDismissedRecentChats({ items, projects: [], dismissed }).map((r) => r.sessionId),
    ['s2', 's1'],
  );

  // New activity after dismissedAt resurfaces the chat in main feed and drops it from dismissed list.
  const updatedItems = [
    item({ sessionId: 's1', updatedAt: '2026-12-10T10:05:00Z' }),
    items[1],
    items[2],
  ];
  assert.deepEqual(
    buildRecentChats({ items: updatedItems, projects: [], dismissed }).map((r) => r.sessionId),
    ['s3', 's1'],
  );
  assert.deepEqual(
    buildDismissedRecentChats({ items: updatedItems, projects: [], dismissed }).map((r) => r.sessionId),
    ['s2'],
  );
});

test('maxRecentActivityAt returns highest activity timestamp across items and prompts', () => {
  assert.equal(maxRecentActivityAt([], []), 0);
  const max = maxRecentActivityAt(
    [item({ sessionId: 'a', updatedAt: '2026-12-01T10:00:00Z' })],
    [project({ sessions: [{ id: 'a', lastPromptAt: '2026-12-05T15:00:00Z' }] })],
  );
  assert.equal(max, Date.parse('2026-12-05T15:00:00Z'));
});

test('recentBaselineForTopN returns 0 when <= limit, cuts off at Nth newest, and handles tied timestamps', () => {
  const mkItem = (id: string, iso: string, projectId = 'p1') =>
    item({ sessionId: id, projectId, updatedAt: iso });

  const three = [
    mkItem('s1', '2026-12-10T10:00:00Z'),
    mkItem('s2', '2026-12-11T10:00:00Z'),
    mkItem('s3', '2026-12-12T10:00:00Z'),
  ];
  assert.equal(recentBaselineForTopN({ items: three, projects: [], limit: 20 }), 0);

  const many = [
    mkItem('old1', '2026-12-10T08:00:00Z'),
    mkItem('old2', '2026-12-10T09:00:00Z'),
    mkItem('excluded', '2026-12-10T15:00:00Z', 'p-excl'),
    mkItem('relayed', '2026-12-10T14:00:00Z'),
    mkItem('n3', '2026-12-10T11:00:00Z'),
    mkItem('n2', '2026-12-10T12:00:00Z'),
    mkItem('n1', '2026-12-10T13:00:00Z'),
  ];
  const projects = [project({
    sessions: [{ id: 'relayed', links: { children: [{ sessionId: 'n1', relation: 'relay', isArchived: false }] } }],
  })];
  const excluded = new Set(['p-excl']);
  const cutoff = recentBaselineForTopN({
    items: many,
    projects,
    excludedProjectIds: excluded,
    limit: 3,
  });
  assert.deepEqual(
    buildRecentChats({ items: many, projects, excludedProjectIds: excluded, sinceAt: cutoff }).map((r) => r.sessionId),
    ['n1', 'n2', 'n3'],
  );

  // Tied boundary timestamps: step back 1 ms so all `limit` chats remain visible.
  const tied = [
    mkItem('t1', '2026-12-10T10:00:00.000Z'),
    mkItem('t2', '2026-12-10T10:00:00.000Z'),
    mkItem('t3', '2026-12-10T11:00:00.000Z'),
  ];
  const tiedCutoff = recentBaselineForTopN({ items: tied, projects: [], limit: 2 });
  assert.equal(tiedCutoff, Date.parse('2026-12-10T10:00:00.000Z') - 1);
  assert.equal(
    buildRecentChats({ items: tied, projects: [], sinceAt: tiedCutoff }).length,
    3,
  );
});

test('buildRecentChats hides sessions older than maxAgeMs while keeping working, open, and pinned', () => {
  const nowMs = Date.parse('2026-12-29T12:00:00Z');
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const rows = buildRecentChats({
    items: [
      item({ sessionId: 'fresh', state: 'done', updatedAt: '2026-12-25T12:00:00Z' }),
      item({ sessionId: 'stale-done', state: 'done', updatedAt: '2026-12-11T12:00:00Z' }),
      item({ sessionId: 'stale-working', state: 'working', updatedAt: '2026-12-11T12:00:00Z' }),
      item({ sessionId: 'stale-open', state: 'done', updatedAt: '2026-12-11T12:00:00Z' }),
      item({ sessionId: 'stale-pinned', state: 'done', updatedAt: '2026-12-11T12:00:00Z' }),
    ],
    projects: [],
    keepId: 'stale-open',
    keepIds: new Set(['stale-pinned']),
    maxAgeMs: sevenDaysMs,
    nowMs,
  });

  assert.deepEqual(
    rows.map((r) => r.sessionId),
    ['fresh', 'stale-open', 'stale-pinned', 'stale-working'],
  );
});

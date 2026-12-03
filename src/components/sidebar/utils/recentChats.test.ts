import assert from 'node:assert/strict';
import test from 'node:test';

import type { AttentionItem } from '../../attention/types.js';
import type { Project } from '../../../types/app.js';

import {
  buildRecentChats,
  isSidebarView,
  readSidebarView,
  recentActivityAt,
  recentCloseReducer,
  RECENT_CLOSE_INITIAL,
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

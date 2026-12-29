import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getSessionActivityMs,
  isStaleTimestamp,
  partitionFreshSessions,
  STALE_SESSION_MAX_AGE_DAYS,
  STALE_SESSION_MAX_AGE_MS,
} from './staleSessions.js';

const NOW = new Date('2026-12-29T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

test('STALE_SESSION_MAX_AGE_DAYS is 7 days', () => {
  assert.equal(STALE_SESSION_MAX_AGE_DAYS, 7);
  assert.equal(STALE_SESSION_MAX_AGE_MS, 7 * 24 * 60 * 60 * 1000);
});

test('hides sessions strictly older than 7 days and keeps boundary and fresher ones', () => {
  const { fresh, staleCount } = partitionFreshSessions(
    [
      { id: 'fresh-1d', lastActivity: daysAgo(1) },
      { id: 'boundary-7d', lastActivity: daysAgo(7) },
      { id: 'stale-7d-1m', lastActivity: new Date(NOW.getTime() - STALE_SESSION_MAX_AGE_MS - 60_000).toISOString() },
      { id: 'stale-18d', lastActivity: daysAgo(18) },
    ],
    NOW,
    new Set(),
  );

  assert.deepEqual(fresh.map((session) => session.id), ['fresh-1d', 'boundary-7d']);
  assert.equal(staleCount, 2);
});

test('keeps working, selected, or pinned stale sessions visible via keepIds', () => {
  const { fresh, staleCount } = partitionFreshSessions(
    [
      { id: 'pinned-old', lastActivity: daysAgo(30) },
      { id: 'regular-old', lastActivity: daysAgo(18) },
    ],
    NOW,
    new Set(['pinned-old']),
  );

  assert.deepEqual(fresh.map((session) => session.id), ['pinned-old']);
  assert.equal(staleCount, 1);
});

test('uses the freshest available timestamp field and never drops undated sessions', () => {
  assert.equal(
    getSessionActivityMs({
      id: 'a',
      createdAt: daysAgo(20),
      lastActivity: daysAgo(18),
      lastPromptAt: daysAgo(2),
    }),
    Date.parse(daysAgo(2)),
  );

  assert.equal(isStaleTimestamp(0, NOW.getTime()), false);
  const { fresh, staleCount } = partitionFreshSessions([{ id: 'undated' }], NOW, new Set());
  assert.deepEqual(fresh.map((session) => session.id), ['undated']);
  assert.equal(staleCount, 0);
});

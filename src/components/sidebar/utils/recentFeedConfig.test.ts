import assert from 'node:assert/strict';
import test from 'node:test';

import type { Project } from '../../../types/app.js';

import {
  buildDefaultExcludedProjectIds,
  createInitialRecentFeedConfig,
  DEFAULT_EXCLUDED_PROJECT_IDS,
  dismissRecentChat,
  MAX_DISMISSED_ENTRIES,
  normalizeRecentFeedConfig,
  readStoredRecentFeedConfig,
  RECENT_FEED_CONFIG_VERSION,
  RECENT_FEED_STORAGE_KEY,
  RECENT_FEED_SYNC_EVENT,
  resetRecentFeedSince,
  restoreDismissedChat,
  toggleExcludedProject,
  writeStoredRecentFeedConfig,
} from './recentFeedConfig.js';

const project = (projectId: string, displayName: string): Project => ({
  projectId,
  displayName,
  fullPath: `/tmp/${displayName}`,
  sessions: [],
} as unknown as Project);

test('createInitialRecentFeedConfig sets v2 version, sinceAt, and pre-excludes million-dollar-idea', () => {
  const projects = [project('p1', 'claude agent'), project('p-custom-mdi', 'Million-Dollar-Idea')];
  const defaults = buildDefaultExcludedProjectIds(projects);
  assert.ok(defaults.includes(DEFAULT_EXCLUDED_PROJECT_IDS[0]));
  assert.ok(defaults.includes('p-custom-mdi'));
  assert.ok(!defaults.includes('p1'));

  const cfg = createInitialRecentFeedConfig(1_500_000, projects, ['p-extra']);
  assert.equal(cfg.version, RECENT_FEED_CONFIG_VERSION);
  assert.equal(cfg.sinceAt, 1_500_000);
  assert.ok(cfg.excludedProjectIds.includes(DEFAULT_EXCLUDED_PROJECT_IDS[0]));
  assert.ok(cfg.excludedProjectIds.includes('p-custom-mdi'));
  assert.ok(cfg.excludedProjectIds.includes('p-extra'));
  assert.ok(!cfg.excludedProjectIds.includes('p1'));
  assert.deepEqual(cfg.dismissed, {});

  const cfgZero = createInitialRecentFeedConfig(-10, []);
  assert.equal(cfgZero.sinceAt, 0);
});

test('normalizeRecentFeedConfig validates JSON strings, defaults version to 1, preserves v2, prunes stale dismissed entries, and caps size', () => {
  assert.equal(normalizeRecentFeedConfig(null), null);
  assert.equal(normalizeRecentFeedConfig('not-json'), null);
  assert.equal(normalizeRecentFeedConfig({ sinceAt: -1 }), null);

  const manyDismissed: Record<string, number> = {};
  for (let i = 0; i < MAX_DISMISSED_ENTRIES + 25; i += 1) {
    manyDismissed[`s${i}`] = 2_000 + i;
  }
  manyDismissed.stale = 1_000;

  const parsedV1 = normalizeRecentFeedConfig(JSON.stringify({
    sinceAt: 1_000,
    excludedProjectIds: ['p1', '', 'p1', ' p2 '],
    dismissed: manyDismissed,
  }));
  assert.ok(parsedV1);
  assert.equal(parsedV1.version, 1);
  assert.equal(parsedV1.sinceAt, 1_000);
  assert.deepEqual(parsedV1.excludedProjectIds, ['p1', 'p2']);
  assert.equal('stale' in parsedV1.dismissed, false);
  assert.equal(Object.keys(parsedV1.dismissed).length, MAX_DISMISSED_ENTRIES);
  assert.equal(parsedV1.dismissed[`s${MAX_DISMISSED_ENTRIES + 24}`], 2_000 + MAX_DISMISSED_ENTRIES + 24);

  const parsedV2 = normalizeRecentFeedConfig({ version: 2, sinceAt: 500, excludedProjectIds: [], dismissed: {} });
  assert.equal(parsedV2?.version, 2);
});

test('toggleExcludedProject adds and removes project IDs cleanly', () => {
  const base = createInitialRecentFeedConfig(1_000, []);
  const added = toggleExcludedProject(base, 'p-foo');
  assert.ok(added.excludedProjectIds.includes('p-foo'));
  const removed = toggleExcludedProject(added, 'p-foo');
  assert.ok(!removed.excludedProjectIds.includes('p-foo'));
  assert.equal(toggleExcludedProject(base, '   '), base);
});

test('dismissRecentChat, restoreDismissedChat, and resetRecentFeedSince manage tab-local hiding', () => {
  const base = createInitialRecentFeedConfig(1_000, []);
  const d1 = dismissRecentChat(base, 's1', 1_200);
  assert.equal(d1.dismissed.s1, 1_200);

  const d2 = dismissRecentChat(d1, 's2', 1_800);
  assert.equal(d2.dismissed.s2, 1_800);

  const restored = restoreDismissedChat(d2, 's1');
  assert.equal('s1' in restored.dismissed, false);
  assert.equal(restored.dismissed.s2, 1_800);
  assert.equal(restoreDismissedChat(restored, 'missing'), restored);

  const reset = resetRecentFeedSince(d2, 1_500);
  assert.equal(reset.sinceAt, 1_500);
  assert.equal('s1' in reset.dismissed, false, 'entries <= sinceAt are pruned');
  assert.equal(reset.dismissed.s2, 1_800, 'newer entries survive reset');
});

test('localStorage round-trip dispatches RECENT_FEED_SYNC_EVENT', () => {
  const store = new Map<string, string>();
  const events: string[] = [];
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
    dispatchEvent: (event: { type: string }) => {
      events.push(event.type);
      return true;
    },
  };
  (globalThis as { CustomEvent?: unknown }).CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };

  try {
    assert.equal(readStoredRecentFeedConfig(), null);
    const cfg = createInitialRecentFeedConfig(5_000, []);
    writeStoredRecentFeedConfig(cfg);
    assert.ok(store.has(RECENT_FEED_STORAGE_KEY));
    assert.deepEqual(events, [RECENT_FEED_SYNC_EVENT]);
    assert.deepEqual(readStoredRecentFeedConfig(), cfg);
  } finally {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { CustomEvent?: unknown }).CustomEvent;
  }
});

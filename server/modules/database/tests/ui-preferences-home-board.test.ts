import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, uiPreferencesDb, userDb } from '@/modules/database/index.js';

test('homeBoardLayout and homeBoardConfig are stored per user account', async (t) => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'ui-prefs-home-board-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  t.after(async () => {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  });

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  const userId = Number(userDb.createUser('dima', 'hash').id);

  const config = JSON.stringify({
    density: 'compact',
    showPreview: true,
    projectOrder: ['claude-agent', 'dolphin-anty'],
    sessionOrderByProject: { 'claude-agent': ['s-1', 's-2'] },
    pinnedProjectIds: ['claude-agent'],
    pinnedSessionIds: ['s-1'],
    pulseMode: 'pinned',
    pulseWidth: 360,
  });

  uiPreferencesDb.updateUiPreferences(userId, {
    homeBoardLayout: true,
    homeBoardConfig: config,
  });

  const saved = uiPreferencesDb.getUiPreferences(userId);
  assert.equal(saved.homeBoardLayout, true);
  assert.equal(saved.homeBoardConfig, config);
});

test('server rejects stale or unversioned empty homeBoardConfig writes over a newer layout', async (t) => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'ui-prefs-home-board-guard-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  t.after(async () => {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  });

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  const userId = Number(userDb.createUser('dima', 'hash').id);

  const newer = JSON.stringify({
    updatedAt: 2000,
    layoutMode: 'freeform',
    cardRects: { 'claude-agent': { x: 16, y: 0, w: 328, h: 280 } },
  });
  uiPreferencesDb.updateUiPreferences(userId, { homeBoardConfig: newer });

  // Stale tab sends an older timestamp -> server keeps the newer layout.
  const older = JSON.stringify({
    updatedAt: 1000,
    layoutMode: 'freeform',
    cardRects: {},
  });
  uiPreferencesDb.updateUiPreferences(userId, { homeBoardConfig: older });
  assert.equal(uiPreferencesDb.getUiPreferences(userId).homeBoardConfig, newer);

  // Legacy/unversioned tab sends empty cardRects without updatedAt -> blocked.
  const unversionedEmpty = JSON.stringify({
    layoutMode: 'freeform',
    cardRects: {},
  });
  uiPreferencesDb.updateUiPreferences(userId, { homeBoardConfig: unversionedEmpty });
  assert.equal(uiPreferencesDb.getUiPreferences(userId).homeBoardConfig, newer);

  // Invalid JSON cannot clobber stored config.
  uiPreferencesDb.updateUiPreferences(userId, { homeBoardConfig: '{broken' });
  assert.equal(uiPreferencesDb.getUiPreferences(userId).homeBoardConfig, newer);

  // Explicit reset with a newer timestamp succeeds.
  const intentionalReset = JSON.stringify({
    updatedAt: 3000,
    layoutMode: 'freeform',
    cardRects: {},
  });
  uiPreferencesDb.updateUiPreferences(userId, { homeBoardConfig: intentionalReset });
  assert.equal(uiPreferencesDb.getUiPreferences(userId).homeBoardConfig, intentionalReset);

  // recentFeedConfig is also guarded by updatedAt.
  const newerFeed = JSON.stringify({ version: 2, updatedAt: 5000, sinceAt: 100, excludedProjectIds: ['p1'], dismissed: {} });
  const olderFeed = JSON.stringify({ version: 2, updatedAt: 4000, sinceAt: 100, excludedProjectIds: [], dismissed: {} });
  uiPreferencesDb.updateUiPreferences(userId, { recentFeedConfig: newerFeed });
  uiPreferencesDb.updateUiPreferences(userId, { recentFeedConfig: olderFeed });
  assert.equal(uiPreferencesDb.getUiPreferences(userId).recentFeedConfig, newerFeed);
});

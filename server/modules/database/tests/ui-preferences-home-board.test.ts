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

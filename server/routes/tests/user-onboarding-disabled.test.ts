import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { initializeDatabase, userDb } from '@/modules/database/index.js';
import userRoutes from '@/routes/user.js';
import { generateToken } from '@/middleware/auth.js';

test('onboarding is permanently disabled for new and existing users', async (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'neo3-onboarding-off-'));
  const previousDbPath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tempDir, 'auth.db');
  t.after(() => {
    if (previousDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDbPath;
    rmSync(tempDir, { recursive: true, force: true });
  });

  await initializeDatabase();
  const created = userDb.createUserWithRole('new_teammate', 'hash-placeholder', 'user');
  const userId = Number(created.id);

  assert.equal(userDb.hasCompletedOnboarding(userId), true);
  userDb.resetOnboarding(userId);
  assert.equal(userDb.hasCompletedOnboarding(userId), true);

  const app = express();
  app.use(express.json());
  app.use('/api/user', userRoutes);
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;
  const token = generateToken({ id: created.id, username: created.username, role: 'user' });
  const headers = { Authorization: `Bearer ${token}` };

  const statusBefore = await fetch(`http://127.0.0.1:${port}/api/user/onboarding-status`, { headers });
  assert.equal(statusBefore.status, 200);
  assert.deepEqual(await statusBefore.json(), { success: true, hasCompletedOnboarding: true });

  const resetRes = await fetch(`http://127.0.0.1:${port}/api/user/reset-onboarding`, { method: 'POST', headers });
  assert.equal(resetRes.status, 200);

  const statusAfter = await fetch(`http://127.0.0.1:${port}/api/user/onboarding-status`, { headers });
  assert.equal(statusAfter.status, 200);
  assert.deepEqual(await statusAfter.json(), { success: true, hasCompletedOnboarding: true });
});

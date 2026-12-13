import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, providerPreferencesDb, userDb, userProjectAccessDb } from '@/modules/database/index.js';
import { teamLimitsFor } from '@/shared/team-limits.js';

import adminRoutes from '../admin.js';

// The admin switches end to end: the real admin router, a temp database and
// temp team-limits / team-kie / team-deploy files; only the JWT is stubbed.
test('admin switches: read, store per project, open Kie gatekeeper, summarize teammates', async (t) => {
  const saved = {
    DATABASE_PATH: process.env.DATABASE_PATH,
    NEO3_TEAM_LIMITS_FILE: process.env.NEO3_TEAM_LIMITS_FILE,
    NEO3_TEAM_KIE_DIR: process.env.NEO3_TEAM_KIE_DIR,
    NEO3_TEAM_DEPLOY_DIR: process.env.NEO3_TEAM_DEPLOY_DIR,
  };
  const dir = fs.realpathSync(await mkdtemp(path.join(tmpdir(), 'admin-team-perms-')));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  process.env.NEO3_TEAM_LIMITS_FILE = path.join(dir, 'limits', 'config.json');
  process.env.NEO3_TEAM_KIE_DIR = path.join(dir, 'kie');
  process.env.NEO3_TEAM_DEPLOY_DIR = path.join(dir, 'deploy');
  fs.mkdirSync(path.join(dir, 'deploy'));
  fs.writeFileSync(path.join(dir, 'deploy', 'config.json'), JSON.stringify({ users: ['sergey-s'] }));
  await initializeDatabase();

  const admin = Number(userDb.createUserWithRole('dima', 'x', 'admin').id);
  const teammate = Number(userDb.createUserWithRole('sergey-s', 'x', 'user').id);
  const site = path.join(dir, 'sergey');
  const shop = path.join(dir, 'shop');
  fs.mkdirSync(site);
  fs.mkdirSync(shop);
  const siteId = projectsDb.createProjectPath(site, 'sergey').project?.project_id as string;
  const shopId = projectsDb.createProjectPath(shop, 'shop').project?.project_id as string;
  assert.ok(siteId && shopId);
  userProjectAccessDb.setAccessibleProjectIds(teammate, [siteId], admin);

  const app = express();
  app.use(express.json());
  app.use('/api/admin', (req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = { id: admin };
    next();
  }, adminRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin`;
  t.after(async () => {
    server.close();
    closeConnection();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };

  // Before any click: deploy comes from the old team-deploy list, nothing paid.
  const before = await call('GET', `/users/${teammate}/permissions`);
  assert.equal(before.status, 200);
  assert.equal(before.body.admin, false);
  assert.deepEqual(before.body.permissions[siteId], { deploy: true, grok: false, kie: false, rules: '', baseRules: null });

  // Admins have no switches.
  assert.equal((await call('GET', `/users/${admin}/permissions`)).body.admin, true);
  assert.equal((await call('PUT', `/users/${admin}/permissions`, { permissions: {} })).status, 400);

  // Bad input is refused and writes nothing.
  assert.equal((await call('PUT', `/users/${teammate}/permissions`, { permissions: { nope: { deploy: true, grok: true, kie: true } } })).status, 400);
  assert.equal((await call('PUT', `/users/${teammate}/permissions`, { permissions: { [siteId]: { deploy: 'yes', grok: true, kie: true } } })).status, 400);
  assert.equal(fs.existsSync(process.env.NEO3_TEAM_LIMITS_FILE!), false);

  // Deploy off, Kie on with a rule: stored per project, Kie gatekeeper opened.
  const saved1 = await call('PUT', `/users/${teammate}/permissions`, {
    permissions: { [siteId]: { deploy: false, grok: false, kie: true, rules: 'не больше 5 картинок в день' } },
  });
  assert.equal(saved1.status, 200);
  assert.deepEqual(saved1.body.permissions[siteId], { deploy: false, grok: false, kie: true, rules: 'не больше 5 картинок в день', baseRules: null });
  const limits = teamLimitsFor('sergey-s', undefined, site);
  assert.equal(limits.deploy, false);
  assert.deepEqual(limits.generation, ['kie']);
  assert.equal(limits.rules, 'не больше 5 картинок в день');
  assert.deepEqual(teamLimitsFor('sergey-s', undefined, shop).generation, [], 'other projects untouched');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'kie', 'config.json'), 'utf8')).users, ['sergey-s']);

  // The user list summary: only granted projects, with their switches.
  const summary = await call('GET', '/team-permissions');
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.body.users.map((u: { username: string }) => u.username), ['sergey-s']);
  assert.deepEqual(summary.body.users[0].projects.map((p: { projectId: string; kie: boolean; deploy: boolean }) => [p.projectId, p.kie, p.deploy]), [[siteId, true, false]]);

  // New employee accounts start on Antigravity CLI with Gemini 4 Neon.
  const created = await call('POST', '/users', { username: 'new-member', password: 'password123', role: 'user' });
  assert.equal(created.status, 200);
  const seeded = providerPreferencesDb.getProviderPreferences(Number(created.body.user.id));
  assert.equal(seeded.defaultProvider, 'gemini');
  assert.equal(seeded.models.gemini, 'gemini-4-neon');
});

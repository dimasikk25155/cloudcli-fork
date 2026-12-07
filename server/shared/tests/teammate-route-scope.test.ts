/**
 * Teammates (role `user`) must reach only projects an admin granted them.
 * Each case below was an open route found by the 07.12 audit: file routes by
 * `:projectId`, git with a granted id in the query and a foreign one in the
 * body, project create/rename/delete, `/api/commands` with any folder or chat,
 * and the shared sidebar maps.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { initializeDatabase, projectsDb, userDb, userProjectAccessDb } from '@/modules/database/index.js';

type Ctx = {
  admin: number;
  teammate: number;
  ownId: string;
  foreignId: string;
  ownPath: string;
  foreignPath: string;
};

let ctx: Ctx | null = null;
async function seed(): Promise<Ctx> {
  if (ctx) return ctx;
  await initializeDatabase();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo3-scope-')));
  const ownPath = path.join(root, 'sergey');
  const foreignPath = path.join(root, 'dima-private');
  fs.mkdirSync(path.join(ownPath, '.claude', 'commands'), { recursive: true });
  fs.mkdirSync(foreignPath, { recursive: true });
  fs.writeFileSync(path.join(foreignPath, 'secret.txt'), 'dima only');
  const admin = Number(userDb.createUserWithRole('scope-admin', 'hash', 'admin').id);
  const teammate = Number(userDb.createUserWithRole('scope-teammate', 'hash', 'user').id);
  const own = projectsDb.createProjectPath(ownPath).project!;
  const foreign = projectsDb.createProjectPath(foreignPath).project!;
  userProjectAccessDb.setAccessibleProjectIds(teammate, [own.project_id], admin);
  ctx = { admin, teammate, ownId: own.project_id, foreignId: foreign.project_id, ownPath, foreignPath };
  return ctx;
}

async function withApp(
  mount: (app: express.Express) => void,
  run: (base: string, as: (id: number) => Record<string, string>) => Promise<void>,
) {
  const app = express();
  app.use(express.json());
  // Stand-in for authenticateToken; the role in the token is ignored by the guards.
  app.use((req, _res, next) => {
    const id = Number(req.header('x-test-user'));
    if (id) (req as typeof req & { user?: unknown }).user = { id, role: 'admin' };
    next();
  });
  mount(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(base, (id) => ({ 'x-test-user': String(id), 'content-type': 'application/json' }));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('requireProjectParamAccess: teammate gets own project, 403 on a foreign one; admin passes', async () => {
  const c = await seed();
  const { requireProjectParamAccess } = await import('@/middleware/auth.js');
  await withApp(
    (app) => app.get('/api/projects/:projectId/file', requireProjectParamAccess, (_req, res) => { res.json({ ok: true }); }),
    async (base, as) => {
      assert.equal((await fetch(`${base}/api/projects/${c.ownId}/file`, { headers: as(c.teammate) })).status, 200);
      assert.equal((await fetch(`${base}/api/projects/${c.foreignId}/file`, { headers: as(c.teammate) })).status, 403);
      assert.equal((await fetch(`${base}/api/projects/${c.foreignId}/file`, { headers: as(c.admin) })).status, 200);
    },
  );
});

test('git guard: a granted id in the query does not cover a foreign id in the body', async () => {
  const c = await seed();
  const { default: gitRoutes } = await import('@/routes/git.js');
  await withApp(
    (app) => {
      // The guard reads req.user.role, as authenticateToken sets it from the database.
      app.use((req, _res, next) => {
        const user = (req as typeof req & { user?: { id: number; role: string } }).user;
        if (user) user.role = user.id === c.admin ? 'admin' : 'user';
        next();
      });
      app.use('/api/git', gitRoutes);
    },
    async (base, as) => {
      const mixed = await fetch(`${base}/api/git/commit?project=${c.ownId}`, {
        method: 'POST',
        headers: as(c.teammate),
        body: JSON.stringify({ project: c.foreignId, message: 'x', files: [] }),
      });
      assert.equal(mixed.status, 403);
    },
  );
});

test('projects: teammate cannot create, rename, archive or delete; may star a granted project', async () => {
  const c = await seed();
  const { default: projectRoutes } = await import('@/modules/projects/projects.routes.js');
  await withApp(
    (app) => app.use('/api/projects', projectRoutes),
    async (base, as) => {
      const t = as(c.teammate);
      assert.equal((await fetch(`${base}/api/projects/create-project`, { method: 'POST', headers: t, body: JSON.stringify({ path: '~' }) })).status, 403);
      assert.equal((await fetch(`${base}/api/projects/${c.ownId}/rename`, { method: 'PUT', headers: t, body: JSON.stringify({ displayName: 'x' }) })).status, 403);
      assert.equal((await fetch(`${base}/api/projects/${c.foreignId}?force=true`, { method: 'DELETE', headers: t })).status, 403);
      assert.equal((await fetch(`${base}/api/projects/${c.foreignId}/restore`, { method: 'POST', headers: t })).status, 403);
      assert.equal((await fetch(`${base}/api/projects/${c.foreignId}/toggle-star`, { method: 'POST', headers: t })).status, 403);
      assert.equal((await fetch(`${base}/api/projects/${c.ownId}/toggle-star`, { method: 'POST', headers: t })).status, 200);
      assert.ok(projectsDb.getProjectPathById(c.foreignId), 'foreign project still exists');
    },
  );
});

test('commands: teammate scope is limited to granted folders; admin unrestricted', async () => {
  const c = await seed();
  const { teammateCommandScopeError } = await import('@/routes/commands.js');
  const teammate = { id: c.teammate };
  assert.equal(teammateCommandScopeError(teammate, { projectPath: c.ownPath }), null);
  assert.equal(teammateCommandScopeError(teammate, { projectPath: path.join(c.ownPath, 'sub') }), null);
  assert.equal(teammateCommandScopeError(teammate, { projectPath: c.foreignPath }), 'projectPath');
  assert.equal(teammateCommandScopeError(teammate, { projectPath: os.homedir() }), 'projectPath');
  assert.equal(teammateCommandScopeError(teammate, { projectPath: `${c.ownPath}/../dima-private` }), 'projectPath');
  assert.equal(teammateCommandScopeError(teammate, { sessionId: 'no-such-session' }), 'sessionId');
  assert.equal(teammateCommandScopeError({ id: c.admin }, { projectPath: c.foreignPath, sessionId: 'x' }), null);
});

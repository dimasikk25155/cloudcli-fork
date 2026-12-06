import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import express from 'express';

import type { FileOpenResult } from '../../../../shared/file-open.js';
import { createFilePreviewRoutes, createFilePreviewService } from '../../file-preview/index.js';
import { createFileOpenRoutes } from '../file-open.routes.js';
import { createFileOpenService } from '../file-open.service.js';

test('POST file-open: 401 without login, 400 without path, 403 for a foreign project, 404 for an unknown one; found file streams by its token link', async (t) => {
  const tmp = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'file-open-route-')));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const project = path.join(tmp, 'project');
  await fs.mkdir(path.join(project, 'out'), { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  await fs.writeFile(path.join(project, 'out', 'кадр 1.png'), png);

  const previews = createFilePreviewService();
  const service = createFileOpenService({ searchRoots: () => [], isMounted: () => true, windows: null, previews, home: tmp });
  const asked: Array<{ projectRoot: string; admin: boolean; role?: string }> = [];
  const router = createFileOpenRoutes({
    service: { open: async (args) => { asked.push({ projectRoot: args.projectRoot, admin: args.admin, role: args.user.role }); return service.open(args); } },
    projectRoot: (id) => (id === 'p1' || id === 'foreign' ? project : null),
    access: (_user, projectId) => projectId !== 'foreign',
    admin: (user) => user.id === 1,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/projects/:projectId/file-open', (req, _res, next) => {
    const id = Number(req.headers['x-user']);
    if (id) Object.assign(req, { user: { id, role: 'admin' } });
    next();
  }, router);
  app.use('/api/file-preview', createFilePreviewRoutes({ service: previews, resolve: async () => ({ ok: false, status: 400, error: 'unused' }) }).assets);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (projectId: string, body: unknown, user: number | null = 1) => fetch(`${origin}/api/projects/${projectId}/file-open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(user ? { 'X-User': String(user) } : {}) },
    body: JSON.stringify(body),
  });

  assert.equal((await post('p1', { path: 'out/кадр 1.png' }, null)).status, 401);
  assert.equal((await post('p1', {})).status, 400);
  assert.equal((await post('p1', { path: '   ' })).status, 400);
  const foreign = await post('foreign', { path: 'out/кадр 1.png' });
  assert.equal(foreign.status, 403);
  assert.deepEqual(await foreign.json(), { status: 'forbidden', requested: 'out/кадр 1.png', message: 'Нет доступа к проекту' });
  assert.equal((await post('missing', { path: 'x.png' })).status, 404);
  assert.equal(asked.length, 0, 'nothing is searched before the checks');

  const response = await post('p1', { path: 'out/кадр 1.png' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json() as FileOpenResult;
  assert.equal(result.status, 'found');
  if (result.status !== 'found') return;
  assert.equal(result.exact, true);
  assert.equal(result.file.origin, 'mac');
  assert.match(result.view.url, /^\/api\/file-preview\/[a-f0-9]+\/%D0%BA%D0%B0%D0%B4%D1%80%201\.png$/);
  const image = await fetch(new URL(result.view.url, origin));
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);

  const teammate = await post('p1', { path: 'C:\\x\\a.png' }, 7);
  assert.equal(teammate.status, 200);
  assert.deepEqual(await teammate.json(), { status: 'forbidden', requested: 'C:\\x\\a.png', message: 'Нет доступа' });
  assert.deepEqual(asked.at(-1), { projectRoot: project, admin: false, role: 'user' }, 'the role sent to the search comes from the admin check, not from the token');
  const missing = await post('p1', { path: 'nothing-here.png' });
  assert.deepEqual(await missing.json(), { status: 'not_found', requested: 'nothing-here.png' });
});

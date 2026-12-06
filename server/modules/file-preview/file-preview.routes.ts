import path from 'node:path';

import express from 'express';
import type { Request, Response } from 'express';
import mime from 'mime-types';

import { projectsDb } from '@/modules/database/index.js';
import { canAccessProject, isAdminUser } from '@/shared/project-access.js';

import { getFilePreviewService } from './file-preview.runtime.js';
import { createFilePreviewService, PreviewError } from './file-preview.service.js';

type User = { id: number; role?: string };
type Dependencies = {
  service?: ReturnType<typeof createFilePreviewService>;
  projectRoot?: (id: string) => Promise<string | null>;
  access?: (user: User, projectId: string) => boolean;
  admin?: (user: User) => boolean;
  resolve: (options: { filePath: string; projectRoot: string; user: User; allowSearch: boolean }) => Promise<{ ok: true; resolved: string } | { ok: false; status: number; error: string }>;
};
const SANDBOX_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' https: http:; style-src 'unsafe-inline' https: http:; img-src data: blob: https: http:; font-src data: https: http:; media-src blob: https: http:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
/** Text of a single-file grant is shown as plain text (never run); `mime` calls `.mp4` application/mp4, which `<video>` may refuse. */
const contentTypeFor = (file: string, kind: string | null) => {
  if (kind === 'text' || kind === 'markdown') return 'text/plain; charset=utf-8';
  const type = mime.lookup(file) || 'application/octet-stream';
  return kind === 'video' && type === 'application/mp4' ? 'video/mp4' : type;
};
/** A type the browser may run as a page (html, xhtml, svg, any xml): it never goes out without the sandbox. */
const ACTIVE_TYPE = /^[^;]*(?:html|xml|svg)/i;
const fail = (res: Response, error: unknown) => {
  const status = error instanceof PreviewError ? error.status : (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 404 : 500;
  res.status(status).type('text/plain').send(error instanceof PreviewError ? error.message : status === 404 ? 'Файл не найден' : 'Не удалось открыть превью');
};

export function createFilePreviewRoutes(deps: Dependencies) {
  const access = deps.access ?? canAccessProject;
  // Production shares one grant table with the artifact editor; a custom access rule (tests) gets its own.
  const service = deps.service ?? (deps.access
    ? createFilePreviewService({ canAccess: (userId, projectId) => access({ id: userId }, projectId) })
    : getFilePreviewService());
  const create = express.Router({ mergeParams: true });
  create.post('/', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const projectId = String(req.params.projectId);
      const user = (req as Request & { user: User }).user;
      if (!user || !access(user, projectId)) throw new PreviewError(403, 'Нет доступа к проекту');
      if (typeof req.body?.path !== 'string' || !req.body.path) throw new PreviewError(400, 'Не указан файл');
      const projectRoot = await (deps.projectRoot ?? projectsDb.getProjectPathById)(projectId);
      if (!projectRoot) throw new PreviewError(404, 'Проект не найден');
      const admin = (deps.admin ?? isAdminUser)(user);
      const outcome = await deps.resolve({ filePath: req.body.path, projectRoot, user: { ...user, role: admin ? 'admin' : 'user' }, allowSearch: true });
      if (!outcome.ok) throw new PreviewError(outcome.status, outcome.error);
      res.json(await service.issue({ file: outcome.resolved, projectRoot, projectId, userId: user.id, admin }));
    } catch (error) { fail(res, error); }
  });
  const assets = express.Router();
  assets.get<{ token: string; 0: string }>('/:token/*', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Access-Control-Allow-Origin': '*' });
    try {
      const copy = service.document(req.params.token, req.params[0]);
      if (copy !== null) {
        res.setHeader('Content-Security-Policy', SANDBOX_CSP);
        res.type('text/html; charset=utf-8').send(copy);
        return;
      }
      const { file, sandbox, kind } = await service.serve(req.params.token, req.params[0]);
      // Pages and SVG keep an opaque origin even when opened directly; a PDF or a
      // video must not get `sandbox`, or the browser's own viewer does not start.
      // Decided by the type actually sent: `.shtml`, `.xhtml`, `.svgz`, `.xml` run as pages too.
      const type = contentTypeFor(file, kind);
      if (sandbox || ACTIVE_TYPE.test(type)) res.setHeader('Content-Security-Policy', SANDBOX_CSP);
      if (req.query.download === '1') res.attachment(path.basename(file));
      res.type(type);
      // Stream without buffering large media; `send` answers Range requests (206).
      // Single-file grants are already checked, their real path may sit in a dot folder (the Windows cache).
      res.sendFile(file, { cacheControl: false, dotfiles: kind ? 'allow' : 'deny' }, (error) => {
        if (error && !res.headersSent) fail(res, error);
      });
    } catch (error) { fail(res, error); }
  });
  return { create, assets };
}

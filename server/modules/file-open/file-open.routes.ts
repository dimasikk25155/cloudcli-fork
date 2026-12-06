import express from 'express';
import type { Request, Response } from 'express';

import { projectsDb } from '@/modules/database/index.js';
import { canAccessProject, isAdminUser } from '@/shared/project-access.js';

import type { FileOpenRequest } from './file-open.service.js';

type User = { id: number; role?: string };
type Dependencies = {
  service: { open(args: FileOpenRequest): Promise<unknown> };
  projectRoot?: (projectId: string) => Promise<string | null> | string | null;
  access?: (user: User, projectId: string) => boolean;
  admin?: (user: User) => boolean;
};

/**
 * `POST /api/projects/:projectId/file-open {path}` → `FileOpenResult` (200 for
 * every outcome of the search); 400 without `path`, 403 for a project the user
 * may not open, 404 for an unknown project. Mounted under `authenticateToken`.
 */
export function createFileOpenRoutes(deps: Dependencies) {
  const access = deps.access ?? canAccessProject;
  const admin = deps.admin ?? isAdminUser;
  const projectRoot = deps.projectRoot ?? ((projectId: string) => projectsDb.getProjectPathById(projectId));
  const router = express.Router({ mergeParams: true });
  router.post('/', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = (req as Request & { user?: User }).user;
    if (!user) {
      res.status(401).json({ error: 'Нужен вход' });
      return;
    }
    const projectId = String(req.params.projectId);
    const requested = req.body?.path;
    if (typeof requested !== 'string' || !requested.trim()) {
      res.status(400).json({ error: 'Не указан путь к файлу' });
      return;
    }
    if (!access(user, projectId)) {
      res.status(403).json({ status: 'forbidden', requested, message: 'Нет доступа к проекту' });
      return;
    }
    try {
      const root = await projectRoot(projectId);
      if (!root) {
        res.status(404).json({ error: 'Проект не найден' });
        return;
      }
      const isAdmin = admin(user);
      res.json(await deps.service.open({ requested, projectRoot: root, projectId, user: { id: user.id, role: isAdmin ? 'admin' : 'user' }, admin: isAdmin }));
    } catch (error) {
      console.error('[file-open] failed:', (error as Error)?.message ?? error);
      res.status(500).json({ error: 'Не удалось открыть файл' });
    }
  });
  return router;
}

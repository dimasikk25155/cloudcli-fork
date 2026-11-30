import express, { type Request, type Response } from 'express';

import { isAdminUser, type ProjectAccessUser } from '@/shared/project-access.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

import type { SessionMoveService } from './session-move.service.js';

/**
 * `POST /api/session-move/:sessionId {targetProjectId}` — «Перенести в
 * проект». Только админ (роль из базы): перенос меняет, кому из команды
 * виден чат, и двигает файлы переписки движков.
 */
export function createSessionMoveRoutes(service: SessionMoveService) {
  const router = express.Router();

  router.post(
    '/:sessionId',
    asyncHandler(async (req: Request, res: Response) => {
      if (!isAdminUser((req as Request & { user?: ProjectAccessUser }).user)) {
        throw new AppError('Переносить чаты между проектами может только администратор.', {
          code: 'ADMIN_REQUIRED',
          statusCode: 403,
        });
      }
      const sessionId = String(req.params.sessionId ?? '').trim();
      const targetProjectId = (req.body as { targetProjectId?: unknown } | undefined)?.targetProjectId;
      if (!sessionId || typeof targetProjectId !== 'string' || !targetProjectId.trim()) {
        throw new AppError('sessionId and targetProjectId are required.', { code: 'INVALID_BODY', statusCode: 400 });
      }
      const result = await service.moveSession(sessionId, targetProjectId.trim());
      res.json(createApiSuccessResponse(result));
    }),
  );

  return router;
}

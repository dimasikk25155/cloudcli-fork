import express from 'express';
import type { Request, Response } from 'express';

import {
  ClaudeApiAccessError,
  createClaudeApiAccessService,
  type ClaudeApiAccessService,
} from '@/modules/claude-api-access/claude-api-access.service.js';

/**
 * «Claude без подписки» — только админ (монтируется за authenticateToken +
 * requireAdmin в server/index.js).
 *
 *   GET    /api/claude-api-access  → статус (есть ли ключ — да/нет, без значения)
 *   PUT    /api/claude-api-access  {provider, key?, models?} → статус + keyCheck
 *   DELETE /api/claude-api-access  → обратно на подписку (ключ остаётся в файле)
 *
 * Тело запроса не логируется ни при каком исходе.
 */
export function createClaudeApiAccessRouter(service: ClaudeApiAccessService = createClaudeApiAccessService()) {
  const router = express.Router();

  const fail = (res: Response, error: unknown) => {
    if (error instanceof ClaudeApiAccessError) {
      res.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    console.error('claude api access failed', { code: (error as NodeJS.ErrnoException)?.code ?? 'unknown' });
    res.status(500).json({ error: 'Не удалось сохранить настройку', code: 'INTERNAL' });
  };

  router.get('/', (_req: Request, res: Response) => {
    try {
      res.json(service.getStatus());
    } catch (error) {
      fail(res, error);
    }
  });

  router.put('/', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { provider?: unknown; key?: unknown; models?: unknown };
    try {
      res.json(await service.save({ provider: body.provider, key: body.key, models: body.models }));
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/', async (_req: Request, res: Response) => {
    try {
      res.json(await service.disable());
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}

export default createClaudeApiAccessRouter();

import express from 'express';

import { asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

import type { GoalsBoardService } from './goals-board.service.js';

type AuthedRequest = express.Request & { user?: { id?: number; userId?: number } };

/**
 * `/api/goals-board` (behind authenticateToken). Switch «Доска целей» off →
 * 409 MOD_OFF (the service checks on every call). Every answer is the whole
 * board of the caller; another user's goal answers 404.
 */
export function createGoalsBoardRouter(getService: () => GoalsBoardService) {
  const router = express.Router();
  const userOf = (req: express.Request) => {
    const user = (req as AuthedRequest).user;
    const id = Number(user?.id ?? user?.userId);
    return Number.isFinite(id) ? id : -1;
  };
  const body = (req: express.Request) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});

  router.get('/', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(getService().list(userOf(req))));
  }));

  router.post('/', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(getService().create(userOf(req), body(req))));
  }));

  router.patch('/:id', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(getService().update(userOf(req), req.params.id, body(req))));
  }));

  router.delete('/:id', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(getService().remove(userOf(req), req.params.id)));
  }));

  return router;
}

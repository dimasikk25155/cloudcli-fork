import path from 'node:path';

import { goalsBoardDb, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { canAccessProject, canAccessSession, projectIdOfSession } from '@/shared/project-access.js';

import { createGoalsBoardService, type GoalsBoardService } from './goals-board.service.js';

let service: GoalsBoardService | undefined;

/** Production wiring, built on first use (after the database is open). */
export function getGoalsBoardService(): GoalsBoardService {
  return service ??= createGoalsBoardService({
    repo: goalsBoardDb,
    canAccessProject: (userId, projectId) => canAccessProject({ id: userId }, projectId),
    canAccessSession: (userId, sessionId) => canAccessSession({ id: userId }, sessionId),
    projectOfSession: (sessionId) => projectIdOfSession(sessionId),
    projectName: (projectId) => {
      const row = projectsDb.getProjectById(projectId);
      if (!row) return null;
      return row.custom_project_name?.trim() || path.basename(row.project_path) || row.project_path;
    },
    sessionTitle: (sessionId) => sessionsDb.getSessionById(sessionId)?.custom_name?.trim() || null,
    notify: (userId) => {
      // Lazy import: the websocket module pulls in half of the server.
      void import('@/modules/websocket/index.js')
        .then((ws) => ws.notifyGoalsBoardChanged(userId))
        .catch(() => undefined);
    },
  });
}

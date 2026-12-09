import { randomUUID } from 'node:crypto';

import { isModOn as defaultIsModOn, modOffError, type IsModOn } from '@/shared/mods.js';
import { AppError } from '@/shared/utils.js';

import {
  GOAL_TEXT_MAX,
  GOALS_DONE_SHOWN,
  GOALS_OPEN_MAX,
  type BoardGoal,
  type GoalsBoard,
} from '../../../shared/goals-board.js';

type GoalRowLike = {
  id: string;
  user_id: number;
  text: string;
  project_id: string | null;
  session_id: string | null;
  created_at: string;
  done_at: string | null;
};

/** The slice of the repository the service uses (a seam for tests). */
export type GoalsBoardRepo = {
  listOpen(userId: number): GoalRowLike[];
  listDone(userId: number, limit: number): GoalRowLike[];
  get(id: string): GoalRowLike | undefined;
  countOpen(userId: number): number;
  create(row: { id: string; user_id: number; text: string; project_id: string | null; session_id: string | null; created_at: string }): void;
  update(id: string, fields: { text?: string; project_id?: string | null; session_id?: string | null; done_at?: string | null }): void;
  moveToTop(userId: number, id: string): void;
  moveToBottom(userId: number, id: string): void;
  remove(id: string): void;
};

export type GoalsBoardDependencies = {
  repo: GoalsBoardRepo;
  canAccessProject(userId: number, projectId: string): boolean;
  canAccessSession(userId: number, sessionId: string): boolean;
  /** Project of a chat (to file a goal tied to a chat under its project). */
  projectOfSession(sessionId: string): string | null;
  /** Project name as the sidebar shows it. */
  projectName?(projectId: string): string | null;
  /** The chat's own name, if it has one. */
  sessionTitle?(sessionId: string): string | null;
  /** Content-free "re-read the board" frame for the user's sockets. */
  notify?(userId: number): void;
  isModOn?: IsModOn;
  now?: () => string;
  newId?: () => string;
};

export type GoalInput = { text?: unknown; projectId?: unknown; sessionId?: unknown };
export type GoalPatch = GoalInput & { done?: unknown; top?: unknown };

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** `undefined` — field not sent; `null` — cleared; string — set. */
function optionalId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return typeof value === 'string' ? value.trim() || null : undefined;
}

/**
 * «Доска целей»: one board per user. Every call re-checks the switch, the
 * owner of the goal and access to the project/chat it is tied to. Another
 * user's goal looks exactly like a missing one. Goals of a project the user
 * lost access to disappear from the view; a chat that is gone or closed just
 * loses its link.
 */
export function createGoalsBoardService(deps: GoalsBoardDependencies) {
  const { repo } = deps;
  const isModOn = deps.isModOn ?? defaultIsModOn;
  const now = deps.now ?? (() => new Date().toISOString());
  const newId = deps.newId ?? (() => randomUUID());

  const gate = (userId: number) => {
    if (!isModOn(userId, 'modGoalsBoard')) throw modOffError('modGoalsBoard');
  };
  const changed = (userId: number) => {
    try {
      deps.notify?.(userId);
    } catch {
      // A failed frame must not undo a saved change.
    }
  };
  const ownGoal = (userId: number, id: unknown): GoalRowLike => {
    const goalId = text(id);
    const goal = goalId ? repo.get(goalId) : undefined;
    if (!goal || goal.user_id !== userId) throw new AppError('Задача не найдена', { code: 'GOAL_NOT_FOUND', statusCode: 404 });
    return goal;
  };
  const textOf = (value: unknown): string => {
    const clean = text(value).replace(/\s+/g, ' ');
    if (!clean) throw new AppError('Напишите задачу', { code: 'GOAL_TEXT_REQUIRED', statusCode: 400 });
    if (clean.length > GOAL_TEXT_MAX) throw new AppError(`Задача не длиннее ${GOAL_TEXT_MAX} знаков`, { code: 'GOAL_TEXT_TOO_LONG', statusCode: 400 });
    return clean;
  };
  const forbidden = () => new AppError('Нет доступа к этому проекту или чату', { code: 'GOAL_LINK_FORBIDDEN', statusCode: 403 });

  /**
   * Checks the requested project/chat pair. A chat decides the project: a goal
   * tied to a chat always sits in that chat's project.
   */
  const linkOf = (userId: number, projectId: string | null, sessionId: string | null) => {
    if (sessionId) {
      if (!deps.canAccessSession(userId, sessionId)) throw forbidden();
      const sessionProject = deps.projectOfSession(sessionId);
      return { projectId: sessionProject ?? projectId, sessionId };
    }
    if (projectId && !deps.canAccessProject(userId, projectId)) throw forbidden();
    return { projectId, sessionId: null };
  };

  const view = (userId: number, row: GoalRowLike): BoardGoal | null => {
    if (row.project_id && !deps.canAccessProject(userId, row.project_id)) return null;
    const sessionId = row.session_id && deps.canAccessSession(userId, row.session_id) ? row.session_id : null;
    let sessionTitle: string | null = null;
    if (sessionId) {
      try {
        sessionTitle = deps.sessionTitle?.(sessionId) ?? null;
      } catch {
        sessionTitle = null;
      }
    }
    let projectName: string | null = null;
    if (row.project_id) {
      try {
        projectName = deps.projectName?.(row.project_id) ?? null;
      } catch {
        projectName = null;
      }
    }
    return {
      id: row.id,
      text: row.text,
      projectId: row.project_id,
      projectName,
      sessionId,
      sessionTitle,
      createdAt: row.created_at,
      doneAt: row.done_at,
    };
  };

  const board = (userId: number): GoalsBoard => ({
    open: repo.listOpen(userId).map((row) => view(userId, row)).filter((goal): goal is BoardGoal => goal !== null),
    done: repo.listDone(userId, GOALS_DONE_SHOWN).map((row) => view(userId, row)).filter((goal): goal is BoardGoal => goal !== null),
  });

  return {
    list(userId: number): GoalsBoard {
      gate(userId);
      return board(userId);
    },

    create(userId: number, input: GoalInput): GoalsBoard {
      gate(userId);
      const goalText = textOf(input.text);
      const link = linkOf(userId, optionalId(input.projectId) ?? null, optionalId(input.sessionId) ?? null);
      if (repo.countOpen(userId) >= GOALS_OPEN_MAX) {
        throw new AppError(`На доске уже ${GOALS_OPEN_MAX} задач — отметьте сделанные`, { code: 'GOALS_LIMIT', statusCode: 400 });
      }
      repo.create({
        id: newId(),
        user_id: userId,
        text: goalText,
        project_id: link.projectId,
        session_id: link.sessionId,
        created_at: now(),
      });
      changed(userId);
      return board(userId);
    },

    /**
     * One call for every edit: new text, another project/chat (or none),
     * «Сделано» (`done: true`), back to the board (`done: false`), «Наверх» (`top: true`).
     */
    update(userId: number, goalId: unknown, patch: GoalPatch): GoalsBoard {
      gate(userId);
      const goal = ownGoal(userId, goalId);
      const fields: { text?: string; project_id?: string | null; session_id?: string | null; done_at?: string | null } = {};
      if (patch.text !== undefined) fields.text = textOf(patch.text);

      const projectId = optionalId(patch.projectId);
      const sessionId = optionalId(patch.sessionId);
      if (projectId !== undefined || sessionId !== undefined) {
        // A new project without a word about the chat drops a chat of the old project.
        const nextSession = sessionId !== undefined ? sessionId : (projectId !== undefined && projectId !== goal.project_id ? null : goal.session_id);
        const nextProject = projectId !== undefined ? projectId : goal.project_id;
        const link = linkOf(userId, nextProject, nextSession);
        fields.project_id = link.projectId;
        fields.session_id = link.sessionId;
      }

      if (patch.done === true && !goal.done_at) fields.done_at = now();
      const reopened = patch.done === false && Boolean(goal.done_at);
      if (reopened) {
        if (repo.countOpen(userId) >= GOALS_OPEN_MAX) {
          throw new AppError(`На доске уже ${GOALS_OPEN_MAX} задач — отметьте сделанные`, { code: 'GOALS_LIMIT', statusCode: 400 });
        }
        fields.done_at = null;
      }

      repo.update(goal.id, fields);
      if (reopened) repo.moveToBottom(userId, goal.id);
      if (patch.top === true) repo.moveToTop(userId, goal.id);
      changed(userId);
      return board(userId);
    },

    /** «Стереть»: the goal is gone for good. */
    remove(userId: number, goalId: unknown): GoalsBoard {
      gate(userId);
      repo.remove(ownGoal(userId, goalId).id);
      changed(userId);
      return board(userId);
    },
  };
}

export type GoalsBoardService = ReturnType<typeof createGoalsBoardService>;

import os from 'node:os';
import path from 'node:path';

import { getConnection, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { relatedSessionIds } from '@/modules/session-links/index.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { getGeminiHome } from '@/shared/utils.js';

import { createSessionMoveService } from './session-move.service.js';

/** Боевые зависимости переноса чата (логика и тесты — session-move.service.ts). */
const claudeProjectsRoot = path.join(os.homedir(), '.claude', 'projects');

export const sessionMoveService = createSessionMoveService({
  getSession: (sessionId) => sessionsDb.getSessionById(sessionId),
  getProjectById: (projectId) => {
    const row = projectsDb.getProjectById(projectId);
    return row ? { project_id: row.project_id, project_path: row.project_path } : null;
  },
  isProcessing: (sessionId) => chatRunRegistry.isProcessing(sessionId),
  hasQueuedMessage: (sessionId) => Boolean(
    getConnection().prepare('SELECT 1 FROM session_queued_messages WHERE session_id = ? LIMIT 1').get(sessionId),
  ),
  hasActiveRelay: (sessionId) => Boolean(
    getConnection()
      .prepare("SELECT 1 FROM session_auto_relay WHERE session_id = ? AND state IN ('collecting', 'creating') LIMIT 1")
      .get(sessionId),
  ),
  relatedSessionIds: (sessionId) => relatedSessionIds(sessionId),
  existingClaudeDirFor: (projectPath) => {
    const row = getConnection().prepare(
      `SELECT jsonl_path FROM sessions
       WHERE provider = 'claude' AND project_path = ? AND jsonl_path IS NOT NULL
       ORDER BY updated_at DESC LIMIT 1`,
    ).get(projectPath) as { jsonl_path: string } | undefined;
    if (!row?.jsonl_path) return null;
    const dir = path.dirname(row.jsonl_path);
    // Только корень папки проекта Claude, не вложенные `<id>/subagents`.
    return path.dirname(dir) === claudeProjectsRoot ? dir : null;
  },
  moveInDb: (sessionId, projectPath, jsonlPath) => sessionsDb.moveSessionToProject(sessionId, projectPath, jsonlPath),
  updateAttentionProject: (sessionId, projectId) => {
    getConnection().prepare('UPDATE session_attention SET project_id = ? WHERE session_id = ?').run(projectId, sessionId);
  },
  runInTransaction: (fn) => getConnection().transaction(fn)(),
  broadcast: (sessionId) => chatRunRegistry.broadcastSessionUpsert(sessionId),
  claudeProjectsRoot,
  grokSessionsRoot: process.env.GROK_HOME?.trim()
    ? path.join(process.env.GROK_HOME.trim(), 'sessions')
    : path.join(os.homedir(), '.grok', 'sessions'),
  geminiHome: getGeminiHome(),
});

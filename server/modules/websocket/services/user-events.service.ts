import { projectsDb, sessionsDb } from '@/modules/database/index.js';

import { GOALS_BOARD_CHANGED } from '../../../../shared/goals-board.js';
import { QUEUED_MESSAGE_CHANGED } from '../../../../shared/queued-message.js';

import { broadcastProjectEvent, clientIdentities, readSocketUserId } from './project-access.service.js';
import { connectedClients, WS_OPEN_STATE } from './websocket-state.service.js';

/** Content-free "your settings changed, re-read them" frame. Not a chat row. */
const UI_PREFERENCES_CHANGED = 'ui_preferences_changed';

/** Content-free "re-read your sidebar groups" frame. Not a chat row. */
const SIDEBAR_GROUPS_CHANGED = 'sidebar_groups_changed';

/** «Safari вживую»: a chat's Safari window binding changed; re-read GET. Not a chat row. */
const SAFARI_LIVE_CHANGED = 'safari_live_changed';

/** «Запрос ключа»: the open key requests changed; re-read GET. No names, no values. Not a chat row. */
const SECRET_REQUESTS_CHANGED = 'secret_requests_changed';

function sameUser(socketUserId: string | number | null, userId: number): boolean {
  return socketUserId !== null && Number(socketUserId) === userId;
}

/** Sends a frame to every open socket of one user; other users never see it. */
function sendToUser(userId: number, payload: Record<string, unknown>): void {
  const frame = JSON.stringify(payload);
  for (const client of connectedClients) {
    if (client.readyState === WS_OPEN_STATE && sameUser(readSocketUserId(clientIdentities.get(client)), userId)) {
      client.send(frame);
    }
  }
}

/**
 * After `PUT /api/settings/ui-preferences`: the user's other devices re-read
 * their settings, so a mod switched off on the laptop disappears from the
 * phone without a reload.
 */
export function notifyUiPreferencesChanged(userId: number): void {
  sendToUser(userId, { kind: UI_PREFERENCES_CHANGED });
}

/** After any change of sidebar groups or pins: the user's other devices re-read the tree. */
export function notifySidebarGroupsChanged(userId: number): void {
  sendToUser(userId, { kind: SIDEBAR_GROUPS_CHANGED });
}

/** «Доска целей» changed: the user's other devices re-read `GET /api/goals-board`. No goal text in the frame. */
export function notifyGoalsBoardChanged(userId: number): void {
  sendToUser(userId, { kind: GOALS_BOARD_CHANGED });
}

/**
 * «Safari вживую»: a chat got (or changed) its Safari window. Only the chat id
 * goes out; the client re-reads `GET /api/safari-live/sessions/:id`, where
 * access is checked, and opens the «Safari» tab.
 */
export function notifySafariLiveChanged(userId: number, sessionId: string): void {
  sendToUser(userId, { kind: SAFARI_LIVE_CHANGED, sessionId });
}

/**
 * «Запрос ключа»: an agent asked for a key, or a request was answered. The
 * frame is only `{kind}`; the client re-reads `GET /api/secret-requests`
 * (admin only). Names, reasons and values never travel in it.
 */
export function notifySecretRequestsChanged(userId: number): void {
  sendToUser(userId, { kind: SECRET_REQUESTS_CHANGED });
}

/**
 * «Очередь сообщений»: the queued message of a chat changed (queued, edited,
 * held, sent, removed). Only the chat id goes out, to every socket that may
 * see the chat's project; the client re-reads
 * `GET /api/sessions/:id/queued-message`, where access is checked again.
 */
export function notifyQueuedMessageChanged(sessionId: string): void {
  const projectPath = sessionsDb.getSessionById(sessionId)?.project_path ?? null;
  const projectId = projectPath ? projectsDb.getProjectPath(projectPath)?.project_id ?? null : null;
  broadcastProjectEvent(JSON.stringify({ kind: QUEUED_MESSAGE_CHANGED, sessionId }), projectId);
}

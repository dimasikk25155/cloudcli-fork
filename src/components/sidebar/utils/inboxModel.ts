import type { SessionActivityMap } from '../../../hooks/useSessionProtection';
import type { LLMProvider, Project } from '../../../types/app';
import type { AttentionItem } from '../../attention/types';
import { attentionGroupOf, countAttention } from '../../attention/utils/attentionModel';
import { pinnedFirst } from '../groups/groupsModel';
import type { SessionSortOrder, SessionWithProvider } from '../types/types';

import { agentLabel } from './agentLabel';
import { hideRelayedChats } from './sessionTree';
import { isStaleTimestamp } from './staleSessions';
import { getSessionDate, getSessionPromptTime, getSessionTime, sortSessionsByPrompt, type SessionLinkLine } from './utils';

export type InboxFolder = 'recent' | 'waiting' | 'all' | 'archived';
export type InboxProviderFilter = 'all' | LLMProvider;

export type ProjectInboxStats = {
  totalSessions: number;
  waitingCount: number;
  runningCount: number;
  failedCount: number;
  unreadDoneCount: number;
  badgeCount: number;
  hasActivity: boolean;
};

export type FilterInboxSessionsOptions = {
  folder: InboxFolder;
  providerFilter: InboxProviderFilter;
  sessionQuery: string;
  sessionSortOrder: SessionSortOrder;
  pinnedIds: readonly string[];
  attentionBySessionId: ReadonlyMap<string, AttentionItem>;
  activeSessions: SessionActivityMap;
  attentionOn: boolean;
  keepIds: ReadonlySet<string>;
  closedIds?: ReadonlySet<string>;
  /** Hide sessions older than this (ms) in `recent` folder when not searching. */
  maxAgeMs?: number;
  nowMs?: number;
};

const SHORT_MONTHS_RU = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * Formats a session timestamp in compact mail-list style:
 * today -> HH:MM, same year -> "15 дек", older -> "15.12.25".
 */
export function formatInboxTimestamp(isoString: string | null | undefined, currentTime: Date): string {
  if (!isoString || typeof isoString !== 'string') {
    return '';
  }

  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }

  const sameYear = parsed.getFullYear() === currentTime.getFullYear();
  const sameMonth = sameYear && parsed.getMonth() === currentTime.getMonth();
  const sameDay = sameMonth && parsed.getDate() === currentTime.getDate();

  if (sameDay) {
    return `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
  }

  if (sameYear) {
    return `${parsed.getDate()} ${SHORT_MONTHS_RU[parsed.getMonth()]}`;
  }

  const yy = String(parsed.getFullYear()).slice(-2);
  return `${pad2(parsed.getDate())}.${pad2(parsed.getMonth() + 1)}.${yy}`;
}

/**
 * Picks the single best 1-line preview string for an inbox session row
 * (only meaningful context: pending question/error/excerpt, links, or subagent name).
 */
export function buildInboxSessionPreview(
  session: Pick<SessionWithProvider, 'agentName' | 'model' | 'messageCount'>,
  attention: AttentionItem | undefined,
  linkLines: readonly SessionLinkLine[],
): string {
  const candidates = [
    attention?.detail?.question,
    attention?.detail?.error,
    attention?.detail?.excerpt,
    linkLines[0]?.text,
    agentLabel(session.agentName),
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const normalized = candidate.replace(/\s+/g, ' ').trim();
      if (normalized) {
        return normalized;
      }
    }
  }

  return '';
}

function isSessionRunning(
  sessionId: string,
  attention: AttentionItem | undefined,
  activeSessions: SessionActivityMap,
): boolean {
  if (activeSessions.has(sessionId)) {
    return true;
  }
  return attention?.state === 'working';
}

function isSessionNeedingAttention(attention: AttentionItem | undefined, attentionOn: boolean): boolean {
  if (!attentionOn || !attention) {
    return false;
  }
  const group = attentionGroupOf(attention);
  return group === 'waiting' || group === 'failed' || group === 'done';
}

/**
 * Computes per-project counts for the left rail (badges, activity dots, sub-folder counts).
 */
export function computeProjectInboxStats(
  project: Pick<Project, 'sessionMeta'>,
  sessions: readonly SessionWithProvider[],
  attentionBySessionId: ReadonlyMap<string, AttentionItem>,
  activeSessions: SessionActivityMap,
  attentionOn: boolean,
): ProjectInboxStats {
  let waitingCount = 0;
  let runningCount = 0;
  let failedCount = 0;
  let unreadDoneCount = 0;

  for (const session of sessions) {
    const id = String(session.id);
    const attention = attentionBySessionId.get(id);

    if (isSessionRunning(id, attention, activeSessions)) {
      runningCount += 1;
    }

    if (!attentionOn || !attention) {
      continue;
    }

    const group = attentionGroupOf(attention);
    if (group === 'waiting') waitingCount += 1;
    else if (group === 'failed') failedCount += 1;
    else if (group === 'done') unreadDoneCount += 1;
  }

  const attentionBadge = waitingCount + failedCount + unreadDoneCount;
  const badgeCount = attentionOn ? attentionBadge : runningCount;
  const totalSessions = Math.max(sessions.length, Number(project.sessionMeta?.total || 0));

  return {
    totalSessions,
    waitingCount,
    runningCount,
    failedCount,
    unreadDoneCount,
    badgeCount,
    hasActivity: runningCount > 0 || attentionBadge > 0,
  };
}

/**
 * Total number of chats needing attention across all projects.
 */
export function computeGlobalAttentionCount(
  attentionItems: readonly AttentionItem[],
  attentionOn: boolean,
): number {
  if (!attentionOn) {
    return 0;
  }
  return countAttention(attentionItems).total;
}

/**
 * Sorts projects with starred ones first, keeping the underlying relative order.
 */
export function sortInboxProjects<P extends { projectId: string }>(
  projects: readonly P[],
  isStarred: (projectId: string) => boolean,
): P[] {
  const starred: P[] = [];
  const rest: P[] = [];
  for (const project of projects) {
    if (isStarred(project.projectId)) {
      starred.push(project);
    } else {
      rest.push(project);
    }
  }
  return [...starred, ...rest];
}

function recentSessionActivityMs(session: SessionWithProvider): number {
  const promptMs = getSessionPromptTime(session);
  const activityMs = getSessionDate(session).getTime();
  return Math.max(Number.isFinite(promptMs) ? promptMs : 0, Number.isFinite(activityMs) ? activityMs : 0);
}

/**
 * Filters and orders a project's sessions for the right inbox column.
 *
 * - `recent`: hides relayed/closed sessions, sorts newest activity first (starred chats stay on top).
 * - `waiting`: only sessions needing attention (`waiting` / `failed` / `unreadDone`).
 * - `all`: every non-archived session of the project (without dropping older chats).
 * - `archived`: handled by archivedSessions list, returns `[]`.
 */
export function filterInboxSessions(
  sessions: readonly SessionWithProvider[],
  options: FilterInboxSessionsOptions,
): SessionWithProvider[] {
  const {
    folder,
    providerFilter,
    sessionQuery,
    sessionSortOrder,
    pinnedIds,
    attentionBySessionId,
    activeSessions,
    attentionOn,
    keepIds,
    closedIds,
    maxAgeMs = 0,
    nowMs = Date.now(),
  } = options;

  if (folder === 'archived') {
    return [];
  }

  const query = sessionQuery.trim().toLowerCase();

  let list = folder === 'all'
    ? [...sessions]
    : hideRelayedChats([...sessions], keepIds);

  if (closedIds && closedIds.size > 0) {
    list = list.filter((session) => !closedIds.has(String(session.id)));
  }

  if (folder === 'recent' && !query && maxAgeMs > 0) {
    list = list.filter((session) => {
      const id = String(session.id);
      if (keepIds.has(id) || activeSessions.has(id)) {
        return true;
      }
      return !isStaleTimestamp(recentSessionActivityMs(session), nowMs, maxAgeMs);
    });
  }

  if (folder === 'recent') {
    list = [...list].sort((a, b) => {
      const diff = recentSessionActivityMs(b) - recentSessionActivityMs(a);
      return diff !== 0 ? diff : String(a.id).localeCompare(String(b.id));
    });
  } else if (sessionSortOrder === 'prompt') {
    list = sortSessionsByPrompt(list);
  }

  list = pinnedFirst(list, pinnedIds);

  return list.filter((session) => {
    const id = String(session.id);
    const attention = attentionBySessionId.get(id);

    if (providerFilter !== 'all' && session.__provider !== providerFilter) {
      return false;
    }

    if (folder === 'waiting' && !isSessionNeedingAttention(attention, attentionOn)) {
      return false;
    }

    if (!query) {
      return true;
    }

    const haystack = [
      session.summary,
      session.name,
      session.agentName,
      session.model,
      session.__provider,
      attention?.detail?.question,
      attention?.detail?.error,
      attention?.detail?.excerpt,
    ]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join(' ')
      .toLowerCase();

    return haystack.includes(query);
  });
}

/** Returns the display timestamp string for an inbox session row. */
export function inboxSessionTimestamp(
  session: SessionWithProvider,
  currentTime: Date,
): string {
  return formatInboxTimestamp(getSessionTime(session), currentTime);
}

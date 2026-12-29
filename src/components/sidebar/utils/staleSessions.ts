/**
 * Sessions older than 7 days are automatically hidden from active lists
 * (project sidebar, Workspace Board, «Все сессии») so stale chats don't
 * clutter the workspace while fresher sessions remain ready to archive manually.
 */
export const STALE_SESSION_MAX_AGE_DAYS = 7;
export const STALE_SESSION_MAX_AGE_MS = STALE_SESSION_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

export type SessionTimestampLike = {
  id: string | number;
  lastActivity?: unknown;
  lastPromptAt?: unknown;
  updated_at?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
};

const parseTimestampMs = (value: unknown): number => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value !== 'string' || !value.trim()) {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

/**
 * Returns the most recent known activity timestamp (epoch ms) of a session,
 * or 0 if none of the timestamp fields contain a valid date.
 */
export const getSessionActivityMs = (session: SessionTimestampLike): number => {
  return Math.max(
    parseTimestampMs(session.lastActivity),
    parseTimestampMs(session.lastPromptAt),
    parseTimestampMs(session.updated_at),
    parseTimestampMs(session.createdAt),
    parseTimestampMs(session.created_at),
  );
};

/**
 * Returns true when `timestampMs` is a valid positive timestamp strictly older
 * than `maxAgeMs` relative to `nowMs`. Missing/zero timestamps are not treated
 * as stale so undated sessions are never silently dropped.
 */
export const isStaleTimestamp = (
  timestampMs: number,
  nowMs: number,
  maxAgeMs: number = STALE_SESSION_MAX_AGE_MS,
): boolean => {
  if (maxAgeMs <= 0 || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return false;
  }
  if (!Number.isFinite(nowMs)) {
    return false;
  }
  return nowMs - timestampMs > maxAgeMs;
};

/**
 * Splits sessions into fresh (kept visible by default) and stale count
 * (older than `maxAgeMs`). Sessions whose id is in `keepIds` (working,
 * currently open, or pinned) are never hidden.
 */
export const partitionFreshSessions = <T extends SessionTimestampLike>(
  sessions: readonly T[],
  now: Date | number,
  keepIds: ReadonlySet<string>,
  maxAgeMs: number = STALE_SESSION_MAX_AGE_MS,
): { fresh: T[]; staleCount: number } => {
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const fresh: T[] = [];
  let staleCount = 0;

  for (const session of sessions) {
    if (keepIds.has(String(session.id))) {
      fresh.push(session);
      continue;
    }
    const activityMs = getSessionActivityMs(session);
    if (isStaleTimestamp(activityMs, nowMs, maxAgeMs)) {
      staleCount += 1;
    } else {
      fresh.push(session);
    }
  }

  return { fresh, staleCount };
};

import type { Project } from '../../../types/app';

export type RecentFeedConfig = {
  /** Schema version; v1 started empty, v2 seeds the last 20 chats. */
  version?: number;
  /** Epoch ms of the last user edit (used to prevent stale overwrites across devices). */
  updatedAt?: number;
  /** Epoch ms: hide chats with activityAt <= sinceAt. 0 = show all history. */
  sinceAt: number;
  /** Project IDs excluded from the «Все сессии» feed. */
  excludedProjectIds: string[];
  /** Tab-local dismissed chats: sessionId -> dismissedAt (epoch ms). */
  dismissed: Record<string, number>;
};

export const RECENT_FEED_STORAGE_KEY = 'neo3-recent-feed-config';
export const RECENT_FEED_SYNC_EVENT = 'neo3-recent-feed:sync';
export const RECENT_FEED_CONFIG_VERSION = 2;
export const DEFAULT_RECENT_FEED_SEED_COUNT = 20;
export const DEFAULT_EXCLUDED_PROJECT_IDS = ['1f3a0b63-5041-4b75-a5c8-b3aec34b0878'] as const;
export const DEFAULT_EXCLUDED_PROJECT_SLUGS = ['million-dollar-idea'] as const;
export const MAX_DISMISSED_ENTRIES = 500;

function trimDismissedMap(
  raw: Record<string, number>,
  sinceAt: number,
): Record<string, number> {
  const validEntries = Object.entries(raw).filter(
    ([id, ts]) => id.length > 0 && typeof ts === 'number' && Number.isFinite(ts) && ts > sinceAt && ts > 0,
  );
  validEntries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return Object.fromEntries(validEntries.slice(0, MAX_DISMISSED_ENTRIES));
}

/** Parses and validates a stored `RecentFeedConfig` JSON string or plain object. */
export function normalizeRecentFeedConfig(raw: unknown): RecentFeedConfig | null {
  let candidate: unknown = raw;
  if (typeof candidate === 'string') {
    if (!candidate.trim()) return null;
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return null;
  }

  const record = candidate as Record<string, unknown>;
  const rawSinceAt = record.sinceAt;
  if (typeof rawSinceAt !== 'number' || !Number.isFinite(rawSinceAt) || rawSinceAt < 0) {
    return null;
  }

  const excludedSet = new Set<string>();
  if (Array.isArray(record.excludedProjectIds)) {
    for (const entry of record.excludedProjectIds) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed.length > 0) excludedSet.add(trimmed);
      }
    }
  }

  const rawDismissed: Record<string, number> = {};
  if (record.dismissed && typeof record.dismissed === 'object' && !Array.isArray(record.dismissed)) {
    for (const [id, ts] of Object.entries(record.dismissed as Record<string, unknown>)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        rawDismissed[id] = ts;
      }
    }
  }

  const version = typeof record.version === 'number'
    && Number.isInteger(record.version)
    && record.version >= 1
    ? record.version
    : 1;

  const rawUpdatedAt = record.updatedAt;
  const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0
    ? Math.floor(rawUpdatedAt)
    : undefined;

  return {
    version,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    sinceAt: rawSinceAt,
    excludedProjectIds: [...excludedSet],
    dismissed: trimDismissedMap(rawDismissed, rawSinceAt),
  };
}

/**
 * Returns the default excluded project IDs (pre-excluding `million-dollar-idea`).
 */
export function buildDefaultExcludedProjectIds(projects: readonly Project[]): string[] {
  const excludedSet = new Set<string>(DEFAULT_EXCLUDED_PROJECT_IDS);

  for (const project of projects) {
    const slug = (project.displayName || '').trim().toLowerCase();
    if (DEFAULT_EXCLUDED_PROJECT_SLUGS.includes(slug as (typeof DEFAULT_EXCLUDED_PROJECT_SLUGS)[number])) {
      excludedSet.add(project.projectId);
    }
  }

  return [...excludedSet];
}

/**
 * Creates a fresh v2 config starting at `sinceAt` with `million-dollar-idea` pre-excluded.
 */
export function createInitialRecentFeedConfig(
  sinceAt: number,
  projects: readonly Project[],
  extraExcludedProjectIds: readonly string[] = [],
): RecentFeedConfig {
  const safeSinceAt = Number.isFinite(sinceAt) && sinceAt >= 0 ? sinceAt : 0;
  const excludedSet = new Set<string>(buildDefaultExcludedProjectIds(projects));

  for (const entry of extraExcludedProjectIds) {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (trimmed.length > 0) {
        excludedSet.add(trimmed);
      }
    }
  }

  return {
    version: RECENT_FEED_CONFIG_VERSION,
    sinceAt: safeSinceAt,
    excludedProjectIds: [...excludedSet],
    dismissed: {},
  };
}

export function toggleExcludedProject(config: RecentFeedConfig, projectId: string): RecentFeedConfig {
  const trimmed = projectId.trim();
  if (!trimmed) return config;
  const nextSet = new Set(config.excludedProjectIds);
  if (nextSet.has(trimmed)) {
    nextSet.delete(trimmed);
  } else {
    nextSet.add(trimmed);
  }
  return {
    ...config,
    excludedProjectIds: [...nextSet],
  };
}

export function dismissRecentChat(
  config: RecentFeedConfig,
  sessionId: string,
  dismissedAt: number,
): RecentFeedConfig {
  const safeTs = Number.isFinite(dismissedAt) && dismissedAt > 0 ? dismissedAt : Date.now();
  return {
    ...config,
    dismissed: trimDismissedMap(
      { ...config.dismissed, [sessionId]: safeTs },
      config.sinceAt,
    ),
  };
}

export function restoreDismissedChat(config: RecentFeedConfig, sessionId: string): RecentFeedConfig {
  if (!(sessionId in config.dismissed)) {
    return config;
  }
  const nextDismissed = { ...config.dismissed };
  delete nextDismissed[sessionId];
  return {
    ...config,
    dismissed: nextDismissed,
  };
}

export function resetRecentFeedSince(config: RecentFeedConfig, sinceAt: number): RecentFeedConfig {
  const safeSince = Number.isFinite(sinceAt) && sinceAt >= 0 ? sinceAt : 0;
  return {
    ...config,
    sinceAt: safeSince,
    dismissed: trimDismissedMap(config.dismissed, safeSince),
  };
}

export function readStoredRecentFeedConfig(
  storageKey: string = RECENT_FEED_STORAGE_KEY,
): RecentFeedConfig | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    return normalizeRecentFeedConfig(raw);
  } catch {
    return null;
  }
}

export function writeStoredRecentFeedConfig(
  config: RecentFeedConfig,
  storageKey: string = RECENT_FEED_STORAGE_KEY,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(config));
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent(RECENT_FEED_SYNC_EVENT, {
          detail: { storageKey, config },
        }),
      );
    }
  } catch {
    // Private mode / full storage: ignore persistence error.
  }
}

export function subscribeRecentFeedConfig(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => undefined;
  }
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === RECENT_FEED_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener(RECENT_FEED_SYNC_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(RECENT_FEED_SYNC_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

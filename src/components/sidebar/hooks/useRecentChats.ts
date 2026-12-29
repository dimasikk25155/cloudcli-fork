import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { UI_PREFERENCES_SYNC_EVENT, type UiPreferencesSyncDetail } from '../../../hooks/uiPreferencesStore';
import { api, authenticatedFetch } from '../../../utils/api';
import type { Project } from '../../../types/app';
import type { AttentionItem } from '../../attention/types';
import { attentionStore } from '../../attention/useAttention';
import { archivedSessionsStore } from '../utils/archivedSessionsStore';
import {
  buildDismissedRecentChats,
  buildRecentChats,
  maxRecentActivityAt,
  RECENT_ERROR_MS,
  recentBaselineForTopN,
  recentStoreSource,
  type RecentChatRow,
  type RecentChatsUndo,
} from '../utils/recentChats';
import {
  buildDefaultExcludedProjectIds,
  DEFAULT_EXCLUDED_PROJECT_IDS,
  DEFAULT_RECENT_FEED_SEED_COUNT,
  dismissRecentChat,
  normalizeRecentFeedConfig,
  readStoredRecentFeedConfig,
  RECENT_FEED_CONFIG_VERSION,
  resetRecentFeedSince,
  restoreDismissedChat,
  subscribeRecentFeedConfig,
  toggleExcludedProject,
  writeStoredRecentFeedConfig,
  type RecentFeedConfig,
} from '../utils/recentFeedConfig';
import { STALE_SESSION_MAX_AGE_MS } from '../utils/staleSessions';

/** How long «Скрыто из «Всех сессий» · Вернуть» stays on screen. */
export const RECENT_UNDO_MS = 6_000;
const STALE_TICK_MS = 60_000;

type UseRecentChatsInput = {
  /** True only while the «Все сессии» tab or workspace board is open. */
  enabled: boolean;
  projects: Project[];
  /** Search query (already debounced). */
  query: string;
  selectedSessionId: string | null;
  /** Session IDs that stay visible even when older than the 7-day auto-hide cutoff. */
  pinnedSessionIds?: readonly string[];
  /** Called optimistically when a session is archived from this feed so sidebar projects stay in sync. */
  onSessionArchived?: (sessionId: string) => void;
  /** Called after restoring an archived session (or rolling back a failed archive) to refresh sidebar projects. */
  onSessionRestored?: (sessionId: string) => void | Promise<void>;
};

/**
 * Data of the «Все сессии» tab and «Рабочий стол»: live feed filtered by a
 * zero-baseline cutoff (`sinceAt`) and project exclusions, with synced real
 * archiving (`archiveChat` / `restoreArchived`) that keeps the board and left
 * sidebar projects in lockstep.
 */
export function useRecentChats({
  enabled,
  projects,
  query,
  selectedSessionId,
  pinnedSessionIds,
  onSessionArchived,
  onSessionRestored,
}: UseRecentChatsInput): {
  rows: RecentChatRow[];
  dismissedRows: RecentChatRow[];
  allItems: readonly AttentionItem[];
  total: number;
  excludedProjectIds: string[];
  toggleExcludeProject: (projectId: string) => void;
  closeChat: (row: RecentChatRow) => void;
  archiveChat: (row: RecentChatRow) => Promise<boolean>;
  restoreArchived: (sessionId: string) => Promise<boolean>;
  restoreDismissed: (sessionId: string) => void;
  resetFeed: () => void;
  undo: RecentChatsUndo | null;
  restoreLast: () => void;
  restoring: boolean;
  error: 'archive' | 'restore' | null;
} {
  // The whole status store is read only on the «Все сессии» tab: on «Проекты»
  // a status change must not re-render the sidebar.
  const source = useMemo(() => recentStoreSource(attentionStore, enabled), [enabled]);
  const { items, loaded } = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);

  const [config, setConfig] = useState<RecentFeedConfig | null>(() => readStoredRecentFeedConfig());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const configRef = useRef<RecentFeedConfig | null>(config);
  configRef.current = config;
  const [serverChecked, setServerChecked] = useState(false);
  const [undo, setUndo] = useState<RecentChatsUndo | null>(null);
  const [optimisticArchivedIds, setOptimisticArchivedIds] = useState<Set<string>>(() => new Set());
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<'archive' | 'restore' | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localMutatedRef = useRef(false);
  const savesInFlightRef = useRef(0);

  const applyServerRecentConfig = useCallback((rawConfig: unknown) => {
    if (savesInFlightRef.current > 0) return;
    const serverConfig = normalizeRecentFeedConfig(rawConfig);
    if (!serverConfig) return;
    const current = configRef.current;
    const currentTs = current?.updatedAt ?? 0;
    const incomingTs = serverConfig.updatedAt ?? 0;
    if (current && incomingTs < currentTs) return;
    if (current && JSON.stringify(current) === JSON.stringify(serverConfig)) return;
    configRef.current = serverConfig;
    setConfig(serverConfig);
    writeStoredRecentFeedConfig(serverConfig);
  }, []);

  const persistConfig = useCallback((next: RecentFeedConfig) => {
    localMutatedRef.current = true;
    const prevTs = configRef.current?.updatedAt ?? 0;
    const stamped: RecentFeedConfig = {
      ...next,
      updatedAt: Math.max(Date.now(), prevTs + 1),
    };
    configRef.current = stamped;
    setConfig(stamped);
    writeStoredRecentFeedConfig(stamped);
    savesInFlightRef.current += 1;
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ recentFeedConfig: JSON.stringify(stamped) }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const canonical = normalizeRecentFeedConfig(data?.preferences?.recentFeedConfig);
        if (canonical && (canonical.updatedAt ?? 0) > (configRef.current?.updatedAt ?? 0)) {
          configRef.current = canonical;
          setConfig(canonical);
          writeStoredRecentFeedConfig(canonical);
        }
      })
      .catch((error) => {
        console.warn('Failed to sync recent feed config to account:', error);
      })
      .finally(() => {
        savesInFlightRef.current = Math.max(0, savesInFlightRef.current - 1);
      });
  }, []);

  useEffect(() => subscribeRecentFeedConfig(() => {
    setConfig(readStoredRecentFeedConfig());
  }), []);

  useEffect(() => {
    let cancelled = false;
    const pull = () => {
      if (savesInFlightRef.current > 0) return;
      authenticatedFetch('/api/settings/ui-preferences')
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (cancelled) return;
          if (!localMutatedRef.current || (normalizeRecentFeedConfig(data?.preferences?.recentFeedConfig)?.updatedAt ?? 0) > (configRef.current?.updatedAt ?? 0)) {
            applyServerRecentConfig(data?.preferences?.recentFeedConfig);
          }
        })
        .catch((error) => {
          console.warn('Failed to load account recent feed config:', error);
        })
        .finally(() => {
          if (!cancelled) {
            setServerChecked(true);
          }
        });
    };
    pull();

    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<UiPreferencesSyncDetail>).detail;
      if (detail?.rawPreferences && 'recentFeedConfig' in detail.rawPreferences) {
        applyServerRecentConfig(detail.rawPreferences.recentFeedConfig);
        return;
      }
      pull();
    };
    window.addEventListener(UI_PREFERENCES_SYNC_EVENT, onSync);
    return () => {
      cancelled = true;
      window.removeEventListener(UI_PREFERENCES_SYNC_EVENT, onSync);
    };
  }, [applyServerRecentConfig]);

  // Statuses off in the mods, or not read yet: ask once when the tab opens.
  useEffect(() => {
    if (enabled && !loaded) {
      void attentionStore.refresh();
    }
  }, [enabled, loaded]);

  // Periodically advance `nowMs` so sessions crossing 7 days hide automatically without reload.
  useEffect(() => {
    if (!enabled) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), STALE_TICK_MS);
    return () => clearInterval(timer);
  }, [enabled]);

  const needsSeed = config === null || (config.version ?? 1) < RECENT_FEED_CONFIG_VERSION;

  // First visit or v1->v2 migration: seed with the newest 20 non-excluded chats
  // so Dima immediately sees recent chats (including active ones) without flooding 1068 old chats.
  useEffect(() => {
    if (!enabled || !serverChecked || !loaded || !needsSeed) {
      return;
    }
    const excludedIds = config
      ? config.excludedProjectIds
      : buildDefaultExcludedProjectIds(projects);
    const sinceAt = recentBaselineForTopN({
      items,
      projects,
      excludedProjectIds: new Set(excludedIds),
      limit: DEFAULT_RECENT_FEED_SEED_COUNT,
    });
    const initial: RecentFeedConfig = {
      version: RECENT_FEED_CONFIG_VERSION,
      sinceAt,
      excludedProjectIds: excludedIds,
      dismissed: {},
    };
    persistConfig(initial);
  }, [config, enabled, items, loaded, needsSeed, persistConfig, projects, serverChecked]);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    if (errorTimer.current) clearTimeout(errorTimer.current);
  }, []);

  // Once the server drops an archived session from the live attention list,
  // forget its optimistic hide so restoring it later brings it right back.
  useEffect(() => {
    if (optimisticArchivedIds.size === 0) return;
    const present = new Set(items.map((item) => item.sessionId));
    let changed = false;
    const next = new Set<string>();
    for (const id of optimisticArchivedIds) {
      if (present.has(id)) {
        next.add(id);
      } else {
        changed = true;
      }
    }
    if (changed) {
      setOptimisticArchivedIds(next);
    }
  }, [items, optimisticArchivedIds]);

  const scheduleError = useCallback((kind: 'archive' | 'restore') => {
    setError(kind);
    if (errorTimer.current) clearTimeout(errorTimer.current);
    errorTimer.current = setTimeout(() => {
      setError((current) => (current === kind ? null : current));
    }, RECENT_ERROR_MS);
  }, []);

  // While config is initializing or migrating, clamp to MAX_SAFE_INTEGER so
  // 1068 old chats never flash before the 20-chat cutoff is computed and saved.
  const effectiveSinceAt = !needsSeed && config ? config.sinceAt : Number.MAX_SAFE_INTEGER;
  const excludedProjectIds = useMemo(
    () => (config ? config.excludedProjectIds : [...DEFAULT_EXCLUDED_PROJECT_IDS]),
    [config],
  );
  const excludedSet = useMemo(() => new Set(excludedProjectIds), [excludedProjectIds]);
  const dismissed = useMemo(() => (!needsSeed && config ? config.dismissed : {}), [config, needsSeed]);

  const getCurrentConfig = useCallback((): RecentFeedConfig => {
    if (config && !needsSeed) return config;
    const excludedIds = config ? config.excludedProjectIds : buildDefaultExcludedProjectIds(projects);
    const sinceAt = recentBaselineForTopN({
      items,
      projects,
      excludedProjectIds: new Set(excludedIds),
      limit: DEFAULT_RECENT_FEED_SEED_COUNT,
    });
    return {
      version: RECENT_FEED_CONFIG_VERSION,
      sinceAt,
      excludedProjectIds: excludedIds,
      dismissed: {},
    };
  }, [config, items, needsSeed, projects]);

  const scheduleUndo = useCallback((nextUndo: RecentChatsUndo) => {
    setUndo(nextUndo);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => {
      setUndo((current) => (current === nextUndo ? null : current));
    }, RECENT_UNDO_MS);
  }, []);

  const keepIds = useMemo(
    () => (pinnedSessionIds && pinnedSessionIds.length > 0 ? new Set(pinnedSessionIds) : undefined),
    [pinnedSessionIds],
  );

  const all = useMemo(
    () => (enabled
      ? buildRecentChats({
          items,
          projects,
          closedIds: optimisticArchivedIds,
          keepId: selectedSessionId,
          keepIds,
          sinceAt: effectiveSinceAt,
          maxAgeMs: STALE_SESSION_MAX_AGE_MS,
          nowMs,
          excludedProjectIds: excludedSet,
          dismissed,
        })
      : []),
    [dismissed, effectiveSinceAt, enabled, excludedSet, items, keepIds, nowMs, optimisticArchivedIds, projects, selectedSessionId],
  );

  const rows = useMemo(
    () => (enabled && query.trim()
      ? buildRecentChats({
          items,
          projects,
          closedIds: optimisticArchivedIds,
          keepId: selectedSessionId,
          keepIds,
          query,
          sinceAt: effectiveSinceAt,
          maxAgeMs: 0,
          nowMs,
          excludedProjectIds: excludedSet,
          dismissed,
        })
      : all),
    [all, dismissed, effectiveSinceAt, enabled, excludedSet, items, keepIds, nowMs, optimisticArchivedIds, projects, query, selectedSessionId],
  );

  const dismissedRows = useMemo(
    () => (enabled
      ? buildDismissedRecentChats({
          items,
          projects,
          keepId: selectedSessionId,
          sinceAt: effectiveSinceAt,
          excludedProjectIds: excludedSet,
          dismissed,
        })
      : []),
    [dismissed, effectiveSinceAt, enabled, excludedSet, items, projects, selectedSessionId],
  );

  const toggleExcludeProject = useCallback((projectId: string) => {
    persistConfig(toggleExcludedProject(getCurrentConfig(), projectId));
  }, [getCurrentConfig, persistConfig]);

  const closeChat = useCallback((row: RecentChatRow) => {
    const dismissedAt = Math.max(Date.now(), row.activityAt);
    persistConfig(dismissRecentChat(getCurrentConfig(), row.sessionId, dismissedAt));
    scheduleUndo({ kind: 'dismiss', sessionId: row.sessionId, title: row.title });
  }, [getCurrentConfig, persistConfig, scheduleUndo]);

  const archiveChat = useCallback(async (row: RecentChatRow): Promise<boolean> => {
    setError(null);
    setOptimisticArchivedIds((prev) => {
      const next = new Set(prev);
      next.add(row.sessionId);
      return next;
    });
    onSessionArchived?.(row.sessionId);
    scheduleUndo({ kind: 'archive', sessionId: row.sessionId, title: row.title });

    try {
      const response = await api.deleteSession(row.sessionId, false);
      if (!response.ok) {
        throw new Error(`Archive failed with status ${response.status}`);
      }
      await Promise.all([attentionStore.refresh(), archivedSessionsStore.refresh()]);
      return true;
    } catch (err) {
      console.warn('[useRecentChats] Failed to archive session:', err);
      setOptimisticArchivedIds((prev) => {
        if (!prev.has(row.sessionId)) return prev;
        const next = new Set(prev);
        next.delete(row.sessionId);
        return next;
      });
      setUndo((current) => (
        current && current.kind === 'archive' && current.sessionId === row.sessionId ? null : current
      ));
      scheduleError('archive');
      void Promise.resolve(onSessionRestored?.(row.sessionId));
      return false;
    }
  }, [onSessionArchived, onSessionRestored, scheduleError, scheduleUndo]);

  const restoreArchived = useCallback(async (sessionId: string): Promise<boolean> => {
    if (restoring) return false;
    setRestoring(true);
    setError(null);
    // Clear any legacy board-local dismissal so the restored chat also returns to the board.
    const currentConfig = getCurrentConfig();
    if (sessionId in currentConfig.dismissed) {
      persistConfig({
        ...restoreDismissedChat(currentConfig, sessionId),
        version: RECENT_FEED_CONFIG_VERSION,
      });
    }
    setOptimisticArchivedIds((prev) => {
      if (!prev.has(sessionId)) return prev;
      const next = new Set(prev);
      next.delete(sessionId);
      return next;
    });
    archivedSessionsStore.removeSessionOptimistic(sessionId);

    try {
      const response = await api.restoreSession(sessionId);
      if (!response.ok) {
        throw new Error(`Restore failed with status ${response.status}`);
      }
      setUndo((current) => (
        current && current.kind === 'archive' && current.sessionId === sessionId ? null : current
      ));
      await Promise.all([
        attentionStore.refresh(),
        archivedSessionsStore.refresh(),
        Promise.resolve(onSessionRestored?.(sessionId)),
      ]);
      return true;
    } catch (err) {
      console.warn('[useRecentChats] Failed to restore archived session:', err);
      scheduleError('restore');
      void archivedSessionsStore.refresh();
      return false;
    } finally {
      setRestoring(false);
    }
  }, [getCurrentConfig, onSessionRestored, persistConfig, restoring, scheduleError]);

  const restoreDismissed = useCallback((sessionId: string) => {
    persistConfig(restoreDismissedChat(getCurrentConfig(), sessionId));
    setUndo((current) => (
      current && (current.kind === undefined || current.kind === 'dismiss') && current.sessionId === sessionId
        ? null
        : current
    ));
  }, [getCurrentConfig, persistConfig]);

  const resetFeed = useCallback(() => {
    const current = getCurrentConfig();
    const nextSince = Math.max(Date.now(), maxRecentActivityAt(items, projects));
    persistConfig({
      ...resetRecentFeedSince(current, nextSince),
      version: RECENT_FEED_CONFIG_VERSION,
    });
    scheduleUndo({
      kind: 'reset',
      previousSinceAt: current.sinceAt,
      previousDismissed: current.dismissed,
    });
  }, [getCurrentConfig, items, persistConfig, projects, scheduleUndo]);

  const restoreLast = useCallback(() => {
    if (!undo) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    if (undo.kind === 'archive') {
      void restoreArchived(undo.sessionId);
      return;
    }
    const current = getCurrentConfig();
    if (undo.kind === 'reset') {
      persistConfig({
        ...current,
        version: RECENT_FEED_CONFIG_VERSION,
        sinceAt: undo.previousSinceAt,
        dismissed: undo.previousDismissed,
      });
    } else {
      persistConfig({
        ...restoreDismissedChat(current, undo.sessionId),
        version: RECENT_FEED_CONFIG_VERSION,
      });
    }
    setUndo(null);
  }, [getCurrentConfig, persistConfig, restoreArchived, undo]);

  return {
    rows,
    dismissedRows,
    allItems: items,
    total: all.length,
    excludedProjectIds,
    toggleExcludeProject,
    closeChat,
    archiveChat,
    restoreArchived,
    restoreDismissed,
    resetFeed,
    undo,
    restoreLast,
    restoring,
    error,
  };
}

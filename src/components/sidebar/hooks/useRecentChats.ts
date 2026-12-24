import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { UI_PREFERENCES_SYNC_EVENT, type UiPreferencesSyncDetail } from '../../../hooks/uiPreferencesStore';
import { authenticatedFetch } from '../../../utils/api';
import type { Project } from '../../../types/app';
import type { AttentionItem } from '../../attention/types';
import { attentionStore } from '../../attention/useAttention';
import {
  buildDismissedRecentChats,
  buildRecentChats,
  maxRecentActivityAt,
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

/** How long «Скрыто из «Всех сессий» · Вернуть» stays on screen. */
export const RECENT_UNDO_MS = 6_000;

type UseRecentChatsInput = {
  /** True only while the «Все сессии» tab is open. */
  enabled: boolean;
  projects: Project[];
  /** Search query (already debounced). */
  query: string;
  selectedSessionId: string | null;
};

/**
 * Data of the «Все сессии» tab: live feed filtered by a zero-baseline cutoff
 * (`sinceAt`), project exclusions (with `million-dollar-idea` pre-excluded),
 * and tab-local dismissed chats. ✕ hides a chat ONLY inside this tab and never
 * touches the global Archive.
 */
export function useRecentChats({
  enabled,
  projects,
  query,
  selectedSessionId,
}: UseRecentChatsInput): {
  rows: RecentChatRow[];
  dismissedRows: RecentChatRow[];
  allItems: readonly AttentionItem[];
  total: number;
  excludedProjectIds: string[];
  toggleExcludeProject: (projectId: string) => void;
  closeChat: (row: RecentChatRow) => void;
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
  const configRef = useRef<RecentFeedConfig | null>(config);
  configRef.current = config;
  const [serverChecked, setServerChecked] = useState(false);
  const [undo, setUndo] = useState<RecentChatsUndo | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const all = useMemo(
    () => (enabled
      ? buildRecentChats({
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

  const rows = useMemo(
    () => (enabled && query.trim()
      ? buildRecentChats({
          items,
          projects,
          keepId: selectedSessionId,
          query,
          sinceAt: effectiveSinceAt,
          excludedProjectIds: excludedSet,
          dismissed,
        })
      : all),
    [all, dismissed, effectiveSinceAt, enabled, excludedSet, items, projects, query, selectedSessionId],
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
  }, [getCurrentConfig, persistConfig, undo]);

  return {
    rows,
    dismissedRows,
    allItems: items,
    total: all.length,
    excludedProjectIds,
    toggleExcludeProject,
    closeChat,
    restoreDismissed,
    resetFeed,
    undo,
    restoreLast,
    restoring: false,
    error: null,
  };
}

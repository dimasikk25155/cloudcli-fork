import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { authenticatedFetch } from '../../../utils/api';
import type { Project } from '../../../types/app';
import { attentionStore } from '../../attention/useAttention';
import {
  buildDismissedRecentChats,
  buildRecentChats,
  maxRecentActivityAt,
  recentStoreSource,
  type RecentChatRow,
  type RecentChatsUndo,
} from '../utils/recentChats';
import {
  createInitialRecentFeedConfig,
  DEFAULT_EXCLUDED_PROJECT_IDS,
  dismissRecentChat,
  normalizeRecentFeedConfig,
  readStoredRecentFeedConfig,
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
  const [serverChecked, setServerChecked] = useState(false);
  const [undo, setUndo] = useState<RecentChatsUndo | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localMutatedRef = useRef(false);

  const persistConfig = useCallback((next: RecentFeedConfig) => {
    localMutatedRef.current = true;
    setConfig(next);
    writeStoredRecentFeedConfig(next);
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ recentFeedConfig: JSON.stringify(next) }),
    }).catch((error) => {
      console.warn('Failed to sync recent feed config to account:', error);
    });
  }, []);

  useEffect(() => subscribeRecentFeedConfig(() => {
    setConfig(readStoredRecentFeedConfig());
  }), []);

  useEffect(() => {
    let cancelled = false;
    authenticatedFetch('/api/settings/ui-preferences')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || localMutatedRef.current) return;
        const serverConfig = normalizeRecentFeedConfig(data?.preferences?.recentFeedConfig);
        if (serverConfig) {
          setConfig(serverConfig);
          writeStoredRecentFeedConfig(serverConfig);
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
    return () => {
      cancelled = true;
    };
  }, []);

  // Statuses off in the mods, or not read yet: ask once when the tab opens.
  useEffect(() => {
    if (enabled && !loaded) {
      void attentionStore.refresh();
    }
  }, [enabled, loaded]);

  // First visit (no local or server config yet): start fresh from zero at the
  // newest existing activity so 1068 old chats never appear on screen.
  useEffect(() => {
    if (!enabled || !serverChecked || config !== null || !loaded) {
      return;
    }
    const maxActivity = maxRecentActivityAt(items, projects);
    const initial = createInitialRecentFeedConfig(Date.now(), projects, maxActivity);
    persistConfig(initial);
  }, [config, enabled, items, loaded, persistConfig, projects, serverChecked]);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  // While config is initializing on first run, clamp to MAX_SAFE_INTEGER so
  // old chats never flash before the baseline is saved.
  const effectiveSinceAt = config ? config.sinceAt : Number.MAX_SAFE_INTEGER;
  const excludedProjectIds = useMemo(
    () => (config ? config.excludedProjectIds : [...DEFAULT_EXCLUDED_PROJECT_IDS]),
    [config],
  );
  const excludedSet = useMemo(() => new Set(excludedProjectIds), [excludedProjectIds]);
  const dismissed = useMemo(() => (config ? config.dismissed : {}), [config]);

  const getCurrentConfig = useCallback((): RecentFeedConfig => {
    if (config) return config;
    return createInitialRecentFeedConfig(Date.now(), projects, maxRecentActivityAt(items, projects));
  }, [config, items, projects]);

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
    persistConfig(resetRecentFeedSince(current, nextSince));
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
        sinceAt: undo.previousSinceAt,
        dismissed: undo.previousDismissed,
      });
    } else {
      persistConfig(restoreDismissedChat(current, undo.sessionId));
    }
    setUndo(null);
  }, [getCurrentConfig, persistConfig, undo]);

  return {
    rows,
    dismissedRows,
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

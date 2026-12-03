import { useCallback, useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from 'react';

import { api } from '../../../utils/api';
import type { Project } from '../../../types/app';
import { attentionStore } from '../../attention/useAttention';
import {
  buildRecentChats,
  canRestore,
  recentCloseReducer,
  recentStoreSource,
  RECENT_CLOSE_INITIAL,
  RECENT_ERROR_MS,
  type RecentChatRow,
} from '../utils/recentChats';

/** How long «Чат в архиве · Вернуть» stays on screen. */
export const RECENT_UNDO_MS = 6_000;

type UseRecentChatsInput = {
  /** True only while the «Недавние» tab is open. */
  enabled: boolean;
  projects: Project[];
  /** Search query (already debounced). */
  query: string;
  selectedSessionId: string | null;
  /** The chat is archived on the server: drop it from the app state. */
  onArchived: (sessionId: string) => void;
  /** The chat came back from the archive: re-read the projects. */
  onRestored: () => void;
};

/**
 * Data of the «Недавние» tab: the status store (every non-archived chat that
 * has a status) joined with the loaded projects. ✕ archives at once and keeps
 * a 6 s «Вернуть»; the decision logic is the pure `recentCloseReducer`.
 */
export function useRecentChats({
  enabled,
  projects,
  query,
  selectedSessionId,
  onArchived,
  onRestored,
}: UseRecentChatsInput): {
  rows: RecentChatRow[];
  total: number;
  closeChat: (row: RecentChatRow) => void;
  undo: { sessionId: string; title: string } | null;
  restoreLast: () => void;
  /** «Вернуть» request in flight: the button is busy. */
  restoring: boolean;
  error: 'archive' | 'restore' | null;
} {
  // The whole status store is read only on the «Недавние» tab: on «Проекты»
  // a status change must not re-render the sidebar.
  const source = useMemo(() => recentStoreSource(attentionStore, enabled), [enabled]);
  const { items, loaded } = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  const [state, dispatch] = useReducer(recentCloseReducer, RECENT_CLOSE_INITIAL);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Sync guard against a double tap that lands before the next render.
  const restoringRef = useRef(false);

  // Statuses off in the mods, or not read yet: ask once when the tab opens.
  useEffect(() => {
    if (enabled && !loaded) {
      void attentionStore.refresh();
    }
  }, [enabled, loaded]);

  // A closed chat the server no longer lists is archived: forget its id, so a
  // chat brought back any way (the «Архив» tab) is a row again.
  useEffect(() => {
    if (enabled && loaded) {
      dispatch({ type: 'sync', presentIds: new Set(items.map((entry) => entry.sessionId)) });
    }
  }, [enabled, items, loaded]);

  // The error goes away by itself (or with the next action, see the reducer).
  useEffect(() => {
    if (!state.error) return undefined;
    const timer = setTimeout(() => dispatch({ type: 'clearError' }), RECENT_ERROR_MS);
    return () => clearTimeout(timer);
  }, [state.error]);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  const all = useMemo(
    () => (enabled
      ? buildRecentChats({ items, projects, closedIds: state.closedIds, keepId: selectedSessionId })
      : []),
    [enabled, items, projects, state.closedIds, selectedSessionId],
  );
  const rows = useMemo(
    () => (enabled && query.trim()
      ? buildRecentChats({ items, projects, closedIds: state.closedIds, keepId: selectedSessionId, query })
      : all),
    [all, enabled, items, projects, query, selectedSessionId, state.closedIds],
  );

  const closeChat = useCallback((row: RecentChatRow) => {
    dispatch({ type: 'close', sessionId: row.sessionId, title: row.title });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(
      () => dispatch({ type: 'undoExpired', sessionId: row.sessionId }),
      RECENT_UNDO_MS,
    );
    void (async () => {
      try {
        const response = await api.deleteSession(row.sessionId, false);
        if (!response.ok) {
          dispatch({ type: 'closeFailed', sessionId: row.sessionId });
          return;
        }
        onArchived(row.sessionId);
        // Read the list now, whatever the tab: the confirmed archive frees the id.
        await attentionStore.refresh();
        const snapshot = attentionStore.getSnapshot();
        if (snapshot.loaded) {
          dispatch({ type: 'sync', presentIds: new Set(snapshot.items.map((entry) => entry.sessionId)) });
        }
      } catch (error) {
        console.error('[Sidebar] Failed to archive a recent chat:', error);
        dispatch({ type: 'closeFailed', sessionId: row.sessionId });
      }
    })();
  }, [onArchived]);

  const restoreLast = useCallback(() => {
    const target = state.undo;
    if (!target || restoringRef.current || !canRestore(state)) return;
    restoringRef.current = true;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    dispatch({ type: 'restoreStarted', sessionId: target.sessionId });
    void (async () => {
      try {
        const response = await api.restoreSession(target.sessionId);
        if (!response.ok) {
          dispatch({ type: 'restoreFailed', sessionId: target.sessionId });
          return;
        }
        dispatch({ type: 'restored', sessionId: target.sessionId });
        onRestored();
        void attentionStore.refresh();
      } catch (error) {
        console.error('[Sidebar] Failed to restore a recent chat:', error);
        dispatch({ type: 'restoreFailed', sessionId: target.sessionId });
      } finally {
        restoringRef.current = false;
      }
    })();
  }, [onRestored, state]);

  return {
    rows,
    total: all.length,
    closeChat,
    undo: state.undo,
    restoreLast,
    restoring: state.restoring !== null,
    error: state.error,
  };
}

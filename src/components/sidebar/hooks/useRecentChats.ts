import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';

import { api } from '../../../utils/api';
import type { Project } from '../../../types/app';
import { attentionStore, useAttention } from '../../attention/useAttention';
import {
  buildRecentChats,
  recentCloseReducer,
  RECENT_CLOSE_INITIAL,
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
  error: string | null;
} {
  const { items, loaded, refresh } = useAttention();
  const [state, dispatch] = useReducer(recentCloseReducer, RECENT_CLOSE_INITIAL);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Statuses off in the mods, or not read yet: ask once when the tab opens.
  useEffect(() => {
    if (enabled && !loaded) {
      void refresh();
    }
  }, [enabled, loaded, refresh]);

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
        void attentionStore.refresh();
      } catch (error) {
        console.error('[Sidebar] Failed to archive a recent chat:', error);
        dispatch({ type: 'closeFailed', sessionId: row.sessionId });
      }
    })();
  }, [onArchived]);

  const restoreLast = useCallback(() => {
    const target = state.undo;
    if (!target) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    void (async () => {
      try {
        const response = await api.restoreSession(target.sessionId);
        if (!response.ok) {
          return;
        }
        dispatch({ type: 'restored', sessionId: target.sessionId });
        onRestored();
        void attentionStore.refresh();
      } catch (error) {
        console.error('[Sidebar] Failed to restore a recent chat:', error);
      }
    })();
  }, [onRestored, state.undo]);

  return {
    rows,
    total: all.length,
    closeChat,
    undo: state.undo,
    restoreLast,
    error: state.error,
  };
}

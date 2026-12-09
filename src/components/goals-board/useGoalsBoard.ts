import { useEffect, useSyncExternalStore } from 'react';

import { useWebSocket } from '../../contexts/WebSocketContext';
import type { ServerEvent } from '../../contexts/WebSocketContext';
import { useModEnabled } from '../../hooks/useModEnabled';
import { authenticatedFetch } from '../../utils/api';
import { GOALS_BOARD_CHANGED } from '../../../shared/goals-board';

import { createGoalsBoardStore } from './goalsBoardStore';

export const goalsBoardStore = createGoalsBoardStore(authenticatedFetch);

/**
 * Один раз в `AppContent`. При включённой «Доске целей» держит доску в ногу
 * с аккаунтом: читает на старте, после переподключения, когда вкладка снова
 * видна и когда доску поменяли на другом устройстве.
 */
export function useGoalsBoardSync(): void {
  const { subscribe } = useWebSocket();
  const enabled = useModEnabled('modGoalsBoard');

  useEffect(() => {
    if (!enabled) return undefined;
    void goalsBoardStore.refresh();
    const unsubscribe = subscribe((event: ServerEvent) => {
      if (event.kind === GOALS_BOARD_CHANGED || event.kind === 'websocket_reconnected') {
        void goalsBoardStore.refresh();
      }
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') void goalsBoardStore.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, subscribe]);
}

export function useGoalsBoard() {
  const enabled = useModEnabled('modGoalsBoard');
  const board = useSyncExternalStore(goalsBoardStore.subscribe, goalsBoardStore.get, goalsBoardStore.get);
  return { enabled, board };
}

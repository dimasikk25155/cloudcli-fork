import { useEffect, useSyncExternalStore } from 'react';

import { useWebSocket, type ServerEvent } from '../contexts/WebSocketContext';
import {
  reliableActionQueue,
  type ActionQueueSnapshot,
  type QueuedActionRecord,
} from '../utils/reliableActionQueue';

export function useActionQueueSnapshot(): ActionQueueSnapshot {
  return useSyncExternalStore(
    reliableActionQueue.subscribe,
    reliableActionQueue.getSnapshot,
    reliableActionQueue.getSnapshot,
  );
}

/** True while the given action key is in flight or waiting for network retry. */
export function useActionPending(key: string | null | undefined): boolean {
  const snapshot = useActionQueueSnapshot();
  return Boolean(key && snapshot.activeKeys.has(key));
}

export function useActionRecord(key: string | null | undefined): QueuedActionRecord | undefined {
  const snapshot = useActionQueueSnapshot();
  if (!key) return undefined;
  return snapshot.records.find((record) => record.key === key);
}

/**
 * Mount once at app root: immediately wakes sleeping retries as soon as the
 * browser reports connectivity back, the tab returns to foreground, or the
 * WebSocket reconnects.
 */
export function useActionQueueNetworkWakeup(): void {
  const { subscribe } = useWebSocket();

  useEffect(() => {
    const onOnline = () => {
      reliableActionQueue.wakeUp();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        reliableActionQueue.wakeUp();
      }
    };
    const unsubscribeWs = subscribe((event: ServerEvent) => {
      if (event.kind === 'websocket_reconnected') {
        reliableActionQueue.wakeUp();
      }
    });

    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribeWs();
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [subscribe]);
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

import { useWebSocket } from '../../contexts/WebSocketContext';
import type { ServerEvent } from '../../contexts/WebSocketContext';

import {
  applyBuildCheck,
  createInitialClientUpdateState,
  dismissAvailableBuild,
  fetchServerClientBuildId,
  isUpdateBannerVisible,
  readCurrentClientBuildId,
  resolveAppPrefix,
} from './clientUpdateModel';

const PASSIVE_CHECK_GAP_MS = 30_000;
const RECONNECT_CHECK_GAP_MS = 2_000;
const POLL_INTERVAL_MS = 5 * 60_000;
const INITIAL_CHECK_DELAY_MS = 15_000;

export type ClientUpdateBannerViewProps = {
  visible: boolean;
  onReload: () => void;
  onDismiss: () => void;
};

export function ClientUpdateBannerView({ visible, onReload, onDismiss }: ClientUpdateBannerViewProps) {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-client-update-banner
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] z-[65] flex justify-center px-3"
    >
      <div className="glass-surface glass-dense pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-primary/35 py-1 pl-3 pr-1.5 text-xs text-foreground shadow-lg">
        <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="truncate font-medium">Вышло обновление</span>
        <button
          type="button"
          onClick={onReload}
          className="shrink-0 rounded-full bg-primary px-2.5 py-1 text-[11.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Обновить страницу
        </button>
        <button
          type="button"
          onClick={onDismiss}
          title="Позже"
          aria-label="Скрыть напоминание об обновлении"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Quietly watches whether the server started serving a newer frontend bundle
 * hash than the one loaded in this tab. Checks on WebSocket reconnect, when
 * returning to the tab, and every 5 minutes while visible.
 */
export function ClientUpdateBanner() {
  const { subscribe } = useWebSocket();
  const [state, setState] = useState(() => createInitialClientUpdateState(readCurrentClientBuildId()));
  const lastCheckAtRef = useRef(0);
  const inFlightRef = useRef(false);
  const prefixRef = useRef<string | null>(null);

  const checkForUpdate = useCallback((minGapMs: number) => {
    if (!state.currentBuild || inFlightRef.current) return;
    const now = Date.now();
    if (now - lastCheckAtRef.current < minGapMs) return;
    lastCheckAtRef.current = now;
    inFlightRef.current = true;
    if (prefixRef.current === null) {
      prefixRef.current = resolveAppPrefix();
    }
    void fetchServerClientBuildId({ prefix: prefixRef.current })
      .then((latestBuild) => {
        if (latestBuild) {
          setState((prev) => applyBuildCheck(prev, latestBuild));
        }
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }, [state.currentBuild]);

  useEffect(() => {
    if (!state.currentBuild) return undefined;

    const unsubscribe = subscribe((event: ServerEvent) => {
      if (event.kind === 'websocket_reconnected') {
        checkForUpdate(RECONNECT_CHECK_GAP_MS);
      }
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdate(PASSIVE_CHECK_GAP_MS);
      }
    };
    const onFocus = () => {
      checkForUpdate(PASSIVE_CHECK_GAP_MS);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);

    const initialTimer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') {
        checkForUpdate(0);
      }
    }, INITIAL_CHECK_DELAY_MS);

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkForUpdate(PASSIVE_CHECK_GAP_MS);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.clearTimeout(initialTimer);
      window.clearInterval(pollTimer);
    };
  }, [checkForUpdate, state.currentBuild, subscribe]);

  const handleReload = useCallback(() => {
    window.location.reload();
  }, []);

  const handleDismiss = useCallback(() => {
    setState((prev) => dismissAvailableBuild(prev));
  }, []);

  return (
    <ClientUpdateBannerView
      visible={isUpdateBannerVisible(state)}
      onReload={handleReload}
      onDismiss={handleDismiss}
    />
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';

import { useWebSocket } from '../../contexts/WebSocketContext';
import type { ServerEvent } from '../../contexts/WebSocketContext';
import { UI_PREFERENCES_SYNC_EVENT, type UiPreferencesSyncDetail } from '../../hooks/uiPreferencesStore';
import type { GatewayEventKind } from '../../types/app';
import { authenticatedFetch } from '../../utils/api';
import {
  actionKeys,
  DEFAULT_ATTEMPT_TIMEOUT_MS,
  reliableActionQueue,
  RETRY_BACKOFF_MS,
  runFetchAttempt,
} from '../../utils/reliableActionQueue';

import { moveIdInList } from './homeBoardModel';
import {
  clampCardRect,
  clampPulseWidth,
  normalizeHomeBoardConfig,
  readStoredHomeBoardConfig,
  shouldAdoptIncomingHomeBoardConfig,
  stampHomeBoardConfig,
  subscribeHomeBoardConfig,
  writeStoredHomeBoardConfig,
  type BoardDensity,
  type BoardLayoutMode,
  type CardRect,
  type HomeBoardConfig,
  type PulsePersistedMode,
} from './homeBoardStore';

const UI_PREFERENCES_CHANGED: GatewayEventKind = 'ui_preferences_changed';
const SAVE_DEBOUNCE_MS = 180;
const LAYOUT_UNDO_MS = 15_000;

export type HomeBoardLayoutUndo = {
  cardRects: Record<string, CardRect>;
  cardZOrder: string[];
  projectOrder: string[];
  sessionOrderByProject: Record<string, string[]>;
};

export function useHomeBoardConfig(enabled: boolean) {
  const { subscribe: subscribeSocket } = useWebSocket();
  const [config, setConfig] = useState<HomeBoardConfig>(() => readStoredHomeBoardConfig());
  const [layoutUndo, setLayoutUndo] = useState<HomeBoardLayoutUndo | null>(null);

  const configRef = useRef<HomeBoardConfig>(config);
  configRef.current = config;

  const localMutatedRef = useRef(false);
  const serverLoadedRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const pendingSaveRef = useRef<HomeBoardConfig | null>(null);
  const savesInFlightRef = useRef(0);
  const needsPullAfterSaveRef = useRef(false);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyIncoming = useCallback((rawConfig: unknown) => {
    // Do not overwrite an in-flight local edit; it will reconcile on PUT response.
    if (saveTimerRef.current !== null || pendingSaveRef.current !== null || savesInFlightRef.current > 0) {
      needsPullAfterSaveRef.current = true;
      return;
    }
    const serverConfig = normalizeHomeBoardConfig(rawConfig);
    if (!serverConfig) return;
    if (
      shouldAdoptIncomingHomeBoardConfig(configRef.current, serverConfig, {
        preferIncomingOnTie: !localMutatedRef.current,
      })
    ) {
      configRef.current = serverConfig;
      setConfig(serverConfig);
      writeStoredHomeBoardConfig(serverConfig);
    }
  }, []);

  const pullFromServer = useCallback(() => {
    if (saveTimerRef.current !== null || pendingSaveRef.current !== null || savesInFlightRef.current > 0) {
      needsPullAfterSaveRef.current = true;
      return;
    }
    authenticatedFetch('/api/settings/ui-preferences')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        serverLoadedRef.current = true;
        applyIncoming(data?.preferences?.homeBoardConfig);
      })
      .catch((error) => {
        console.warn('Failed to load home board config from account:', error);
      });
  }, [applyIncoming]);

  const flushSave = useCallback((options?: { keepalive?: boolean }) => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const payload = pendingSaveRef.current;
    if (!payload) return;
    pendingSaveRef.current = null;

    savesInFlightRef.current += 1;
    const controller = options?.keepalive ? null : new AbortController();
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), DEFAULT_ATTEMPT_TIMEOUT_MS)
      : null;

    let shouldRetry = false;
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ homeBoardConfig: JSON.stringify(payload) }),
      ...(options?.keepalive ? { keepalive: true } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    })
      .then(async (response) => {
        if (!response.ok) {
          const retryable = response.status === 0 || response.status === 408 || response.status === 429 || response.status >= 500;
          if (retryable) {
            shouldRetry = true;
          }
          return null;
        }
        retryAttemptRef.current = 0;
        return response.json();
      })
      .then((data) => {
        if (!data) return;
        serverLoadedRef.current = true;
        // If another device saved an even newer layout, reconcile with the server's winner.
        const canonical = normalizeHomeBoardConfig(data?.preferences?.homeBoardConfig);
        if (canonical && canonical.updatedAt > configRef.current.updatedAt) {
          configRef.current = canonical;
          setConfig(canonical);
          writeStoredHomeBoardConfig(canonical);
        }
      })
      .catch((error) => {
        shouldRetry = true;
        console.warn('Failed to sync home board config to account:', error);
      })
      .finally(() => {
        if (timeoutId !== null) clearTimeout(timeoutId);
        savesInFlightRef.current = Math.max(0, savesInFlightRef.current - 1);
        if (shouldRetry && !options?.keepalive) {
          if (!pendingSaveRef.current) {
            pendingSaveRef.current = payload;
          }
          const delay = RETRY_BACKOFF_MS[Math.min(retryAttemptRef.current, RETRY_BACKOFF_MS.length - 1)] ?? 5_000;
          retryAttemptRef.current += 1;
          if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            flushSave();
          }, delay);
          return;
        }
        if (pendingSaveRef.current) {
          flushSave();
        } else if (needsPullAfterSaveRef.current && savesInFlightRef.current === 0) {
          needsPullAfterSaveRef.current = false;
          pullFromServer();
        }
      });
  }, [pullFromServer]);

  const scheduleSave = useCallback((next: HomeBoardConfig, delayMs: number = SAVE_DEBOUNCE_MS) => {
    pendingSaveRef.current = next;
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
    }
    if (delayMs <= 0) {
      saveTimerRef.current = null;
      flushSave();
      return;
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      flushSave();
    }, delayMs);
  }, [flushSave]);

  const persist = useCallback((
    updater: (current: HomeBoardConfig) => HomeBoardConfig,
    options?: { delayMs?: number },
  ) => {
    localMutatedRef.current = true;
    const current = configRef.current;
    const updated = updater(current);
    if (updated === current) return;

    const stamped = stampHomeBoardConfig(current, updated);
    configRef.current = stamped;
    setConfig(stamped);
    writeStoredHomeBoardConfig(stamped);
    scheduleSave(stamped, options?.delayMs ?? SAVE_DEBOUNCE_MS);
  }, [scheduleSave]);

  useEffect(() => subscribeHomeBoardConfig(() => {
    const stored = readStoredHomeBoardConfig();
    if (shouldAdoptIncomingHomeBoardConfig(configRef.current, stored)) {
      configRef.current = stored;
      setConfig(stored);
    }
  }), []);

  useEffect(() => {
    if (!enabled) return;
    pullFromServer();

    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<UiPreferencesSyncDetail>).detail;
      if (detail?.rawPreferences && 'homeBoardConfig' in detail.rawPreferences) {
        serverLoadedRef.current = true;
        applyIncoming(detail.rawPreferences.homeBoardConfig);
        return;
      }
      pullFromServer();
    };

    const unsubscribeWs = subscribeSocket((event: ServerEvent) => {
      if (event.kind === 'websocket_reconnected') {
        if (pendingSaveRef.current) flushSave();
        else pullFromServer();
      } else if (event.kind === UI_PREFERENCES_CHANGED) {
        pullFromServer();
      }
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        pullFromServer();
      } else if (document.visibilityState === 'hidden') {
        flushSave({ keepalive: true });
      }
    };

    const onFocus = () => {
      pullFromServer();
    };

    const onOnline = () => {
      if (pendingSaveRef.current) flushSave();
      else pullFromServer();
    };

    const onPageHide = () => {
      flushSave({ keepalive: true });
    };

    window.addEventListener(UI_PREFERENCES_SYNC_EVENT, onSync);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      unsubscribeWs();
      window.removeEventListener(UI_PREFERENCES_SYNC_EVENT, onSync);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', onPageHide);
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
    };
  }, [applyIncoming, enabled, flushSave, pullFromServer, subscribeSocket]);

  const setDensity = useCallback((density: BoardDensity) => {
    persist((c) => (c.density === density ? c : { ...c, density }));
  }, [persist]);

  const setShowPreview = useCallback((showPreview: boolean) => {
    persist((c) => (c.showPreview === showPreview ? c : { ...c, showPreview }));
  }, [persist]);

  const setLayoutMode = useCallback((layoutMode: BoardLayoutMode) => {
    persist((c) => (c.layoutMode === layoutMode ? c : { ...c, layoutMode }));
  }, [persist]);

  const bringCardToFront = useCallback((projectId: string) => {
    const current = configRef.current;
    if (current.cardZOrder[current.cardZOrder.length - 1] === projectId) return;
    // Before the initial server pull finishes, only update local z-order so a
    // stray click right after opening the tab can never push stale localStorage.
    if (!serverLoadedRef.current) {
      const next = {
        ...current,
        cardZOrder: [...current.cardZOrder.filter((id) => id !== projectId), projectId],
      };
      configRef.current = next;
      setConfig(next);
      return;
    }
    persist(
      (c) => {
        if (c.cardZOrder[c.cardZOrder.length - 1] === projectId) return c;
        const cardZOrder = [...c.cardZOrder.filter((id) => id !== projectId), projectId];
        return { ...c, cardZOrder };
      },
      { delayMs: 400 },
    );
  }, [persist]);

  const setCardRect = useCallback((
    projectId: string,
    rect: CardRect,
    baselineRects?: Record<string, CardRect>,
  ) => {
    persist((c) => {
      const clamped = clampCardRect(rect, rect);
      const nextRects: Record<string, CardRect> = { ...c.cardRects };
      // Freeze any currently visible unsaved cards on the first manual move so
      // future activity changes cannot reshuffle the rest of the desktop.
      if (baselineRects) {
        for (const [id, baseRect] of Object.entries(baselineRects)) {
          if (!(id in nextRects)) {
            nextRects[id] = clampCardRect(baseRect, baseRect);
          }
        }
      }
      nextRects[projectId] = clamped;
      const cardZOrder = [...c.cardZOrder.filter((id) => id !== projectId), projectId];
      return {
        ...c,
        cardRects: nextRects,
        cardZOrder,
      };
    });
  }, [persist]);

  const resetCardRect = useCallback((projectId: string) => {
    persist((c) => {
      if (!(projectId in c.cardRects)) return c;
      const nextRects = { ...c.cardRects };
      delete nextRects[projectId];
      return {
        ...c,
        cardRects: nextRects,
        cardZOrder: c.cardZOrder.filter((id) => id !== projectId),
      };
    });
  }, [persist]);

  const resetAllCardRects = useCallback(() => {
    const current = configRef.current;
    const hadCustom =
      Object.keys(current.cardRects).length > 0 ||
      current.projectOrder.length > 0 ||
      Object.keys(current.sessionOrderByProject).length > 0;
    if (hadCustom) {
      const snapshot: HomeBoardLayoutUndo = {
        cardRects: { ...current.cardRects },
        cardZOrder: [...current.cardZOrder],
        projectOrder: [...current.projectOrder],
        sessionOrderByProject: { ...current.sessionOrderByProject },
      };
      setLayoutUndo(snapshot);
      if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => {
        setLayoutUndo((prev) => (prev === snapshot ? null : prev));
      }, LAYOUT_UNDO_MS);
    }

    persist((c) => ({
      ...c,
      cardRects: {},
      cardZOrder: [],
      projectOrder: [],
      sessionOrderByProject: {},
    }));
  }, [persist]);

  const restoreLayoutUndo = useCallback(() => {
    if (!layoutUndo) return;
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const snapshot = layoutUndo;
    setLayoutUndo(null);
    persist((c) => ({
      ...c,
      cardRects: snapshot.cardRects,
      cardZOrder: snapshot.cardZOrder,
      projectOrder: snapshot.projectOrder,
      sessionOrderByProject: snapshot.sessionOrderByProject,
    }));
  }, [layoutUndo, persist]);

  const persistQueuedPin = useCallback((
    key: string,
    label: string,
    doneLabel: string,
    updater: (current: HomeBoardConfig) => HomeBoardConfig,
  ) => {
    if (reliableActionQueue.isPending(key)) {
      reliableActionQueue.nudge(key);
      return;
    }

    localMutatedRef.current = true;
    const current = configRef.current;
    const updated = updater(current);
    if (updated === current) return;

    const stamped = stampHomeBoardConfig(current, updated);
    configRef.current = stamped;
    setConfig(stamped);
    writeStoredHomeBoardConfig(stamped);

    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    pendingSaveRef.current = null;

    reliableActionQueue.enqueue({
      key,
      label,
      doneLabel,
      run: async (signal) => {
        savesInFlightRef.current += 1;
        try {
          return await runFetchAttempt(
            () => authenticatedFetch('/api/settings/ui-preferences', {
              method: 'PUT',
              body: JSON.stringify({ homeBoardConfig: JSON.stringify(configRef.current) }),
              signal,
            }),
            {
              fallbackError: 'Не удалось сохранить закрепление',
              parseSuccess: (response) => response.json(),
            },
          );
        } finally {
          savesInFlightRef.current = Math.max(0, savesInFlightRef.current - 1);
        }
      },
      onSuccess: (raw) => {
        serverLoadedRef.current = true;
        retryAttemptRef.current = 0;
        const data = raw as { preferences?: { homeBoardConfig?: unknown } } | null;
        const canonical = normalizeHomeBoardConfig(data?.preferences?.homeBoardConfig);
        if (canonical && canonical.updatedAt > configRef.current.updatedAt) {
          configRef.current = canonical;
          setConfig(canonical);
          writeStoredHomeBoardConfig(canonical);
        }
        if (pendingSaveRef.current) {
          flushSave();
        } else if (needsPullAfterSaveRef.current && savesInFlightRef.current === 0) {
          needsPullAfterSaveRef.current = false;
          pullFromServer();
        }
      },
      onPermanentError: () => {
        pullFromServer();
      },
    });
  }, [flushSave, pullFromServer]);

  const togglePinProject = useCallback((projectId: string) => {
    const exists = configRef.current.pinnedProjectIds.includes(projectId);
    persistQueuedPin(
      actionKeys.boardPinProject(projectId),
      exists ? 'Открепление блока' : 'Закрепление блока',
      exists ? 'Блок откреплён' : 'Блок закреплён',
      (c) => {
        const pinnedProjectIds = c.pinnedProjectIds.includes(projectId)
          ? c.pinnedProjectIds.filter((id) => id !== projectId)
          : [projectId, ...c.pinnedProjectIds];
        return { ...c, pinnedProjectIds };
      },
    );
  }, [persistQueuedPin]);

  const togglePinSession = useCallback((sessionId: string) => {
    const exists = configRef.current.pinnedSessionIds.includes(sessionId);
    persistQueuedPin(
      actionKeys.boardPinSession(sessionId),
      exists ? 'Открепление сессии' : 'Закрепление сессии',
      exists ? 'Сессия откреплена' : 'Сессия закреплена',
      (c) => {
        const pinnedSessionIds = c.pinnedSessionIds.includes(sessionId)
          ? c.pinnedSessionIds.filter((id) => id !== sessionId)
          : [sessionId, ...c.pinnedSessionIds];
        return { ...c, pinnedSessionIds };
      },
    );
  }, [persistQueuedPin]);

  const reorderProjects = useCallback((visibleIds: readonly string[], fromId: string, toId: string) => {
    if (fromId === toId) return;
    persist((c) => {
      const merged = [...visibleIds];
      for (const id of c.projectOrder) {
        if (!merged.includes(id)) merged.push(id);
      }
      return { ...c, projectOrder: moveIdInList(merged, fromId, toId) };
    });
  }, [persist]);

  const reorderSessions = useCallback((projectId: string, visibleIds: readonly string[], fromId: string, toId: string) => {
    if (fromId === toId) return;
    persist((c) => {
      const existing = c.sessionOrderByProject[projectId] ?? [];
      const merged = [...visibleIds];
      for (const id of existing) {
        if (!merged.includes(id)) merged.push(id);
      }
      return {
        ...c,
        sessionOrderByProject: {
          ...c.sessionOrderByProject,
          [projectId]: moveIdInList(merged, fromId, toId),
        },
      };
    });
  }, [persist]);

  const resetProjectOrder = useCallback(() => {
    persist((c) => ({ ...c, projectOrder: [], sessionOrderByProject: {} }));
  }, [persist]);

  const setPulseMode = useCallback((pulseMode: PulsePersistedMode) => {
    persist((c) => (c.pulseMode === pulseMode ? c : { ...c, pulseMode }));
  }, [persist]);

  const setPulseWidth = useCallback((pulseWidth: number) => {
    const clamped = clampPulseWidth(pulseWidth);
    persist((c) => (c.pulseWidth === clamped ? c : { ...c, pulseWidth: clamped }));
  }, [persist]);

  return {
    config,
    layoutUndo,
    setDensity,
    setShowPreview,
    setLayoutMode,
    bringCardToFront,
    setCardRect,
    resetCardRect,
    resetAllCardRects,
    restoreLayoutUndo,
    togglePinProject,
    togglePinSession,
    reorderProjects,
    reorderSessions,
    resetProjectOrder,
    setPulseMode,
    setPulseWidth,
  };
}

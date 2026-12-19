import { useCallback, useEffect, useRef, useState } from 'react';

import { authenticatedFetch } from '../../utils/api';
import { UI_PREFERENCES_SYNC_EVENT } from '../../hooks/uiPreferencesStore';

import { moveIdInList } from './homeBoardModel';
import {
  clampCardRect,
  clampPulseWidth,
  normalizeHomeBoardConfig,
  readStoredHomeBoardConfig,
  subscribeHomeBoardConfig,
  writeStoredHomeBoardConfig,
  type BoardDensity,
  type BoardLayoutMode,
  type CardRect,
  type HomeBoardConfig,
  type PulsePersistedMode,
} from './homeBoardStore';

export function useHomeBoardConfig(enabled: boolean) {
  const [config, setConfig] = useState<HomeBoardConfig>(() => readStoredHomeBoardConfig());
  const localMutatedRef = useRef(false);

  const persist = useCallback((updater: (current: HomeBoardConfig) => HomeBoardConfig) => {
    localMutatedRef.current = true;
    setConfig((current) => {
      const next = updater(current);
      writeStoredHomeBoardConfig(next);
      authenticatedFetch('/api/settings/ui-preferences', {
        method: 'PUT',
        body: JSON.stringify({ homeBoardConfig: JSON.stringify(next) }),
      }).catch((error) => {
        console.warn('Failed to sync home board config to account:', error);
      });
      return next;
    });
  }, []);

  useEffect(() => subscribeHomeBoardConfig(() => {
    setConfig(readStoredHomeBoardConfig());
  }), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const pull = () => {
      authenticatedFetch('/api/settings/ui-preferences')
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (cancelled || localMutatedRef.current) return;
          const serverConfig = normalizeHomeBoardConfig(data?.preferences?.homeBoardConfig);
          if (serverConfig) {
            setConfig(serverConfig);
            writeStoredHomeBoardConfig(serverConfig);
          }
        })
        .catch((error) => {
          console.warn('Failed to load home board config from account:', error);
        });
    };
    pull();
    const onSync = () => {
      localMutatedRef.current = false;
      pull();
    };
    window.addEventListener(UI_PREFERENCES_SYNC_EVENT, onSync);
    return () => {
      cancelled = true;
      window.removeEventListener(UI_PREFERENCES_SYNC_EVENT, onSync);
    };
  }, [enabled]);

  const setDensity = useCallback((density: BoardDensity) => {
    persist((c) => ({ ...c, density }));
  }, [persist]);

  const setShowPreview = useCallback((showPreview: boolean) => {
    persist((c) => ({ ...c, showPreview }));
  }, [persist]);

  const setLayoutMode = useCallback((layoutMode: BoardLayoutMode) => {
    persist((c) => ({ ...c, layoutMode }));
  }, [persist]);

  const bringCardToFront = useCallback((projectId: string) => {
    persist((c) => {
      if (c.cardZOrder[c.cardZOrder.length - 1] === projectId) return c;
      const cardZOrder = [...c.cardZOrder.filter((id) => id !== projectId), projectId];
      return { ...c, cardZOrder };
    });
  }, [persist]);

  const setCardRect = useCallback((projectId: string, rect: CardRect) => {
    persist((c) => {
      const clamped = clampCardRect(rect, rect);
      const cardZOrder = [...c.cardZOrder.filter((id) => id !== projectId), projectId];
      return {
        ...c,
        cardRects: {
          ...c.cardRects,
          [projectId]: clamped,
        },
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
    persist((c) => ({
      ...c,
      cardRects: {},
      cardZOrder: [],
      projectOrder: [],
      sessionOrderByProject: {},
    }));
  }, [persist]);

  const togglePinProject = useCallback((projectId: string) => {
    persist((c) => {
      const exists = c.pinnedProjectIds.includes(projectId);
      const pinnedProjectIds = exists
        ? c.pinnedProjectIds.filter((id) => id !== projectId)
        : [projectId, ...c.pinnedProjectIds];
      return { ...c, pinnedProjectIds };
    });
  }, [persist]);

  const togglePinSession = useCallback((sessionId: string) => {
    persist((c) => {
      const exists = c.pinnedSessionIds.includes(sessionId);
      const pinnedSessionIds = exists
        ? c.pinnedSessionIds.filter((id) => id !== sessionId)
        : [sessionId, ...c.pinnedSessionIds];
      return { ...c, pinnedSessionIds };
    });
  }, [persist]);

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
    persist((c) => ({ ...c, pulseMode }));
  }, [persist]);

  const setPulseWidth = useCallback((pulseWidth: number) => {
    persist((c) => ({ ...c, pulseWidth: clampPulseWidth(pulseWidth) }));
  }, [persist]);

  return {
    config,
    setDensity,
    setShowPreview,
    setLayoutMode,
    bringCardToFront,
    setCardRect,
    resetCardRect,
    resetAllCardRects,
    togglePinProject,
    togglePinSession,
    reorderProjects,
    reorderSessions,
    resetProjectOrder,
    setPulseMode,
    setPulseWidth,
  };
}

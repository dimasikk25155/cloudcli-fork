import { useCallback, useEffect, useRef, useState } from 'react';

import { authenticatedFetch } from '../../utils/api';
import { UI_PREFERENCES_SYNC_EVENT } from '../../hooks/uiPreferencesStore';

import { moveIdInList } from './homeBoardModel';
import {
  clampPulseWidth,
  normalizeHomeBoardConfig,
  readStoredHomeBoardConfig,
  subscribeHomeBoardConfig,
  writeStoredHomeBoardConfig,
  type BoardDensity,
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
    togglePinProject,
    togglePinSession,
    reorderProjects,
    reorderSessions,
    resetProjectOrder,
    setPulseMode,
    setPulseWidth,
  };
}

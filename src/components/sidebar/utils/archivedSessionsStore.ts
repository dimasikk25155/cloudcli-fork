import { useEffect, useSyncExternalStore } from 'react';

import { api } from '../../../utils/api';
import type { ArchivedProjectListItem, ArchivedSessionListItem } from '../types/types';

type ArchivedProjectsApiPayload = {
  data?: {
    projects?: ArchivedProjectListItem[];
  };
};

type ArchivedSessionsApiPayload = {
  data?: {
    sessions?: ArchivedSessionListItem[];
  };
};

export type ArchivedSessionsSnapshot = {
  archivedProjects: ArchivedProjectListItem[];
  archivedSessions: ArchivedSessionListItem[];
  loading: boolean;
  loaded: boolean;
};

const INITIAL_SNAPSHOT: ArchivedSessionsSnapshot = {
  archivedProjects: [],
  archivedSessions: [],
  loading: false,
  loaded: false,
};

let snapshot: ArchivedSessionsSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();
let inFlightRefresh: Promise<void> | null = null;
let refreshQueued = false;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setSnapshot(next: ArchivedSessionsSnapshot): void {
  snapshot = next;
  emit();
}

async function runRefresh(): Promise<void> {
  if (inFlightRefresh) {
    refreshQueued = true;
    return inFlightRefresh;
  }

  const execute = async (): Promise<void> => {
    setSnapshot({ ...snapshot, loading: true });
    try {
      const [archivedProjectsResponse, archivedSessionsResponse] = await Promise.all([
        api.archivedProjects(),
        api.getArchivedSessions(),
      ]);

      if (!archivedProjectsResponse.ok) {
        throw new Error(`Failed to load archived projects: ${archivedProjectsResponse.status}`);
      }
      if (!archivedSessionsResponse.ok) {
        throw new Error(`Failed to load archived sessions: ${archivedSessionsResponse.status}`);
      }

      const archivedProjectsPayload = (await archivedProjectsResponse.json()) as ArchivedProjectsApiPayload;
      const archivedSessionsPayload = (await archivedSessionsResponse.json()) as ArchivedSessionsApiPayload;
      const nextProjects = Array.isArray(archivedProjectsPayload.data?.projects)
        ? archivedProjectsPayload.data.projects
        : [];
      const archivedProjectIds = new Set(nextProjects.map((project) => project.projectId));
      const nextStandaloneSessions = Array.isArray(archivedSessionsPayload.data?.sessions)
        ? archivedSessionsPayload.data.sessions.filter(
            (session) => !session.projectId || !archivedProjectIds.has(session.projectId),
          )
        : [];

      setSnapshot({
        archivedProjects: nextProjects,
        archivedSessions: nextStandaloneSessions,
        loading: false,
        loaded: true,
      });
    } catch (error) {
      console.error('[ArchiveStore] Failed to load archived sessions:', error);
      setSnapshot({ ...snapshot, loading: false });
    }
  };

  inFlightRefresh = (async () => {
    try {
      await execute();
      while (refreshQueued) {
        refreshQueued = false;
        await execute();
      }
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export const archivedSessionsStore = {
  getSnapshot(): ArchivedSessionsSnapshot {
    return snapshot;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  refresh(): Promise<void> {
    return runRefresh();
  },
  /** Optimistically removes one restored/deleted session from the cached archive list. */
  removeSessionOptimistic(sessionId: string): void {
    if (!snapshot.archivedSessions.some((item) => item.sessionId === sessionId)) {
      return;
    }
    setSnapshot({
      ...snapshot,
      archivedSessions: snapshot.archivedSessions.filter((item) => item.sessionId !== sessionId),
    });
  },
  /** Test helper to reset module state between runs. */
  reset(): void {
    snapshot = INITIAL_SNAPSHOT;
    inFlightRefresh = null;
    refreshQueued = false;
    emit();
  },
};

export function useArchivedSessions(enabled = true): ArchivedSessionsSnapshot & {
  refresh: () => Promise<void>;
} {
  const state = useSyncExternalStore(
    archivedSessionsStore.subscribe,
    archivedSessionsStore.getSnapshot,
    archivedSessionsStore.getSnapshot,
  );

  useEffect(() => {
    if (enabled && !state.loaded && !state.loading) {
      void archivedSessionsStore.refresh();
    }
  }, [enabled, state.loaded, state.loading]);

  return {
    ...state,
    refresh: archivedSessionsStore.refresh,
  };
}

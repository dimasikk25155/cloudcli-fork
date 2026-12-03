import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';

import { api } from '../../../utils/api';
import { usePaletteOps } from '../../../contexts/PaletteOpsContext';
import type { Project, ProjectSession, LLMProvider } from '../../../types/app';
import type { SessionActivityMap } from '../../../hooks/useSessionProtection';
import type {
  ArchivedProjectListItem,
  ArchivedSessionListItem,
  DeleteProjectConfirmation,
  ProjectSortOrder,
  SidebarSearchMode,
  SessionDeleteConfirmation,
  SessionSortOrder,
  SessionWithProvider,
} from '../types/types';
import {
  applyManualSessionOrder,
  buildRecentProjects,
  clearLegacyStarredProjectIds,
  filterProjects,
  getAllSessions,
  getProjectNewestCreated,
  isScratchProject,
  readExpandedJournalProjectIds,
  readLegacyStarredProjectIds,
  PROJECT_SORT_CHANGED_EVENT,
  PROJECT_SORT_STORAGE_KEY,
  readProjectSortOrder,
  readSessionSortOrder,
  SESSION_SORT_CHANGED_EVENT,
  SESSION_SORT_STORAGE_KEY,
  sortSessionsByPrompt,
  writeExpandedJournalProjectIds,
  writeProjectSortOrder,
  writeSessionSortOrder,
} from '../utils/utils';
import { sortProjects } from '../utils/projectSort';
import { onProjectSessionsRequest, setOpenSidebarProject } from '../utils/openProjectSessions';
import { useSidebarGroups } from '../groups/useSidebarGroups';

type ArchivedSessionsApiPayload = {
  success?: boolean;
  data?: {
    sessions?: ArchivedSessionListItem[];
  };
};

type ArchivedProjectsApiPayload = {
  success?: boolean;
  data?: {
    projects?: ArchivedProjectListItem[];
  };
};

type UseSidebarControllerArgs = {
  projects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  activeSessions: SessionActivityMap;
  isLoading: boolean;
  isMobile: boolean;
  t: TFunction;
  onRefresh: () => Promise<void> | void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: ProjectSession) => void;
  onSessionDelete?: (sessionId: string) => void;
  onLoadMoreSessions?: (projectId: string) => Promise<void> | void;
  // `projectId` is the DB-assigned identifier; callbacks use that post-migration.
  onProjectDelete?: (projectId: string) => void;
  setSidebarVisible: (visible: boolean) => void;
  sidebarVisible: boolean;
  /** Filter owned by the caller (phone: the bottom bar's search); both or neither. */
  searchFilter?: string;
  onSearchFilterChange?: (value: string) => void;
};

export function useSidebarController({
  projects,
  selectedProject,
  selectedSession,
  activeSessions,
  isLoading,
  isMobile,
  t,
  onRefresh,
  onProjectSelect,
  onSessionSelect,
  onSessionDelete,
  onLoadMoreSessions,
  onProjectDelete,
  setSidebarVisible,
  sidebarVisible,
  searchFilter: externalSearchFilter,
  onSearchFilterChange: onExternalSearchFilterChange,
}: UseSidebarControllerArgs) {
  const paletteOps = usePaletteOps();
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [editingProject, setEditingProject] = useState<string | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const [editingName, setEditingName] = useState('');
  const [initialSessionsLoaded, setInitialSessionsLoaded] = useState<Set<string>>(new Set());
  const [currentTime, setCurrentTime] = useState(new Date());
  const [projectSortOrder, setProjectSortOrder] = useState<ProjectSortOrder>(readProjectSortOrder);
  const [sessionSortOrder, setSessionSortOrder] = useState<SessionSortOrder>(readSessionSortOrder);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [editingSessionName, setEditingSessionName] = useState('');
  const [ownSearchFilter, setOwnSearchFilter] = useState('');
  // On a phone the query lives in the app shell and is typed in the bottom bar.
  const searchFilter = externalSearchFilter ?? ownSearchFilter;
  const setSearchFilter = onExternalSearchFilterChange ?? setOwnSearchFilter;
  const [deletingProjects, setDeletingProjects] = useState<Set<string>>(new Set());
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteProjectConfirmation | null>(null);
  const [sessionDeleteConfirmation, setSessionDeleteConfirmation] = useState<SessionDeleteConfirmation | null>(null);
  const [searchMode, setSearchMode] = useState<SidebarSearchMode>('projects');
  const [archivedProjects, setArchivedProjects] = useState<ArchivedProjectListItem[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<ArchivedSessionListItem[]>([]);
  const [isArchivedSessionsLoading, setIsArchivedSessionsLoading] = useState(false);
  // Map of sessionId -> ISO timestamp of the moment the user hid it from the
  // Recent journal. Synced to the server so the choice applies on every device.
  // Presence in the map is what hides a card: it stays hidden until the user
  // opens that session again.
  const [hiddenRecentSessions, setHiddenRecentSessions] = useState<Record<string, string>>({});
  const hiddenRecentSessionsRef = useRef<Record<string, string>>({});
  // Project groups the user unfolded in the Running/Recent views. Those views
  // keep every folder shut until a click, so this set is opt-in, not opt-out.
  const [expandedJournalProjects, setExpandedJournalProjects] = useState<Set<string>>(
    () => new Set(readExpandedJournalProjectIds()),
  );
  // Pinned card order per project ({ projectId -> sessionId[] }), also synced to
  // the server so the arrangement is the same on desktop and phone.
  const [sessionOrderByProject, setSessionOrderByProject] = useState<Record<string, string[]>>({});
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [optimisticStarByProjectId, setOptimisticStarByProjectId] = useState<Map<string, boolean>>(new Map());
  const [loadingMoreProjects, setLoadingMoreProjects] = useState<Set<string>>(new Set());
  const starToggleSequenceByProjectRef = useRef<Map<string, number>>(new Map());
  const migrationStartedRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);

  const isSidebarCollapsed = !isMobile && !sidebarVisible;
  const activeSessionIds = useMemo(() => new Set(activeSessions.keys()), [activeSessions]);
  const runningSessionsCount = activeSessionIds.size;

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 60000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setInitialSessionsLoaded(new Set());
  }, [projects]);

  useEffect(() => {
    // Auto-expand only when the selected project identity changes.
    // Depending on the full `selectedProject` object (or `selectedSession`) causes
    // websocket-driven list refreshes to re-open projects users manually collapsed.
    const selectedProjectId = selectedProject?.projectId;
    if (!selectedProjectId) {
      return;
    }

    // Home-screen tap selects a project with no session yet — unfold that
    // one folder so the session tree is on the left, everything else stays shut.
    setExpandedProjects((prev) => {
      if (prev.size === 1 && prev.has(selectedProjectId)) {
        return prev;
      }
      return new Set([selectedProjectId]);
    });
  }, [selectedProject?.projectId]);

  // Раскрытый проект шторки — для кнопки «новый чат» нижней панели.
  useEffect(() => {
    const open = searchMode === 'projects' && expandedProjects.size === 1
      ? [...expandedProjects][0]
      : null;
    setOpenSidebarProject(open);
  }, [expandedProjects, searchMode]);
  useEffect(() => () => setOpenSidebarProject(null), []);

  // «Домой» на телефоне просит показать чаты проекта: раскрыть только его и
  // подвести карточку к верху шторки (после того как список перерисовался).
  useEffect(() => onProjectSessionsRequest((projectId) => {
    setExpandedProjects((prev) => (prev.size === 1 && prev.has(projectId) ? prev : new Set([projectId])));
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const card = document.querySelector(`.app-sidebar [data-sidebar-project="${CSS.escape(projectId)}"]`);
      card?.scrollIntoView({ block: 'start' });
    }));
  }), []);

  useEffect(() => {
    if (projects.length > 0 && !isLoading) {
      const loadedProjects = new Set<string>();
      projects.forEach((project) => {
        if (project.sessions && project.sessions.length >= 0) {
          loadedProjects.add(project.projectId);
        }
      });
      setInitialSessionsLoaded(loadedProjects);
    }
  }, [projects, isLoading]);

  useEffect(() => {
    const loadSortOrder = () => {
      setProjectSortOrder(readProjectSortOrder());
    };

    loadSortOrder();

    // Another tab writes → `storage`; this tab (header switch, Settings) → our event.
    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === PROJECT_SORT_STORAGE_KEY) {
        loadSortOrder();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener(PROJECT_SORT_CHANGED_EVENT, loadSortOrder);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener(PROJECT_SORT_CHANGED_EVENT, loadSortOrder);
    };
  }, []);

  const changeProjectSortOrder = useCallback((order: ProjectSortOrder) => {
    setProjectSortOrder(order);
    writeProjectSortOrder(order);
  }, []);

  // Chat order inside projects; other tabs of this device follow via `storage`.
  useEffect(() => {
    const load = () => setSessionSortOrder(readSessionSortOrder());
    const handleStorage = (event: StorageEvent) => {
      if (event.key === SESSION_SORT_STORAGE_KEY) load();
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(SESSION_SORT_CHANGED_EVENT, load);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(SESSION_SORT_CHANGED_EVENT, load);
    };
  }, []);

  const changeSessionSortOrder = useCallback((order: SessionSortOrder) => {
    setSessionSortOrder(order);
    writeSessionSortOrder(order);
  }, []);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const fetchArchivedSessions = useCallback(async () => {
    setIsArchivedSessionsLoading(true);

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
      const nextProjects = Array.isArray(archivedProjectsPayload.data?.projects) ? archivedProjectsPayload.data.projects : [];
      const archivedProjectIds = new Set(nextProjects.map((project) => project.projectId));
      const nextStandaloneSessions = Array.isArray(archivedSessionsPayload.data?.sessions)
        ? archivedSessionsPayload.data.sessions.filter((session) => !session.projectId || !archivedProjectIds.has(session.projectId))
        : [];

      setArchivedProjects(nextProjects);
      setArchivedSessions(nextStandaloneSessions);
    } catch (error) {
      console.error('[Sidebar] Failed to load archived sessions:', error);
    } finally {
      setIsArchivedSessionsLoading(false);
    }
  }, []);

  const fetchHiddenRecentSessions = useCallback(async () => {
    try {
      const response = await api.getRecentHidden();
      if (!response.ok) {
        return;
      }
      const payload = (await response.json()) as { data?: { hidden?: Record<string, string> } };
      const hidden = payload.data?.hidden;
      if (hidden && typeof hidden === 'object') {
        setHiddenRecentSessions(hidden);
      }
    } catch (error) {
      console.error('[Sidebar] Failed to load recent-journal hidden list:', error);
    }
  }, []);

  useEffect(() => {
    hiddenRecentSessionsRef.current = hiddenRecentSessions;
  }, [hiddenRecentSessions]);

  /**
   * Applies one add/remove to the hidden list locally, then mirrors the very
   * same change on the server through a read-merge-write. Pushing the whole
   * local map instead used to wipe the stored list whenever the local copy was
   * stale — a failed initial load, or a card hidden on another device.
   */
  const mutateHiddenRecentSessions = useCallback(
    (mutate: (current: Record<string, string>) => Record<string, string>) => {
      setHiddenRecentSessions((previous) => mutate(previous));

      void (async () => {
        let base = hiddenRecentSessionsRef.current;

        try {
          const response = await api.getRecentHidden();
          if (response.ok) {
            const payload = (await response.json()) as { data?: { hidden?: Record<string, string> } };
            if (payload.data?.hidden && typeof payload.data.hidden === 'object') {
              base = payload.data.hidden;
            }
          }
        } catch (error) {
          console.error('[Sidebar] Failed to re-read recent-journal hidden list:', error);
        }

        try {
          await api.setRecentHidden(mutate(base));
        } catch (error) {
          console.error('[Sidebar] Failed to persist recent-journal hidden list:', error);
        }
      })();
    },
    [],
  );

  const hideSessionFromRecent = useCallback(
    (session: SessionWithProvider) => {
      const sessionId = String(session.id);
      const hiddenAt = new Date().toISOString();

      mutateHiddenRecentSessions((current) => ({ ...current, [sessionId]: hiddenAt }));
    },
    [mutateHiddenRecentSessions],
  );

  const unhideSessionFromRecent = useCallback(
    (sessionId: string) => {
      if (!hiddenRecentSessionsRef.current[sessionId]) {
        return;
      }

      mutateHiddenRecentSessions((current) => {
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
    },
    [mutateHiddenRecentSessions],
  );

  const expandJournalProject = useCallback((projectId: string) => {
    setExpandedJournalProjects((previous) => {
      if (previous.has(projectId)) {
        return previous;
      }

      const next = new Set(previous);
      next.add(projectId);
      writeExpandedJournalProjectIds([...next]);
      return next;
    });
  }, []);

  const fetchSessionOrder = useCallback(async () => {
    try {
      const response = await api.getSessionOrder();
      if (!response.ok) {
        return;
      }
      const payload = (await response.json()) as { data?: { order?: Record<string, string[]> } };
      const order = payload.data?.order;
      if (order && typeof order === 'object') {
        setSessionOrderByProject(order);
      }
    } catch (error) {
      console.error('[Sidebar] Failed to load pinned session order:', error);
    }
  }, []);

  const persistSessionOrder = useCallback(async (nextOrder: Record<string, string[]>) => {
    try {
      await api.setSessionOrder(nextOrder);
    } catch (error) {
      console.error('[Sidebar] Failed to persist pinned session order:', error);
    }
  }, []);

  /**
   * Commits a drag: `orderedSessionIds` is the visible list of a project after
   * the card was dropped. Previously pinned sessions that are not currently
   * visible (collapsed pagination, or a filtered Recent view) keep their
   * relative order and follow behind, so dragging in one view never scrambles
   * the other.
   */
  const reorderProjectSessions = useCallback(
    (projectId: string, orderedSessionIds: string[]) => {
      setSessionOrderByProject((previous) => {
        const visible = orderedSessionIds.map(String);
        const visibleSet = new Set(visible);
        const carriedOver = (previous[projectId] ?? []).filter((sessionId) => !visibleSet.has(sessionId));
        const next = { ...previous, [projectId]: [...visible, ...carriedOver] };
        void persistSessionOrder(next);
        return next;
      });
      // Dragging means «my own order»: in «Недавние» the list would snap back
      // to message time, so the drag switches to «Новые», where it holds.
      if (sessionSortOrder === 'prompt') changeSessionSortOrder('created');
    },
    [changeSessionSortOrder, persistSessionOrder, sessionSortOrder],
  );

  useEffect(() => {
    void fetchSessionOrder();
  }, [fetchSessionOrder]);

  useEffect(() => {
    if (migrationStartedRef.current) {
      return;
    }

    const legacyStarredProjectIds = readLegacyStarredProjectIds();
    if (legacyStarredProjectIds.length === 0) {
      return;
    }

    migrationStartedRef.current = true;

    const migrateLegacyStars = async () => {
      try {
        await api.migrateLegacyProjectStars(legacyStarredProjectIds);
        await onRefreshRef.current();
      } catch (error) {
        console.error('[Sidebar] Failed to migrate legacy starred projects:', error);
      } finally {
        clearLegacyStarredProjectIds();
      }
    };

    void migrateLegacyStars();
  }, [onRefresh]);

  useEffect(() => {
    void fetchArchivedSessions();
  }, [fetchArchivedSessions]);

  useEffect(() => {
    if (searchMode !== 'archived') {
      return;
    }

    // Refresh archive contents when the archived tab opens so restore actions
    // and background synchronizer updates are reflected without a full reload.
    void fetchArchivedSessions();
  }, [fetchArchivedSessions, searchMode]);

  useEffect(() => {
    void fetchHiddenRecentSessions();
  }, [fetchHiddenRecentSessions]);

  useEffect(() => {
    if (searchMode !== 'recent') {
      return;
    }

    // Re-sync the hidden list when the Recent tab opens so a card hidden on
    // another device (phone/desktop) is reflected here too.
    void fetchHiddenRecentSessions();
  }, [fetchHiddenRecentSessions, searchMode]);

  useEffect(() => {
    setOptimisticStarByProjectId((previous) => {
      if (previous.size === 0) {
        return previous;
      }

      const next = new Map(previous);
      let changed = false;

      for (const [projectId, optimisticValue] of previous.entries()) {
        const project = projects.find((candidate) => candidate.projectId === projectId);
        if (!project) {
          next.delete(projectId);
          changed = true;
          continue;
        }

        if (Boolean(project.isStarred) === optimisticValue) {
          next.delete(projectId);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
  }, [projects]);

  // Debounce search text updates so project filtering avoids running on
  // every keypress.
  useEffect(() => {
    const timeout = setTimeout(() => {
      setDebouncedSearchQuery(searchFilter.trim());
    }, 300);

    return () => {
      clearTimeout(timeout);
    };
  }, [searchFilter]);

  // All sidebar state keys (expanded, starred, loading, etc.) use the DB
  // `projectId` as their identifier after the migration.
  const toggleProject = useCallback(
    (projectId: string) => {
      if (searchMode === 'running' || searchMode === 'recent') {
        // These two views keep every group folded until a tap, so the click
        // records what the user opened — otherwise every refresh dumps the
        // session lists back open.
        setExpandedJournalProjects((prev) => {
          const next = new Set(prev);
          if (next.has(projectId)) {
            next.delete(projectId);
          } else {
            next.add(projectId);
          }
          writeExpandedJournalProjectIds([...next]);
          return next;
        });
        return;
      }

      setExpandedProjects((prev) => {
        const next = new Set<string>();
        if (!prev.has(projectId)) {
          next.add(projectId);
        }
        return next;
      });
    },
    [searchMode],
  );

  const handleSessionClick = useCallback(
    (session: SessionWithProvider, projectId: string) => {
      // Opening a hidden session means it is back in play, so it returns to the
      // Recent journal instead of staying invisible while being worked on.
      unhideSessionFromRecent(String(session.id));
      expandJournalProject(projectId);
      // Tag the session with its owning projectId so downstream handlers
      // can correlate it with the selectedProject in the app state.
      onSessionSelect({ ...session, __projectId: projectId });
    },
    [expandJournalProject, onSessionSelect, unhideSessionFromRecent],
  );

  const resolveProjectStarState = useCallback(
    (projectId: string): boolean => {
      if (optimisticStarByProjectId.has(projectId)) {
        return Boolean(optimisticStarByProjectId.get(projectId));
      }

      return projects.some((project) => project.projectId === projectId && Boolean(project.isStarred));
    },
    [optimisticStarByProjectId, projects],
  );

  const toggleStarProject = useCallback((projectId: string) => {
    const previousStarState = resolveProjectStarState(projectId);
    const optimisticStarState = !previousStarState;
    const latestSequence = (starToggleSequenceByProjectRef.current.get(projectId) ?? 0) + 1;
    starToggleSequenceByProjectRef.current.set(projectId, latestSequence);

    setOptimisticStarByProjectId((previous) => {
      const next = new Map(previous);
      next.set(projectId, optimisticStarState);
      return next;
    });

    const updateStar = async () => {
      try {
        const response = await api.toggleProjectStar(projectId);
        if (!response.ok) {
          const payload = (await response.json()) as { error?: string | { message?: string } };
          const errorPayload = payload.error;
          const message =
            typeof errorPayload === 'string'
              ? errorPayload
              : errorPayload && typeof errorPayload === 'object' && errorPayload.message
                ? errorPayload.message
                : t('messages.updateProjectError');
          throw new Error(message);
        }

        const payload = (await response.json()) as { isStarred?: boolean };
        const isLatestSequence = starToggleSequenceByProjectRef.current.get(projectId) === latestSequence;
        if (!isLatestSequence) {
          return;
        }

        setOptimisticStarByProjectId((previous) => {
          const next = new Map(previous);
          next.set(projectId, Boolean(payload.isStarred));
          return next;
        });
      } catch (error) {
        const isLatestSequence = starToggleSequenceByProjectRef.current.get(projectId) === latestSequence;
        if (!isLatestSequence) {
          return;
        }

        setOptimisticStarByProjectId((previous) => {
          const next = new Map(previous);
          next.set(projectId, previousStarState);
          return next;
        });
        console.error('[Sidebar] Failed to toggle project star:', error);
        alert(t('messages.updateProjectError'));
      }
    };

    void updateStar();
  }, [resolveProjectStarState, t]);

  const isProjectStarred = useCallback(
    (projectId: string) => resolveProjectStarState(projectId),
    [resolveProjectStarState],
  );

  const getProjectSessions = useCallback(
    (project: Project) => (sessionSortOrder === 'prompt'
      ? sortSessionsByPrompt(getAllSessions(project))
      : applyManualSessionOrder(getAllSessions(project), sessionOrderByProject[project.projectId])),
    [sessionOrderByProject, sessionSortOrder],
  );

  const loadMoreSessionsForProject = useCallback(async (projectId: string) => {
    if (!onLoadMoreSessions) {
      return;
    }

    let shouldLoad = false;
    setLoadingMoreProjects((previous) => {
      if (previous.has(projectId)) {
        return previous;
      }

      shouldLoad = true;
      const next = new Set(previous);
      next.add(projectId);
      return next;
    });

    if (!shouldLoad) {
      return;
    }

    try {
      await onLoadMoreSessions(projectId);
    } catch (error) {
      console.error('[Sidebar] Failed to load more sessions:', error);
      alert(t('messages.refreshError'));
    } finally {
      setLoadingMoreProjects((previous) => {
        const next = new Set(previous);
        next.delete(projectId);
        return next;
      });
    }
  }, [onLoadMoreSessions, t]);

  // Служебные каталоги агента (/tmp, .repro-tmp, scratchpad, пробники) в список
  // проектов не попадают: это не проекты, а следы работы, и они засоряли сайдбар
  // вперемешку с настоящими проектами.
  const visibleProjects = useMemo(() => projects.filter((project) => !isScratchProject(project)), [projects]);

  const projectsWithResolvedStarState = useMemo(() => {
    if (optimisticStarByProjectId.size === 0) {
      return visibleProjects;
    }

    return visibleProjects.map((project) => {
      const optimisticStarState = optimisticStarByProjectId.get(project.projectId);
      if (optimisticStarState === undefined) {
        return project;
      }

      const currentStarState = Boolean(project.isStarred);
      if (currentStarState === optimisticStarState) {
        return project;
      }

      return {
        ...project,
        isStarred: optimisticStarState,
      };
    });
  }, [optimisticStarByProjectId, visibleProjects]);

  const sortedProjects = useMemo(
    () => sortProjects(projectsWithResolvedStarState, projectSortOrder),
    [projectSortOrder, projectsWithResolvedStarState],
  );

  const runningProjects = useMemo(() => {
    if (activeSessionIds.size === 0) {
      return [];
    }

    return sortedProjects.reduce<Project[]>((acc, project) => {
      const sessions = (project.sessions ?? []).filter((session) => activeSessionIds.has(String(session.id)));
      const runningCount = sessions.length;

      if (runningCount === 0) {
        return acc;
      }

      acc.push({
        ...project,
        sessions,
        sessionMeta: {
          ...project.sessionMeta,
          total: runningCount,
          hasMore: false,
        },
      });
      return acc;
    }, []).sort((projectA, projectB) => {
      const byCreated = getProjectNewestCreated(projectB).getTime() - getProjectNewestCreated(projectA).getTime();
      if (byCreated !== 0) {
        return byCreated;
      }
      return (projectA.displayName || projectA.projectId).localeCompare(projectB.displayName || projectB.projectId);
    });
  }, [activeSessionIds, sortedProjects]);

  // The Recent journal: the most-recently-active sessions across every project,
  // minus the ones the user hid, re-grouped back under their projects so the
  // view reads like the Running tab but persists after a run finishes.
  // В «Проектах» у каждого проекта видно первые 8 чатов и «Показать ещё»
  // (SidebarProjectSessions + utils/sessionPreview.ts). Работающие, открытый
  // и закреплённые видны всегда. Поиск показывает все найденные — null.
  const { enabled: groupsOn, tree: groupsTree } = useSidebarGroups();
  const selectedSessionId = selectedSession?.id ? String(selectedSession.id) : null;
  const isSearching = debouncedSearchQuery.trim().length > 0;
  const sessionPreviewKeepIds = useMemo<ReadonlySet<string> | null>(() => {
    if (isSearching) {
      return null;
    }
    const keepIds = new Set<string>(activeSessionIds);
    if (selectedSessionId) {
      keepIds.add(selectedSessionId);
    }
    if (groupsOn) {
      groupsTree.pins.forEach((id) => keepIds.add(String(id)));
    }
    return keepIds;
  }, [activeSessionIds, groupsOn, groupsTree.pins, isSearching, selectedSessionId]);

  const recentProjects = useMemo(
    () => buildRecentProjects(sortedProjects, hiddenRecentSessions, sessionOrderByProject),
    [sortedProjects, hiddenRecentSessions, sessionOrderByProject],
  );

  const recentSessionsCount = useMemo(
    () => recentProjects.reduce((count, project) => count + (project.sessions?.length ?? 0), 0),
    [recentProjects],
  );

  const filteredProjects = useMemo(() => {
    const baseProjects =
      searchMode === 'running'
        ? runningProjects
        : searchMode === 'recent'
          ? recentProjects
          : sortedProjects;
    return filterProjects(baseProjects, debouncedSearchQuery);
  }, [debouncedSearchQuery, sortedProjects, recentProjects, runningProjects, searchMode]);

  const filteredArchivedSessions = useMemo(() => {
    const normalizedSearch = debouncedSearchQuery.trim().toLowerCase();
    if (!normalizedSearch) {
      return archivedSessions;
    }

    return archivedSessions.filter((session) => {
      const searchableFields = [
        session.sessionTitle,
        session.projectDisplayName,
        session.projectPath ?? '',
        session.provider,
      ];

      return searchableFields.some((value) => value.toLowerCase().includes(normalizedSearch));
    });
  }, [archivedSessions, debouncedSearchQuery]);

  const filteredArchivedProjects = useMemo(() => {
    const normalizedSearch = debouncedSearchQuery.trim().toLowerCase();
    if (!normalizedSearch) {
      return archivedProjects;
    }

    return archivedProjects.filter((project) => {
      const projectMatches = [
        project.displayName,
        project.fullPath || '',
      ].some((value) => value.toLowerCase().includes(normalizedSearch));

      if (projectMatches) {
        return true;
      }

      return getAllSessions(project).some((session) => {
        const sessionSummary =
          typeof session.summary === 'string' && session.summary.trim().length > 0
            ? session.summary
            : typeof session.name === 'string'
              ? session.name
              : '';

        return [
          sessionSummary,
          session.__provider,
        ].some((value) => value.toLowerCase().includes(normalizedSearch));
      });
    });
  }, [archivedProjects, debouncedSearchQuery]);

  const startEditing = useCallback((project: Project) => {
    // `editingProject` is keyed by projectId so it stays stable across
    // display-name mutations that happen while the input is open.
    setEditingProject(project.projectId);
    setEditingName(project.displayName);
  }, []);

  const cancelEditing = useCallback(() => {
    setEditingProject(null);
    setEditingName('');
  }, []);

  const saveProjectName = useCallback(
    // `projectId` is the DB primary key; the rename API resolves the path
    // through the `projects` table before writing the new display name.
    async (projectId: string) => {
      try {
        const response = await api.renameProject(projectId, editingName);
        if (response.ok) {
          await paletteOps.refreshProjects();
        } else {
          console.error('Failed to rename project');
        }
      } catch (error) {
        console.error('Error renaming project:', error);
      } finally {
        setEditingProject(null);
        setEditingName('');
      }
    },
    [editingName, paletteOps],
  );

  const showDeleteSessionConfirmation = useCallback(
    // Kept with project/provider arguments for component wiring compatibility;
    // deletion now uses only `sessionId` via /api/providers/sessions/:sessionId.
    (
      projectId: string | null,
      sessionId: string,
      sessionTitle: string,
      provider: SessionDeleteConfirmation['provider'] = 'claude',
      options: {
        isArchived?: boolean;
      } = {},
    ) => {
      setSessionDeleteConfirmation({
        projectId,
        sessionId,
        sessionTitle,
        provider,
        isArchived: Boolean(options.isArchived),
      });
    },
    [],
  );

  const confirmDeleteSession = useCallback(async (hardDelete = false) => {
    if (!sessionDeleteConfirmation) {
      return;
    }

    const { sessionId } = sessionDeleteConfirmation;
    setSessionDeleteConfirmation(null);

    try {
      const response = await api.deleteSession(sessionId, hardDelete);

      if (response.ok) {
        onSessionDelete?.(sessionId);
        await fetchArchivedSessions();
      } else {
        const errorText = await response.text();
        console.error('[Sidebar] Failed to delete session:', {
          status: response.status,
          error: errorText,
        });
        alert(t('messages.deleteSessionFailed'));
      }
    } catch (error) {
      console.error('[Sidebar] Error deleting session:', error);
      alert(t('messages.deleteSessionError'));
    }
  }, [fetchArchivedSessions, onSessionDelete, sessionDeleteConfirmation, t]);

  const requestProjectDelete = useCallback(
    (project: Project) => {
      setDeleteConfirmation({
        project,
        sessionCount: getProjectSessions(project).length,
      });
    },
    [getProjectSessions],
  );

  const confirmDeleteProject = useCallback(async (deleteData = false) => {
    if (!deleteConfirmation) {
      return;
    }

    const { project } = deleteConfirmation;

    setDeleteConfirmation(null);
    // Track in-flight deletes by projectId so the UI can disable actions
    // even if the project object is rebuilt while the request is flying.
    setDeletingProjects((prev) => new Set([...prev, project.projectId]));

    try {
      const response = await api.deleteProject(project.projectId, deleteData);

      if (response.ok) {
        onProjectDelete?.(project.projectId);
      } else {
        const data = (await response.json()) as { error?: string | { message?: string } };
        const err = data.error;
        const message =
          typeof err === 'string' ? err : err && typeof err === 'object' && err.message ? err.message : t('messages.deleteProjectFailed');
        alert(message);
      }
    } catch (error) {
      console.error('Error deleting project:', error);
      alert(t('messages.deleteProjectError'));
    } finally {
      setDeletingProjects((prev) => {
        const next = new Set(prev);
        next.delete(project.projectId);
        return next;
      });
    }
  }, [deleteConfirmation, onProjectDelete, t]);

  const handleProjectSelect = useCallback(
    (project: Project) => {
      onProjectSelect(project);
    },
    [onProjectSelect],
  );

  const openArchivedSession = useCallback((session: ArchivedSessionListItem) => {
    const activeProject = session.projectId
      ? projects.find((candidate) => candidate.projectId === session.projectId)
      : null;
    const archivedProject = session.projectId
      ? archivedProjects.find((candidate) => candidate.projectId === session.projectId)
      : null;
    const matchingProject = activeProject ?? archivedProject ?? null;
    const sessionPayload: ProjectSession = {
      id: session.sessionId,
      summary: session.sessionTitle,
      __provider: session.provider,
      __projectId: matchingProject?.projectId ?? session.projectId ?? undefined,
    };

    // Archived sessions still need a selected project context. Active projects
    // come from the normal sidebar list, while archived-project sessions resolve
    // through the archive payload loaded by this controller.
    if (matchingProject) {
      handleProjectSelect(matchingProject);
    }

    onSessionSelect(sessionPayload);
  }, [archivedProjects, handleProjectSelect, onSessionSelect, projects]);

  const restoreArchivedProject = useCallback(async (projectId: string) => {
    try {
      const response = await api.restoreProject(projectId);
      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Sidebar] Failed to restore project:', {
          status: response.status,
          error: errorText,
        });
        alert(t('messages.restoreProjectFailed', 'Failed to restore project. Please try again.'));
        return;
      }

      await Promise.all([
        Promise.resolve(onRefresh()),
        fetchArchivedSessions(),
      ]);
    } catch (error) {
      console.error('[Sidebar] Error restoring project:', error);
      alert(t('messages.restoreProjectError', 'Error restoring project. Please try again.'));
    }
  }, [fetchArchivedSessions, onRefresh, t]);

  const restoreArchivedSession = useCallback(async (sessionId: string) => {
    try {
      const response = await api.restoreSession(sessionId);
      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Sidebar] Failed to restore session:', {
          status: response.status,
          error: errorText,
        });
        alert(t('messages.restoreSessionFailed', 'Failed to restore session. Please try again.'));
        return;
      }

      await Promise.all([
        Promise.resolve(onRefresh()),
        fetchArchivedSessions(),
      ]);
    } catch (error) {
      console.error('[Sidebar] Error restoring session:', error);
      alert(t('messages.restoreSessionError', 'Error restoring session. Please try again.'));
    }
  }, [fetchArchivedSessions, onRefresh, t]);

  const refreshProjects = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        Promise.resolve(onRefresh()),
        fetchArchivedSessions(),
      ]);
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchArchivedSessions, onRefresh]);

  const updateSessionSummary = useCallback(
    // `_projectId` and `_provider` are preserved for compatibility with
    // existing sidebar callback signatures; backend rename only needs sessionId.
    async (_projectId: string, sessionId: string, summary: string, _provider: LLMProvider) => {
      const trimmed = summary.trim();
      if (!trimmed) {
        setEditingSession(null);
        setEditingSessionName('');
        return;
      }
      try {
        const response = await api.renameSession(sessionId, trimmed);
        if (response.ok) {
          await onRefresh();
        } else {
          console.error('[Sidebar] Failed to rename session:', response.status);
          alert(t('messages.renameSessionFailed'));
        }
      } catch (error) {
        console.error('[Sidebar] Error renaming session:', error);
        alert(t('messages.renameSessionError'));
      } finally {
        setEditingSession(null);
        setEditingSessionName('');
      }
    },
    [onRefresh, t],
  );

  const collapseSidebar = useCallback(() => {
    setSidebarVisible(false);
  }, [setSidebarVisible]);

  const expandSidebar = useCallback(() => {
    setSidebarVisible(true);
  }, [setSidebarVisible]);

  return {
    isSidebarCollapsed,
    expandedProjects,
    expandedJournalProjects,
    editingProject,
    showNewProject,
    editingName,
    initialSessionsLoaded,
    currentTime,
    projectSortOrder,
    changeProjectSortOrder,
    sessionSortOrder,
    changeSessionSortOrder,
    isRefreshing,
    editingSession,
    editingSessionName,
    searchFilter,
    deletingProjects,
    loadingMoreProjects,
    deleteConfirmation,
    sessionDeleteConfirmation,
    filteredProjects,
    runningSessionsCount,
    recentSessionsCount,
    hideSessionFromRecent,
    expandJournalProject,
    archivedProjects: filteredArchivedProjects,
    archivedSessions: filteredArchivedSessions,
    archivedSessionsCount: archivedProjects.length + archivedSessions.length,
    isArchivedSessionsLoading,
    toggleProject,
    reorderProjectSessions,
    handleSessionClick,
    toggleStarProject,
    isProjectStarred,
    getProjectSessions,
    loadMoreSessionsForProject,
    sessionPreviewKeepIds,
    startEditing,
    cancelEditing,
    saveProjectName,
    showDeleteSessionConfirmation,
    confirmDeleteSession,
    requestProjectDelete,
    confirmDeleteProject,
    handleProjectSelect,
    openArchivedSession,
    restoreArchivedProject,
    restoreArchivedSession,
    refreshProjects,
    updateSessionSummary,
    collapseSidebar,
    expandSidebar,
    setShowNewProject,
    setEditingName,
    setEditingSession,
    setEditingSessionName,
    searchMode,
    setSearchMode,
    setSearchFilter,
    setDeleteConfirmation,
    setSessionDeleteConfirmation,
  };
}

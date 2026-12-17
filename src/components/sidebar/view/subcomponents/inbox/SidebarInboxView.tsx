import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowUpDown,
  ChevronLeft,
  Clock,
  Columns2,
  Filter,
  Folder,
  Inbox,
  Loader2,
  MessageSquarePlus,
  PanelLeftClose,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button } from '../../../../../shared/view/ui';
import { CLOUDCLI_WORDMARK_FONT_FAMILY } from '../../../../../constants/branding';
import { HIDE_PROJECTS } from '../../../../../utils/instanceConfig';
import { api } from '../../../../../utils/api';
import { cn } from '../../../../../lib/utils';
import type { SessionActivityMap } from '../../../../../hooks/useSessionProtection';
import { useModEnabled } from '../../../../../hooks/useModEnabled';
import type { LLMProvider, Project, ProjectSession } from '../../../../../types/app';
import { attentionStore, useAttention } from '../../../../attention/useAttention';
import ProjectIcon from '../../../../app-icon/ProjectIcon';
import AttentionHubButton from '../../../../attention/view/AttentionHubButton';
import Neo3Logo from '../../../../branding/Neo3Logo';
import SessionProviderLogo from '../../../../llm-logo-provider/SessionProviderLogo';
import { useSidebarGroups } from '../../../groups/useSidebarGroups';
import { useSidebarAutoHideControl } from '../../../hooks/useSidebarAutoHide';
import { useSidebarFontScale } from '../../../hooks/useSidebarFontScale';
import type {
  ArchivedSessionListItem,
  ProjectSortOrder,
  SessionSortOrder,
  SessionWithProvider,
  SidebarSearchMode,
} from '../../../types/types';
import {
  computeGlobalAttentionCount,
  computeProjectInboxStats,
  filterInboxSessions,
  formatInboxTimestamp,
  sortInboxProjects,
  type InboxFolder,
  type InboxProviderFilter,
} from '../../../utils/inboxModel';
import {
  SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH,
  SIDEBAR_INBOX_RAIL_MIN_WIDTH,
  clampInboxRailWidth,
  inboxRailMaxWidthFor,
  inboxRailWidthForKey,
  readInboxRailWidth,
  writeInboxRailWidth,
} from '../../../utils/sidebarWidth';

import ProjectSortToggle from '../ProjectSortToggle';
import RecentChatsList from '../RecentChatsList';
import SessionSortToggle from '../SessionSortToggle';
import SidebarInboxSessionRow from './SidebarInboxSessionRow';

const ALL_WAITING_PROJECT_ID = '__all_waiting__';
const ARCHIVE_UNDO_MS = 6_000;

const PROVIDER_FILTER_ORDER: InboxProviderFilter[] = ['all', 'claude', 'grok', 'opencode', 'codex'];
const INBOX_FOLDERS: InboxFolder[] = ['recent', 'waiting', 'all', 'archived'];

const FOLDER_META: Record<InboxFolder, { label: string; uppercase: string }> = {
  recent: { label: 'Недавние', uppercase: 'НЕДАВНИЕ' },
  waiting: { label: 'Ждут тебя', uppercase: 'ЖДУТ ТЕБЯ' },
  all: { label: 'Все сессии', uppercase: 'ВСЕ СЕССИИ' },
  archived: { label: 'Архив', uppercase: 'АРХИВ' },
};

export type SidebarInboxViewProps = {
  isPWA: boolean;
  isMobile: boolean;
  isLoading: boolean;
  projects: Project[];
  filteredProjects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  activeSessions: SessionActivityMap;
  currentTime: Date;
  runningSessionsCount: number;
  getProjectSessions: (project: Project) => SessionWithProvider[];
  loadingMoreProjects: Set<string>;
  sessionPreviewKeepIds: ReadonlySet<string> | null;
  recentListProps: ComponentProps<typeof RecentChatsList>;
  archivedSessions: ArchivedSessionListItem[];
  isArchivedSessionsLoading: boolean;
  searchFilter: string;
  onSearchFilterChange: (value: string) => void;
  onClearSearchFilter: () => void;
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  projectSortOrder?: ProjectSortOrder;
  onProjectSortOrderChange?: (order: ProjectSortOrder) => void;
  sessionSortOrder?: SessionSortOrder;
  onSessionSortOrderChange?: (order: SessionSortOrder) => void;
  editingSession: string | null;
  editingSessionName: string;
  onEditingSessionNameChange: (value: string) => void;
  onStartEditingSession: (sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectId: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (session: SessionWithProvider, sessionName: string) => void;
  onArchivedSessionClick: (session: ArchivedSessionListItem) => void;
  onRestoreArchivedSession: (sessionId: string) => void;
  onDeleteArchivedSession: (session: ArchivedSessionListItem) => void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
  onNewSession: (project: Project) => void;
  onLoadMoreSessions: (projectId: string) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onCreateProject: () => void;
  onCollapseSidebar: () => void;
  onShowSettings: () => void;
  onGoHome?: () => void;
  onOpenAttention?: () => void;
  onToggleSidebarLayout: () => void;
  isProjectStarred?: (projectId: string) => boolean;
  onToggleStarProject?: (projectId: string) => void;
  onQuickArchivedSession?: (sessionId: string) => void;
  t: TFunction;
};

export default function SidebarInboxView({
  isPWA,
  isMobile,
  isLoading,
  projects,
  filteredProjects,
  selectedProject,
  selectedSession,
  activeSessions,
  currentTime,
  runningSessionsCount,
  getProjectSessions,
  loadingMoreProjects,
  sessionPreviewKeepIds,
  recentListProps,
  archivedSessions,
  isArchivedSessionsLoading,
  searchFilter,
  onSearchFilterChange,
  onClearSearchFilter,
  searchMode,
  onSearchModeChange,
  projectSortOrder,
  onProjectSortOrderChange,
  sessionSortOrder = 'created',
  onSessionSortOrderChange,
  editingSession,
  editingSessionName,
  onEditingSessionNameChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onDeleteSession,
  onArchivedSessionClick,
  onRestoreArchivedSession,
  onDeleteArchivedSession,
  onProjectSelect,
  onSessionSelect,
  onNewSession,
  onLoadMoreSessions,
  onRefresh,
  isRefreshing,
  onCreateProject,
  onCollapseSidebar,
  onShowSettings,
  onGoHome,
  onOpenAttention,
  onToggleSidebarLayout,
  isProjectStarred,
  onToggleStarProject,
  onQuickArchivedSession,
  t,
}: SidebarInboxViewProps) {
  const autoHide = useSidebarAutoHideControl();
  const attentionOn = useModEnabled('modAttention');
  const { items: attentionItems, byId: attentionBySessionId } = useAttention();
  const { tree: groupsTree } = useSidebarGroups();
  const { fontScale } = useSidebarFontScale();

  const [browsingProjectId, setBrowsingProjectId] = useState<string>(
    () => selectedProject?.projectId ?? filteredProjects[0]?.projectId ?? projects[0]?.projectId ?? '',
  );
  const [activeFolder, setActiveFolder] = useState<InboxFolder>('recent');
  const [providerFilter, setProviderFilter] = useState<InboxProviderFilter>('all');
  const [sessionQuery, setSessionQuery] = useState('');
  const [showSessionSearch, setShowSessionSearch] = useState(false);
  const [mobileStep, setMobileStep] = useState<'projects' | 'sessions'>(() =>
    selectedProject ? 'sessions' : 'projects',
  );
  const sessionSearchInputRef = useRef<HTMLInputElement>(null);

  // Inner Projects-rail width drag state (desktop only).
  const [railWidth, setRailWidth] = useState<number>(readInboxRailWidth);
  const [draggingRail, setDraggingRail] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const railDragRef = useRef<{ startX: number; startWidth: number; width: number } | null>(null);

  // Optimistic 1-click archive with 6 s Undo bar.
  const [closedIds, setClosedIds] = useState<Set<string>>(() => new Set());
  const [undoBanner, setUndoBanner] = useState<{ sessionId: string; title: string } | null>(null);
  const [restoringUndo, setRestoringUndo] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    delete document.documentElement.dataset.sidebarResizing;
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
  }, []);

  useEffect(() => {
    if (selectedProject?.projectId && browsingProjectId !== ALL_WAITING_PROJECT_ID) {
      setBrowsingProjectId(selectedProject.projectId);
    }
  }, [selectedProject?.projectId]);

  useEffect(() => {
    if (browsingProjectId === ALL_WAITING_PROJECT_ID) {
      return;
    }
    const stillExists = projects.some((project) => project.projectId === browsingProjectId);
    if (!stillExists) {
      const fallback = selectedProject?.projectId ?? filteredProjects[0]?.projectId ?? projects[0]?.projectId ?? '';
      if (fallback) {
        setBrowsingProjectId(fallback);
      }
    }
  }, [browsingProjectId, filteredProjects, projects, selectedProject?.projectId]);

  const containerWidth = () => bodyRef.current?.getBoundingClientRect().width;

  const commitRailWidth = useCallback((next: number) => {
    const clamped = clampInboxRailWidth(next, containerWidth());
    setRailWidth(clamped);
    writeInboxRailWidth(clamped);
  }, []);

  const finishRailDrag = useCallback((pointerId?: number, target?: Element) => {
    const state = railDragRef.current;
    railDragRef.current = null;
    setDraggingRail(false);
    delete document.documentElement.dataset.sidebarResizing;
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
    if (target && pointerId !== undefined && target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
    if (state) {
      commitRailWidth(state.width);
    }
  }, [commitRailWidth]);

  const onRailPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const startWidth = railRef.current?.getBoundingClientRect().width ?? railWidth;
    railDragRef.current = { startX: event.clientX, startWidth, width: startWidth };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Fallback to regular pointer events if capture was rejected.
    }
    event.preventDefault();
    setDraggingRail(true);
    document.documentElement.dataset.sidebarResizing = '1';
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const onRailPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = railDragRef.current;
    if (!state) return;
    const next = clampInboxRailWidth(state.startWidth + event.clientX - state.startX, containerWidth());
    if (next === state.width) return;
    state.width = next;
    if (railRef.current) {
      railRef.current.style.width = `${next}px`;
    }
  };

  const onRailPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!railDragRef.current) return;
    finishRailDrag(event.pointerId, event.currentTarget);
  };

  const onRailKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = inboxRailWidthForKey(event.key, railWidth, event.shiftKey, containerWidth());
    if (next === null) return;
    event.preventDefault();
    commitRailWidth(next);
  };

  const isRecentTab = searchMode === 'recent';
  const isAllWaitingMode = browsingProjectId === ALL_WAITING_PROJECT_ID;
  const activeProject = useMemo(
    () => projects.find((project) => project.projectId === browsingProjectId)
      ?? selectedProject
      ?? filteredProjects[0]
      ?? projects[0]
      ?? null,
    [browsingProjectId, filteredProjects, projects, selectedProject],
  );

  const orderedProjects = useMemo(
    () => (isProjectStarred
      ? sortInboxProjects(filteredProjects, (id) => Boolean(isProjectStarred(id)))
      : filteredProjects),
    [filteredProjects, isProjectStarred],
  );

  const globalAttentionCount = useMemo(
    () => computeGlobalAttentionCount(attentionItems, attentionOn),
    [attentionItems, attentionOn],
  );

  const projectStatsMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeProjectInboxStats>>();
    for (const project of orderedProjects) {
      const sessions = getProjectSessions(project);
      map.set(
        project.projectId,
        computeProjectInboxStats(project, sessions, attentionBySessionId, activeSessions, attentionOn),
      );
    }
    return map;
  }, [activeSessions, attentionBySessionId, attentionOn, getProjectSessions, orderedProjects]);

  const keepIds = useMemo(
    () => sessionPreviewKeepIds ?? new Set<string>(),
    [sessionPreviewKeepIds],
  );

  const visibleSessionEntries = useMemo(() => {
    if (isAllWaitingMode) {
      const combined: Array<{ project: Project; session: SessionWithProvider }> = [];
      for (const project of projects) {
        const filtered = filterInboxSessions(getProjectSessions(project), {
          folder: 'waiting',
          providerFilter,
          sessionQuery,
          sessionSortOrder,
          pinnedIds: groupsTree.pins,
          attentionBySessionId,
          activeSessions,
          attentionOn,
          keepIds,
          closedIds,
        });
        for (const session of filtered) {
          combined.push({ project, session });
        }
      }
      return combined;
    }

    if (!activeProject || activeFolder === 'archived') {
      return [];
    }

    return filterInboxSessions(getProjectSessions(activeProject), {
      folder: activeFolder,
      providerFilter,
      sessionQuery,
      sessionSortOrder,
      pinnedIds: groupsTree.pins,
      attentionBySessionId,
      activeSessions,
      attentionOn,
      keepIds,
      closedIds,
    }).map((session) => ({ project: activeProject, session }));
  }, [
    activeFolder,
    activeProject,
    activeSessions,
    attentionBySessionId,
    attentionOn,
    closedIds,
    getProjectSessions,
    groupsTree.pins,
    isAllWaitingMode,
    keepIds,
    projects,
    providerFilter,
    sessionQuery,
    sessionSortOrder,
  ]);

  const projectArchivedSessions = useMemo(() => {
    if (!activeProject) {
      return archivedSessions;
    }
    const q = sessionQuery.trim().toLowerCase();
    return archivedSessions.filter((item) => {
      if (item.projectId !== activeProject.projectId) {
        return false;
      }
      if (providerFilter !== 'all' && item.provider !== providerFilter) {
        return false;
      }
      if (q && !item.sessionTitle.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [activeProject, archivedSessions, providerFilter, sessionQuery]);

  const activeStats = activeProject ? projectStatsMap.get(activeProject.projectId) : undefined;
  const activeUnreadCount = activeStats
    ? activeStats.waitingCount + activeStats.failedCount + activeStats.unreadDoneCount
    : 0;

  const selectFolder = (folder: InboxFolder) => {
    setActiveFolder(folder);
    const desiredMode: SidebarSearchMode = folder === 'archived' ? 'archived' : 'projects';
    if (searchMode !== desiredMode) {
      onSearchModeChange(desiredMode);
    }
  };

  const handleSelectProject = (project: Project) => {
    setBrowsingProjectId(project.projectId);
    if (browsingProjectId !== project.projectId) {
      setActiveFolder('recent');
    }
    if (searchMode === 'recent' || searchMode === 'archived') {
      onSearchModeChange('projects');
    }
    if (isMobile) {
      setMobileStep('sessions');
    }
  };

  const handleSelectAllWaiting = () => {
    setBrowsingProjectId(ALL_WAITING_PROJECT_ID);
    selectFolder('waiting');
    if (isMobile) {
      setMobileStep('sessions');
    }
  };

  const handleSelectSession = (session: SessionWithProvider, project: Project) => {
    if (isMobile) {
      onProjectSelect(project);
    }
    onSessionSelect(session, project.projectId);
  };

  const handleQuickArchive = (session: SessionWithProvider, title: string) => {
    const id = String(session.id);
    setArchiveError(null);
    setClosedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setUndoBanner({ sessionId: id, title });
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => {
      setUndoBanner((current) => (current?.sessionId === id ? null : current));
    }, ARCHIVE_UNDO_MS);

    void (async () => {
      try {
        const response = await api.deleteSession(id, false);
        if (!response.ok) {
          throw new Error(`Archive failed: ${response.status}`);
        }
        onQuickArchivedSession?.(id);
        void attentionStore.refresh();
      } catch (error) {
        console.error('[SidebarInbox] Failed to archive session:', error);
        setClosedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setUndoBanner((current) => (current?.sessionId === id ? null : current));
        setArchiveError('Не удалось архивировать чат');
      }
    })();
  };

  const handleUndoArchive = () => {
    if (!undoBanner || restoringUndo) return;
    const target = undoBanner;
    setRestoringUndo(true);
    setArchiveError(null);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);

    void (async () => {
      try {
        const response = await api.restoreSession(target.sessionId);
        if (!response.ok) {
          throw new Error(`Restore failed: ${response.status}`);
        }
        setClosedIds((prev) => {
          const next = new Set(prev);
          next.delete(target.sessionId);
          return next;
        });
        setUndoBanner(null);
        onRefresh();
        void attentionStore.refresh();
      } catch (error) {
        console.error('[SidebarInbox] Failed to restore session:', error);
        setArchiveError('Не удалось вернуть чат из архива');
      } finally {
        setRestoringUndo(false);
      }
    })();
  };

  const handleStarProjectClick = (
    event: ReactMouseEvent | ReactKeyboardEvent,
    projectId: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    onToggleStarProject?.(projectId);
  };

  const cycleProviderFilter = () => {
    const idx = PROVIDER_FILTER_ORDER.indexOf(providerFilter);
    const next = PROVIDER_FILTER_ORDER[(idx + 1) % PROVIDER_FILTER_ORDER.length];
    setProviderFilter(next);
  };

  const openSessionSearch = () => {
    setShowSessionSearch(true);
    setTimeout(() => sessionSearchInputRef.current?.focus(), 0);
  };

  const filteredRecentRows = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    if (!q) return recentListProps.rows;
    return recentListProps.rows.filter(
      (row) => row.projectName.toLowerCase().includes(q) || row.title.toLowerCase().includes(q),
    );
  }, [recentListProps.rows, sessionQuery]);

  const effectiveRecentListProps = useMemo(
    () => (sessionQuery.trim()
      ? { ...recentListProps, rows: filteredRecentRows, query: sessionQuery }
      : recentListProps),
    [filteredRecentRows, recentListProps, sessionQuery],
  );

  const columnTitle = isRecentTab
    ? 'ВСЕ СЕССИИ'
    : isAllWaitingMode
      ? 'ЖДУТ ОТВЕТА'
      : FOLDER_META[activeFolder].uppercase;

  const sessionCountLabel = isRecentTab
    ? `${filteredRecentRows.length} чатов`
    : activeFolder === 'archived'
      ? `${projectArchivedSessions.length} в архиве`
      : `${visibleSessionEntries.length} ${visibleSessionEntries.length === 1 ? 'чат' : 'чатов'}${
          activeUnreadCount > 0 && !isAllWaitingMode ? ` · ${activeUnreadCount} ждут` : ''
        }`;

  const statusBarCountLabel = isRecentTab
    ? `${filteredRecentRows.length} чатов`
    : activeFolder === 'archived'
      ? `${projectArchivedSessions.length} в архиве`
      : `${visibleSessionEntries.length} чатов`;

  const hasMoreForActiveProject = Boolean(
    !isAllWaitingMode
    && !isRecentTab
    && (activeFolder === 'all' || activeFolder === 'recent')
    && activeProject?.sessionMeta?.hasMore,
  );
  const isLoadingMore = Boolean(activeProject && loadingMoreProjects.has(activeProject.projectId));

  const renderProjectsRail = (mobileView: boolean) => (
    <div
      ref={mobileView ? undefined : railRef}
      data-inbox-projects-rail=""
      style={mobileView ? undefined : { width: `${railWidth}px` }}
      className={cn(
        'flex min-h-0 flex-col',
        mobileView ? 'flex-1' : 'flex-shrink-0',
      )}
    >
      <div className="flex items-center justify-between gap-1 px-2.5 pb-1.5 pt-2.5">
        <span className="text-[0.75em] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Проекты
        </span>
        <div className="flex items-center gap-0.5">
          {projectSortOrder && onProjectSortOrderChange && (
            <ProjectSortToggle order={projectSortOrder} onChange={onProjectSortOrderChange} t={t} />
          )}
          {!HIDE_PROJECTS && (
            <button
              type="button"
              onClick={onCreateProject}
              title={t('tooltips.createProject')}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Compact project filter */}
      <div className="px-2 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
          <input
            type="search"
            name="neo3-inbox-project-filter"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Поиск проектов..."
            value={searchFilter}
            onChange={(event) => onSearchFilterChange(event.target.value)}
            className="h-8 w-full rounded-md border border-border/70 bg-input pl-8 pr-6 text-[0.88em] text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {searchFilter && (
            <button
              type="button"
              onClick={onClearSearchFilter}
              aria-label={t('tooltips.clearSearch')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-2">
        {globalAttentionCount > 0 && (
          <button
            type="button"
            onClick={handleSelectAllWaiting}
            className={cn(
              'mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.92em] transition-colors',
              isAllWaitingMode
                ? 'border border-primary/40 bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
            style={isAllWaitingMode ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' } : undefined}
          >
            <span className="h-2 w-2 flex-shrink-0 rounded-full bg-primary" />
            <span className="min-w-0 flex-1 truncate">Ждут везде</span>
            <span className="rounded-full bg-primary px-1.5 py-0.5 text-[0.78em] font-semibold leading-none tabular-nums text-primary-foreground">
              {globalAttentionCount}
            </span>
          </button>
        )}

        {isLoading && orderedProjects.length === 0 ? (
          <div className="space-y-1.5 px-1 py-2">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-8 animate-pulse rounded bg-muted/60" />
            ))}
          </div>
        ) : orderedProjects.length === 0 ? (
          <div className="px-2 py-6 text-center text-[0.9em] text-muted-foreground">
            {searchFilter ? 'Проекты не найдены' : 'Нет проектов'}
          </div>
        ) : (
          orderedProjects.map((project) => {
            const isCurrent = !isAllWaitingMode && activeProject?.projectId === project.projectId;
            const stats = projectStatsMap.get(project.projectId);
            const badge = stats?.badgeCount ?? 0;
            const starred = Boolean(isProjectStarred?.(project.projectId));

            return (
              <div key={project.projectId} className="space-y-0.5">
                <div
                  className={cn(
                    'group/proj flex w-full items-center gap-1 rounded-md pl-1.5 pr-1.5 transition-colors',
                    isCurrent
                      ? 'bg-accent/55 font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                  )}
                >
                  <button
                    type="button"
                    data-inbox-project={project.projectId}
                    onClick={() => handleSelectProject(project)}
                    className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-[0.94em]"
                  >
                    <span className="relative flex-shrink-0">
                      <ProjectIcon project={project} size="sm" className={mobileView ? 'h-6 w-6' : 'h-5 w-5'} />
                      {stats && stats.runningCount > 0 && (
                        <span
                          aria-hidden
                          className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-primary ring-1 ring-background"
                        />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{project.displayName}</span>
                  </button>

                  {onToggleStarProject && (
                    <button
                      type="button"
                      data-inbox-project-star={project.projectId}
                      aria-pressed={starred}
                      aria-label={starred ? 'Убрать проект из избранного' : 'В избранное'}
                      title={starred ? 'Убрать из избранного' : 'В избранное'}
                      onClick={(event) => handleStarProjectClick(event, project.projectId)}
                      className={cn(
                        'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded transition-opacity hover:text-warning',
                        starred
                          ? 'text-warning opacity-100'
                          : 'text-muted-foreground/60 opacity-0 group-hover/proj:opacity-100 focus:opacity-100',
                      )}
                    >
                      <Star className={cn('h-3 w-3', starred && 'fill-current')} aria-hidden />
                    </button>
                  )}

                  {badge > 0 ? (
                    <span
                      data-inbox-project-badge={project.projectId}
                      className="flex-shrink-0 rounded-full bg-primary px-1.5 py-0.5 text-[0.78em] font-semibold leading-none tabular-nums text-primary-foreground"
                    >
                      {badge}
                    </span>
                  ) : stats && stats.totalSessions > 0 ? (
                    <span className="flex-shrink-0 text-[0.78em] tabular-nums text-muted-foreground/60">
                      {stats.totalSessions}
                    </span>
                  ) : null}
                </div>

                {/* Compact sub-menu under active desktop project: Недавние + 3 small buttons (Ждут / Все / Архив). */}
                {isCurrent && !mobileView && (
                  <div className="space-y-1 pb-1.5 pl-3 pr-1 pt-0.5">
                    <button
                      type="button"
                      data-inbox-folder="recent"
                      onClick={() => selectFolder('recent')}
                      className={cn(
                        'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[0.82em] transition-colors',
                        !isRecentTab && activeFolder === 'recent'
                          ? 'border border-primary/40 font-medium text-foreground'
                          : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                      )}
                      style={
                        !isRecentTab && activeFolder === 'recent'
                          ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                          : undefined
                      }
                    >
                      <Clock className="h-3 w-3 flex-shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate">Недавние</span>
                    </button>

                    <div className={cn('grid gap-1', attentionOn ? 'grid-cols-3' : 'grid-cols-2')}>
                      {attentionOn && (
                        <button
                          type="button"
                          data-inbox-folder="waiting"
                          title="Ждут тебя"
                          onClick={() => selectFolder('waiting')}
                          className={cn(
                            'flex min-w-0 items-center justify-center gap-1 rounded border px-1.5 py-1 text-[0.76em] leading-none transition-colors',
                            !isRecentTab && activeFolder === 'waiting'
                              ? 'border-primary/40 font-medium text-foreground'
                              : 'border-border/60 bg-muted/25 text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                          )}
                          style={
                            !isRecentTab && activeFolder === 'waiting'
                              ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                              : undefined
                          }
                        >
                          <span className="truncate">Ждут</span>
                          {activeUnreadCount > 0 && (
                            <span className="rounded-full bg-primary px-1 py-0.5 text-[0.85em] font-semibold leading-none tabular-nums text-primary-foreground">
                              {activeUnreadCount}
                            </span>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        data-inbox-folder="all"
                        title={stats && stats.totalSessions > 0 ? `Все сессии (${stats.totalSessions})` : 'Все сессии'}
                        onClick={() => selectFolder('all')}
                        className={cn(
                          'flex min-w-0 items-center justify-center gap-1 rounded border px-1.5 py-1 text-[0.76em] leading-none transition-colors',
                          !isRecentTab && activeFolder === 'all'
                            ? 'border-primary/40 font-medium text-foreground'
                            : 'border-border/60 bg-muted/25 text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                        )}
                        style={
                          !isRecentTab && activeFolder === 'all'
                            ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                            : undefined
                        }
                      >
                        <span className="truncate">Все</span>
                      </button>
                      <button
                        type="button"
                        data-inbox-folder="archived"
                        title="Архив"
                        onClick={() => selectFolder('archived')}
                        className={cn(
                          'flex min-w-0 items-center justify-center gap-1 rounded border px-1.5 py-1 text-[0.76em] leading-none transition-colors',
                          !isRecentTab && activeFolder === 'archived'
                            ? 'border-primary/40 font-medium text-foreground'
                            : 'border-border/60 bg-muted/25 text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                        )}
                        style={
                          !isRecentTab && activeFolder === 'archived'
                            ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                            : undefined
                        }
                      >
                        <span className="truncate">Архив</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const renderSessionsPane = (mobileView: boolean) => (
    <div data-inbox-sessions-pane="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Mobile back bar */}
      {mobileView && (
        <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-2">
          <button
            type="button"
            onClick={() => setMobileStep('projects')}
            className="flex min-w-0 items-center gap-1 text-[0.92em] font-medium text-primary"
          >
            <ChevronLeft className="h-4 w-4 flex-shrink-0" />
            <span className="truncate">
              Проекты · {isAllWaitingMode ? 'Ждут везде' : activeProject?.displayName ?? ''}
            </span>
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => onNewSession(activeProject)}
              className="flex flex-shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[0.88em] font-semibold text-primary-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              Новый чат
            </button>
          )}
        </div>
      )}

      {/* Sessions pane header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-[0.8em] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {columnTitle}
          </span>
          <span className="truncate text-[0.82em] tabular-nums text-muted-foreground">
            {sessionCountLabel}
          </span>
        </div>

        <div className="flex flex-shrink-0 items-center gap-1">
          {!isRecentTab && (
            <button
              type="button"
              onClick={cycleProviderFilter}
              title={providerFilter === 'all' ? 'Фильтр по движку: все' : `Движок: ${providerFilter}`}
              className={cn(
                'flex h-6 items-center gap-1 rounded px-1.5 text-[0.82em] transition-colors hover:bg-accent',
                providerFilter === 'all' ? 'text-muted-foreground' : 'bg-accent text-primary',
              )}
            >
              <Filter className="h-3 w-3" />
              {providerFilter !== 'all' && <span className="capitalize">{providerFilter}</span>}
            </button>
          )}
          {!isRecentTab && sessionSortOrder && onSessionSortOrderChange && (
            <SessionSortToggle order={sessionSortOrder} onChange={onSessionSortOrderChange} t={t} />
          )}
          {activeProject && !mobileView && (
            <button
              type="button"
              onClick={() => onNewSession(activeProject)}
              title={t('tooltips.newSession', 'Новый чат')}
              className="flex h-6 w-6 items-center justify-center rounded text-primary transition-colors hover:bg-accent"
            >
              <MessageSquarePlus className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Sub-filter pills on mobile */}
      {mobileView && !isRecentTab && !isAllWaitingMode && (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border/60 px-2.5 py-1.5">
          {INBOX_FOLDERS.filter((folder) => folder !== 'waiting' || attentionOn).map((folder) => (
            <button
              key={folder}
              type="button"
              onClick={() => selectFolder(folder)}
              className={cn(
                'flex-shrink-0 rounded-full px-2.5 py-1 text-[0.82em] transition-colors',
                activeFolder === folder
                  ? 'bg-primary font-semibold text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground',
              )}
            >
              {FOLDER_META[folder].label}
            </button>
          ))}
        </div>
      )}

      {/* Optional session search input */}
      {(showSessionSearch || sessionQuery.length > 0) && (
        <div className="border-b border-border/60 px-2.5 py-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
            <input
              ref={sessionSearchInputRef}
              type="search"
              name="neo3-inbox-session-filter"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Поиск по сессиям..."
              value={sessionQuery}
              onChange={(event) => setSessionQuery(event.target.value)}
              className="h-8 w-full rounded-md border border-border/70 bg-input pl-8 pr-6 text-[0.88em] text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            <button
              type="button"
              onClick={() => {
                setSessionQuery('');
                setShowSessionSearch(false);
              }}
              aria-label="Закрыть поиск"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* 1-click archive Undo bar & error alert */}
      {(undoBanner || archiveError) && !isRecentTab && (
        <div className="border-b border-border/60 px-3 py-1.5">
          {archiveError && (
            <p role="alert" className="text-[0.85em] text-destructive">
              {archiveError}
            </p>
          )}
          {undoBanner && (
            <div className="flex items-center justify-between gap-2 text-[0.85em] text-muted-foreground">
              <span className="min-w-0 truncate">
                Чат в архиве{undoBanner.title ? `: «${undoBanner.title}»` : ''}
              </span>
              <button
                type="button"
                disabled={restoringUndo}
                onClick={handleUndoArchive}
                className="flex-shrink-0 font-semibold text-primary hover:underline disabled:opacity-50"
              >
                {restoringUndo ? 'Возвращаю…' : 'Вернуть'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Sessions list body */}
      <div
        data-sidebar-scroll=""
        className={cn(
          'flex-1 overflow-y-auto overscroll-contain',
          mobileView && 'pb-[calc(max(var(--safe-bottom),var(--bottom-bar-space))+0.5rem)]',
        )}
      >
        {isRecentTab ? (
          <div className="py-1">
            <RecentChatsList {...effectiveRecentListProps} />
          </div>
        ) : activeFolder === 'archived' ? (
          isArchivedSessionsLoading ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-[0.9em] text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span>Загружаю архив…</span>
            </div>
          ) : projectArchivedSessions.length === 0 ? (
            <div className="px-4 py-10 text-center text-[0.9em] text-muted-foreground">
              В архиве этого проекта пока пусто
            </div>
          ) : (
            <div>
              {projectArchivedSessions.map((archived) => (
                <div
                  key={archived.sessionId}
                  className="flex items-center gap-2 border-b border-border/60 px-3 py-2.5 transition-colors hover:bg-accent/50"
                >
                  <button
                    type="button"
                    onClick={() => onArchivedSessionClick(archived)}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    <span title={archived.provider} className="mt-0.5 flex-shrink-0">
                      <SessionProviderLogo provider={archived.provider} className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[0.95em] font-medium text-foreground">
                          {archived.sessionTitle}
                        </span>
                        {archived.lastActivity && (
                          <span className="ml-auto flex-shrink-0 font-mono text-[0.82em] tabular-nums text-muted-foreground">
                            {formatInboxTimestamp(archived.lastActivity, currentTime)}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRestoreArchivedSession(archived.sessionId)}
                    title={t('archived.restore', 'Восстановить')}
                    className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded bg-success/10 text-success hover:bg-success/20"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteArchivedSession(archived)}
                    title={t('archived.deletePermanently', 'Удалить навсегда')}
                    className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded bg-destructive/10 text-destructive hover:bg-destructive/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )
        ) : visibleSessionEntries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
            <Folder className="h-6 w-6 text-muted-foreground/50" />
            <p className="text-[0.9em] text-muted-foreground">
              {sessionQuery || providerFilter !== 'all'
                ? 'По фильтру ничего не нашлось'
                : activeFolder === 'waiting'
                  ? 'Нет чатов, ждущих ответа'
                  : 'Сессий пока нет'}
            </p>
            {activeProject && (activeFolder === 'recent' || activeFolder === 'all') && !sessionQuery && providerFilter === 'all' && (
              <button
                type="button"
                onClick={() => onNewSession(activeProject)}
                className="mt-1 rounded-md bg-primary px-3 py-1.5 text-[0.88em] font-semibold text-primary-foreground"
              >
                Начать первый чат
              </button>
            )}
          </div>
        ) : (
          <div>
            {visibleSessionEntries.map(({ project, session }) => (
              <SidebarInboxSessionRow
                key={`${project.projectId}:${session.id}`}
                project={project}
                session={session}
                selectedSession={selectedSession}
                isProcessing={activeSessions.has(String(session.id))}
                isPinned={groupsTree.pins.includes(String(session.id))}
                attention={attentionBySessionId.get(String(session.id))}
                attentionOn={attentionOn}
                currentTime={currentTime}
                showProjectName={isAllWaitingMode}
                editingSession={editingSession}
                editingSessionName={editingSessionName}
                onEditingSessionNameChange={onEditingSessionNameChange}
                onStartEditingSession={onStartEditingSession}
                onCancelEditingSession={onCancelEditingSession}
                onSaveEditingSession={onSaveEditingSession}
                onDeleteSession={onDeleteSession}
                onQuickArchive={handleQuickArchive}
                onSelectSession={handleSelectSession}
                t={t}
              />
            ))}

            {hasMoreForActiveProject && activeProject && (
              <div className="p-2.5 text-center">
                <button
                  type="button"
                  disabled={isLoadingMore}
                  onClick={() => onLoadMoreSessions(activeProject.projectId)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1 text-[0.88em] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Показать ещё
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      data-sidebar-inbox-view=""
      style={{ fontSize: `${(14 * fontScale) / 100}px` }}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Top header & Firstmail-style tab bar */}
      <div
        className="flex-shrink-0 border-b border-border"
        style={{
          background: 'var(--inbox-header-bg, hsl(var(--background)))',
          paddingTop: isPWA && isMobile ? '12px' : undefined,
        }}
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <button
            type="button"
            onClick={onGoHome}
            title={t('tooltips.goHome', 'Home screen')}
            className="flex min-w-0 items-center gap-2 text-left transition-opacity hover:opacity-85"
          >
            <Neo3Logo className="sidebar-logo h-6 w-6 flex-shrink-0" />
            <span
              className="truncate text-[1.05em] font-bold tracking-tight text-primary"
              style={{ fontFamily: CLOUDCLI_WORDMARK_FONT_FAMILY }}
            >
              {t('app.title', 'Neo3')}
            </span>
            {activeProject && (
              <span className="min-w-0 truncate text-[0.88em] text-muted-foreground">
                · {isAllWaitingMode ? 'Ждут везде' : activeProject.displayName}
              </span>
            )}
          </button>

          <div className="flex flex-shrink-0 items-center gap-0.5">
            {onOpenAttention && <AttentionHubButton onClick={onOpenAttention} />}
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-md p-0 text-muted-foreground hover:bg-accent/80 hover:text-foreground"
              onClick={onRefresh}
              disabled={isRefreshing}
              title={t('tooltips.refresh')}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-md p-0 text-muted-foreground hover:bg-accent/80 hover:text-foreground"
              onClick={onToggleSidebarLayout}
              title="Обычное дерево сайдбара"
              data-sidebar-layout-toggle="tree"
            >
              <Columns2 className="h-3.5 w-3.5 text-primary" />
            </Button>
            {!isMobile && autoHide.available && (
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  'h-7 w-7 rounded-md p-0 hover:bg-accent/80 hover:text-foreground',
                  autoHide.enabled ? 'text-muted-foreground' : 'text-primary',
                )}
                onClick={() => autoHide.setEnabled(!autoHide.enabled)}
                title={autoHide.enabled ? 'Закрепить панель' : 'Прятать панель'}
                aria-pressed={!autoHide.enabled}
              >
                <Pin className={cn('h-3.5 w-3.5', !autoHide.enabled && 'fill-current')} />
              </Button>
            )}
            {!isMobile && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 rounded-md p-0 text-muted-foreground hover:bg-accent/80 hover:text-foreground"
                onClick={autoHide.active ? autoHide.hideNow : onCollapseSidebar}
                title={t('tooltips.hideSidebar')}
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>

        {/* Mode tabs row: Сессии | Недавние | Поиск | + */}
        <div className="flex items-center gap-1 px-2.5">
          <button
            type="button"
            onClick={() => {
              if (activeFolder === 'archived') {
                selectFolder('recent');
              } else {
                onSearchModeChange('projects');
              }
            }}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[0.88em] font-medium transition-colors',
              !isRecentTab
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <Inbox className="h-3.5 w-3.5" />
            <span>Сессии</span>
          </button>
          <button
            type="button"
            data-inbox-tab="all-sessions"
            onClick={() => {
              if (activeFolder === 'archived') {
                setActiveFolder('recent');
              }
              onSearchModeChange('recent');
            }}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[0.88em] font-medium transition-colors',
              isRecentTab
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span>Все сессии</span>
          </button>
          <button
            type="button"
            onClick={openSessionSearch}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[0.88em] font-medium transition-colors',
              showSessionSearch
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <Search className="h-3.5 w-3.5" />
            <span>Поиск</span>
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => onNewSession(activeProject)}
              title={t('tooltips.newSession', 'Новый чат')}
              className="ml-1 flex items-center justify-center rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onShowSettings}
            title={t('sidebar.settings', 'Настройки')}
            className="ml-auto flex items-center justify-center rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main two-column body (desktop) or 2-step drill-down (mobile) */}
      <div ref={bodyRef} className="flex min-h-0 flex-1 overflow-hidden">
        {isMobile ? (
          mobileStep === 'projects' && !isRecentTab
            ? renderProjectsRail(true)
            : renderSessionsPane(true)
        ) : (
          <>
            {renderProjectsRail(false)}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Ширина колонки проектов"
              aria-valuemin={SIDEBAR_INBOX_RAIL_MIN_WIDTH}
              aria-valuemax={inboxRailMaxWidthFor(containerWidth())}
              aria-valuenow={railWidth}
              title="Потяните, чтобы изменить ширину колонки проектов. Двойной щелчок — обычная ширина"
              tabIndex={0}
              data-inbox-rail-resize-handle=""
              onPointerDown={onRailPointerDown}
              onPointerMove={onRailPointerMove}
              onPointerUp={onRailPointerEnd}
              onPointerCancel={onRailPointerEnd}
              onLostPointerCapture={() => { if (railDragRef.current) finishRailDrag(); }}
              onDoubleClick={() => commitRailWidth(SIDEBAR_INBOX_RAIL_DEFAULT_WIDTH)}
              onKeyDown={onRailKeyDown}
              className="group relative w-2 flex-shrink-0 cursor-col-resize touch-none select-none outline-none"
            >
              <span
                aria-hidden
                className={cn(
                  'absolute inset-y-0 left-1/2 -translate-x-1/2 transition-colors duration-150',
                  draggingRail
                    ? 'w-0.5 bg-primary'
                    : 'w-px bg-border group-hover:w-0.5 group-hover:bg-primary/70 group-focus-visible:w-0.5 group-focus-visible:bg-primary',
                )}
              />
            </div>
            {renderSessionsPane(false)}
          </>
        )}
      </div>

      {/* Bottom status bar */}
      <div
        data-inbox-status-bar=""
        className="flex h-7 flex-shrink-0 items-center gap-2 border-t border-border px-3 text-[0.82em] tabular-nums text-muted-foreground"
        style={{ background: 'var(--inbox-status-bg, hsl(var(--background)))' }}
      >
        <span
          className={cn(
            'h-2 w-2 flex-shrink-0 rounded-full',
            runningSessionsCount > 0 ? 'animate-pulse bg-primary' : 'bg-success',
          )}
        />
        <span className="font-medium text-foreground">
          {runningSessionsCount > 0 ? `Работает: ${runningSessionsCount}` : 'Готов'}
        </span>
        {activeProject && (
          <>
            <span aria-hidden>·</span>
            <span className="min-w-0 truncate">{activeProject.displayName}</span>
          </>
        )}
        <span aria-hidden>·</span>
        <span>{statusBarCountLabel}</span>
        {globalAttentionCount > 0 && (
          <>
            <span aria-hidden>·</span>
            <span className="text-primary">{globalAttentionCount} ждут</span>
          </>
        )}
      </div>
    </div>
  );
}

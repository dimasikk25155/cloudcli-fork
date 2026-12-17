import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import {
  Activity,
  Archive,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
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
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button } from '../../../../../shared/view/ui';
import { CLOUDCLI_WORDMARK_FONT_FAMILY } from '../../../../../constants/branding';
import { HIDE_PROJECTS } from '../../../../../utils/instanceConfig';
import { cn } from '../../../../../lib/utils';
import type { SessionActivityMap } from '../../../../../hooks/useSessionProtection';
import { useModEnabled } from '../../../../../hooks/useModEnabled';
import type { LLMProvider, Project, ProjectSession } from '../../../../../types/app';
import { useAttention } from '../../../../attention/useAttention';
import AttentionHubButton from '../../../../attention/view/AttentionHubButton';
import Neo3Logo from '../../../../branding/Neo3Logo';
import SessionProviderLogo from '../../../../llm-logo-provider/SessionProviderLogo';
import { useSidebarGroups } from '../../../groups/useSidebarGroups';
import { useSidebarAutoHideControl } from '../../../hooks/useSidebarAutoHide';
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
  type InboxFolder,
  type InboxProviderFilter,
} from '../../../utils/inboxModel';

import ProjectSortToggle from '../ProjectSortToggle';
import RecentChatsList from '../RecentChatsList';
import SessionSortToggle from '../SessionSortToggle';
import SidebarInboxSessionRow from './SidebarInboxSessionRow';

const ALL_WAITING_PROJECT_ID = '__all_waiting__';

const PROVIDER_FILTER_ORDER: InboxProviderFilter[] = ['all', 'claude', 'grok', 'opencode', 'codex'];

const FOLDER_META: Record<InboxFolder, { label: string; uppercase: string }> = {
  all: { label: 'Все сессии', uppercase: 'СЕССИИ' },
  waiting: { label: 'Ждут тебя', uppercase: 'ЖДУТ ТЕБЯ' },
  running: { label: 'Работают', uppercase: 'РАБОТАЮТ' },
  pinned: { label: 'Избранное', uppercase: 'ИЗБРАННОЕ' },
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
  t,
}: SidebarInboxViewProps) {
  const autoHide = useSidebarAutoHideControl();
  const attentionOn = useModEnabled('modAttention');
  const { items: attentionItems, byId: attentionBySessionId } = useAttention();
  const { tree: groupsTree } = useSidebarGroups();

  const [browsingProjectId, setBrowsingProjectId] = useState<string>(
    () => selectedProject?.projectId ?? filteredProjects[0]?.projectId ?? projects[0]?.projectId ?? '',
  );
  const [activeFolder, setActiveFolder] = useState<InboxFolder>('all');
  const [providerFilter, setProviderFilter] = useState<InboxProviderFilter>('all');
  const [sessionQuery, setSessionQuery] = useState('');
  const [showSessionSearch, setShowSessionSearch] = useState(false);
  const [mobileStep, setMobileStep] = useState<'projects' | 'sessions'>(() =>
    selectedProject ? 'sessions' : 'projects',
  );
  const sessionSearchInputRef = useRef<HTMLInputElement>(null);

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

  const globalAttentionCount = useMemo(
    () => computeGlobalAttentionCount(attentionItems, attentionOn),
    [attentionItems, attentionOn],
  );

  const projectStatsMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeProjectInboxStats>>();
    for (const project of filteredProjects) {
      const sessions = getProjectSessions(project);
      map.set(
        project.projectId,
        computeProjectInboxStats(project, sessions, attentionBySessionId, activeSessions, attentionOn),
      );
    }
    return map;
  }, [activeSessions, attentionBySessionId, attentionOn, filteredProjects, getProjectSessions]);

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
    }).map((session) => ({ project: activeProject, session }));
  }, [
    activeFolder,
    activeProject,
    activeSessions,
    attentionBySessionId,
    attentionOn,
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
  const activePinnedCount = useMemo(() => {
    if (!activeProject) return 0;
    const pinSet = new Set(groupsTree.pins);
    return getProjectSessions(activeProject).filter((s) => pinSet.has(String(s.id))).length;
  }, [activeProject, getProjectSessions, groupsTree.pins]);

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
      setActiveFolder('all');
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

  const cycleProviderFilter = () => {
    const idx = PROVIDER_FILTER_ORDER.indexOf(providerFilter);
    const next = PROVIDER_FILTER_ORDER[(idx + 1) % PROVIDER_FILTER_ORDER.length];
    setProviderFilter(next);
  };

  const openSessionSearch = () => {
    setShowSessionSearch(true);
    setTimeout(() => sessionSearchInputRef.current?.focus(), 0);
  };

  const columnTitle = isRecentTab
    ? 'НЕДАВНИЕ'
    : isAllWaitingMode
      ? 'ЖДУТ ОТВЕТА'
      : FOLDER_META[activeFolder].uppercase;

  const hasMoreForActiveProject = Boolean(
    !isAllWaitingMode
    && !isRecentTab
    && activeFolder === 'all'
    && activeProject?.sessionMeta?.hasMore,
  );
  const isLoadingMore = Boolean(activeProject && loadingMoreProjects.has(activeProject.projectId));

  const renderProjectsRail = (mobileView: boolean) => (
    <div
      data-inbox-projects-rail=""
      className={cn(
        'flex min-h-0 flex-col',
        mobileView ? 'flex-1' : 'w-[196px] flex-shrink-0 border-r border-border',
      )}
    >
      <div className="flex items-center justify-between gap-1 px-2.5 pb-1.5 pt-2.5">
        <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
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
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground/60" />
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
            className="h-7 w-full rounded-md border border-border/70 bg-input pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {searchFilter && (
            <button
              type="button"
              onClick={onClearSearchFilter}
              aria-label={t('tooltips.clearSearch')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3 w-3" />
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
              'mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
              isAllWaitingMode
                ? 'border border-primary/40 bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
            style={isAllWaitingMode ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' } : undefined}
          >
            <span className="h-2 w-2 flex-shrink-0 rounded-full bg-primary" />
            <span className="min-w-0 flex-1 truncate">Ждут везде</span>
            <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground">
              {globalAttentionCount}
            </span>
          </button>
        )}

        {isLoading && filteredProjects.length === 0 ? (
          <div className="space-y-1.5 px-1 py-2">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-7 animate-pulse rounded bg-muted/60" />
            ))}
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {searchFilter ? 'Проекты не найдены' : 'Нет проектов'}
          </div>
        ) : (
          filteredProjects.map((project) => {
            const isCurrent = !isAllWaitingMode && activeProject?.projectId === project.projectId;
            const stats = projectStatsMap.get(project.projectId);
            const badge = stats?.badgeCount ?? 0;

            return (
              <div key={project.projectId} className="space-y-0.5">
                <button
                  type="button"
                  data-inbox-project={project.projectId}
                  onClick={() => handleSelectProject(project)}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    isCurrent
                      ? 'font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                  )}
                >
                  {isCurrent && !mobileView ? (
                    <ChevronDown className="h-3 w-3 flex-shrink-0 text-primary" />
                  ) : (
                    <ChevronRight className="h-3 w-3 flex-shrink-0 opacity-60" />
                  )}
                  <span
                    className={cn(
                      'h-1.5 w-1.5 flex-shrink-0 rounded-full',
                      stats?.hasActivity ? 'bg-primary' : 'bg-muted-foreground/30',
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{project.displayName}</span>
                  {badge > 0 ? (
                    <span
                      data-inbox-project-badge={project.projectId}
                      className="flex-shrink-0 rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground"
                    >
                      {badge}
                    </span>
                  ) : stats && stats.totalSessions > 0 ? (
                    <span className="flex-shrink-0 text-[10px] tabular-nums text-muted-foreground/60">
                      {stats.totalSessions}
                    </span>
                  ) : null}
                </button>

                {/* Sub-slices under the active desktop project (Inbox / Waiting / Running / Pinned / Archive / Settings). */}
                {isCurrent && !mobileView && (
                  <div className="space-y-0.5 pb-1 pl-2">
                    <button
                      type="button"
                      onClick={() => selectFolder('all')}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                        !isRecentTab && activeFolder === 'all'
                          ? 'border border-primary/40 font-medium text-foreground'
                          : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                      )}
                      style={
                        !isRecentTab && activeFolder === 'all'
                          ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                          : undefined
                      }
                    >
                      <Inbox className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate">Все сессии</span>
                      {stats && stats.totalSessions > 0 && (
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {stats.totalSessions}
                        </span>
                      )}
                    </button>

                    {attentionOn && (
                      <button
                        type="button"
                        onClick={() => selectFolder('waiting')}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                          !isRecentTab && activeFolder === 'waiting'
                            ? 'border border-primary/40 font-medium text-foreground'
                            : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                        )}
                        style={
                          !isRecentTab && activeFolder === 'waiting'
                            ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                            : undefined
                        }
                      >
                        <Activity className="h-3.5 w-3.5 flex-shrink-0" />
                        <span className="min-w-0 flex-1 truncate">Ждут тебя</span>
                        {activeUnreadCount > 0 && (
                          <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground">
                            {activeUnreadCount}
                          </span>
                        )}
                      </button>
                    )}

                    {stats && stats.runningCount > 0 && (
                      <button
                        type="button"
                        onClick={() => selectFolder('running')}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                          !isRecentTab && activeFolder === 'running'
                            ? 'border border-primary/40 font-medium text-foreground'
                            : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                        )}
                        style={
                          !isRecentTab && activeFolder === 'running'
                            ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                            : undefined
                        }
                      >
                        <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-primary" />
                        <span className="min-w-0 flex-1 truncate">Работают</span>
                        <span className="text-[11px] tabular-nums text-primary">{stats.runningCount}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => selectFolder('pinned')}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                        !isRecentTab && activeFolder === 'pinned'
                          ? 'border border-primary/40 font-medium text-foreground'
                          : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                      )}
                      style={
                        !isRecentTab && activeFolder === 'pinned'
                          ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                          : undefined
                      }
                    >
                      <Star className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="min-w-0 flex-1 truncate">Избранное</span>
                      {activePinnedCount > 0 && (
                        <span className="text-[11px] tabular-nums text-muted-foreground">{activePinnedCount}</span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => selectFolder('archived')}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                        !isRecentTab && activeFolder === 'archived'
                          ? 'border border-primary/40 font-medium text-foreground'
                          : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                      )}
                      style={
                        !isRecentTab && activeFolder === 'archived'
                          ? { backgroundColor: 'var(--inbox-active-pill, hsl(var(--accent)))' }
                          : undefined
                      }
                    >
                      <Archive className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="min-w-0 flex-1 truncate">Архив</span>
                    </button>

                    <button
                      type="button"
                      onClick={onShowSettings}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="min-w-0 flex-1 truncate">Настройки</span>
                    </button>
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
            className="flex min-w-0 items-center gap-1 text-xs font-medium text-primary"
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
              className="flex flex-shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground"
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
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {columnTitle}
          </span>
          <span className="truncate text-[11px] tabular-nums text-muted-foreground">
            {isRecentTab
              ? `${recentListProps.rows.length} чатов`
              : activeFolder === 'archived'
                ? `${projectArchivedSessions.length} в архиве`
                : `${visibleSessionEntries.length} ${visibleSessionEntries.length === 1 ? 'чат' : 'чатов'}${
                    activeUnreadCount > 0 && !isAllWaitingMode ? ` · ${activeUnreadCount} ждут` : ''
                  }`}
          </span>
        </div>

        <div className="flex flex-shrink-0 items-center gap-1">
          {!isRecentTab && (
            <button
              type="button"
              onClick={cycleProviderFilter}
              title={providerFilter === 'all' ? 'Фильтр по движку: все' : `Движок: ${providerFilter}`}
              className={cn(
                'flex h-6 items-center gap-1 rounded px-1.5 text-[11px] transition-colors hover:bg-accent',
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
              <MessageSquarePlus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Sub-filter pills on mobile or when browsing inside a project */}
      {mobileView && !isRecentTab && !isAllWaitingMode && (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border/60 px-2.5 py-1.5">
          {(['all', 'waiting', 'pinned', 'archived'] as InboxFolder[]).map((folder) => (
            <button
              key={folder}
              type="button"
              onClick={() => selectFolder(folder)}
              className={cn(
                'flex-shrink-0 rounded-full px-2.5 py-1 text-[11px] transition-colors',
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
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground/60" />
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
              className="h-7 w-full rounded-md border border-border/70 bg-input pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground/50 focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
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
              <X className="h-3 w-3" />
            </button>
          </div>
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
            <RecentChatsList {...recentListProps} />
          </div>
        ) : activeFolder === 'archived' ? (
          isArchivedSessionsLoading ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-xs text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span>Загружаю архив…</span>
            </div>
          ) : projectArchivedSessions.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-muted-foreground">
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
                    <SessionProviderLogo provider={archived.provider} className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {archived.sessionTitle}
                        </span>
                        {archived.lastActivity && (
                          <span className="ml-auto flex-shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {formatInboxTimestamp(archived.lastActivity, currentTime)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{archived.provider}</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRestoreArchivedSession(archived.sessionId)}
                    title={t('archived.restore', 'Восстановить')}
                    className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded bg-success/10 text-success hover:bg-success/20"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteArchivedSession(archived)}
                    title={t('archived.deletePermanently', 'Удалить навсегда')}
                    className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded bg-destructive/10 text-destructive hover:bg-destructive/20"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )
        ) : visibleSessionEntries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
            <Folder className="h-6 w-6 text-muted-foreground/50" />
            <p className="text-xs text-muted-foreground">
              {sessionQuery || providerFilter !== 'all'
                ? 'По фильтру ничего не нашлось'
                : activeFolder === 'waiting'
                  ? 'Нет чатов, ждущих ответа'
                  : activeFolder === 'pinned'
                    ? 'Нет закреплённых чатов — нажми на звёздочку у нужного'
                    : 'Сессий пока нет'}
            </p>
            {activeProject && activeFolder === 'all' && !sessionQuery && providerFilter === 'all' && (
              <button
                type="button"
                onClick={() => onNewSession(activeProject)}
                className="mt-1 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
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
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {isLoadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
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
              className="truncate text-sm font-bold tracking-tight text-primary"
              style={{ fontFamily: CLOUDCLI_WORDMARK_FONT_FAMILY }}
            >
              {t('app.title', 'Neo3')}
            </span>
            {activeProject && (
              <span className="min-w-0 truncate text-xs text-muted-foreground">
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
                selectFolder('all');
              } else {
                onSearchModeChange('projects');
              }
            }}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-xs font-medium transition-colors',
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
            onClick={() => {
              if (activeFolder === 'archived') {
                setActiveFolder('all');
              }
              onSearchModeChange('recent');
            }}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-xs font-medium transition-colors',
              isRecentTab
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span>Недавние</span>
          </button>
          <button
            type="button"
            onClick={openSessionSearch}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-xs font-medium transition-colors',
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
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {isMobile ? (
          mobileStep === 'projects' && !isRecentTab
            ? renderProjectsRail(true)
            : renderSessionsPane(true)
        ) : (
          <>
            {renderProjectsRail(false)}
            {renderSessionsPane(false)}
          </>
        )}
      </div>

      {/* Bottom status bar */}
      <div
        data-inbox-status-bar=""
        className="flex h-7 flex-shrink-0 items-center gap-2 border-t border-border px-3 text-[11px] tabular-nums text-muted-foreground"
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
        <span>{visibleSessionEntries.length} чатов</span>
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

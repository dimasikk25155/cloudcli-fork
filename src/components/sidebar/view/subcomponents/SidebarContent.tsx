import React, { useRef, type ComponentProps } from 'react';
import { Activity, Archive, Folder, RotateCcw, Trash2 } from 'lucide-react';
import type { TFunction } from 'i18next';

import { ScrollArea } from '../../../../shared/view/ui';
import { cn } from '../../../../lib/utils';
import type { Project } from '../../../../types/app';
import type { ReleaseInfo } from '../../../../types/sharedTypes';
import type { ArchivedProjectListItem, ArchivedSessionListItem, ProjectSortOrder, SessionSortOrder, SidebarSearchMode } from '../../types/types';
import SessionProviderLogo from '../../../llm-logo-provider/SessionProviderLogo';
import { getAllSessions } from '../../utils/utils';
import { SessionMoveNewProjectZone } from '../../sessionMove/SessionMoveLayer';

import RecentChatsList from './RecentChatsList';
import SidebarFooter from './SidebarFooter';
import SidebarHeader from './SidebarHeader';
import SidebarResizeHandle, { useSidebarWidth } from './SidebarResizeHandle';
import SidebarProjectList, { type SidebarProjectListProps } from './SidebarProjectList';
import SidebarInboxView from './inbox/SidebarInboxView';

type ArchivedSessionGroup = {
  key: string;
  projectId: string | null;
  projectDisplayName: string;
  projectPath: string | null;
  isProjectArchived: boolean;
  sessions: ArchivedSessionListItem[];
  latestActivity: string | null;
};

/**
 * Groups archived sessions by project metadata so the archive view preserves
 * the same mental model as the active sidebar: projects first, then sessions.
 */
function groupArchivedSessionsByProject(sessions: ArchivedSessionListItem[]): ArchivedSessionGroup[] {
  const groups = new Map<string, ArchivedSessionGroup>();

  for (const session of sessions) {
    const key = session.projectId ?? session.projectPath ?? `session:${session.sessionId}`;
    const existingGroup = groups.get(key);

    if (existingGroup) {
      existingGroup.sessions.push(session);
      if (!existingGroup.latestActivity || (session.lastActivity && session.lastActivity > existingGroup.latestActivity)) {
        existingGroup.latestActivity = session.lastActivity;
      }
      continue;
    }

    groups.set(key, {
      key,
      projectId: session.projectId,
      projectDisplayName: session.projectDisplayName,
      projectPath: session.projectPath,
      isProjectArchived: session.isProjectArchived,
      sessions: [session],
      latestActivity: session.lastActivity,
    });
  }

  return [...groups.values()].sort((groupA, groupB) => {
    const a = groupA.latestActivity ?? '';
    const b = groupB.latestActivity ?? '';
    return b.localeCompare(a);
  });
}

function formatCompactArchivedAge(dateString: string | null): string {
  if (!dateString) {
    return '';
  }

  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const diffInMinutes = Math.floor(Math.max(0, Date.now() - date.getTime()) / (1000 * 60));
  if (diffInMinutes < 1) {
    return '<1m';
  }
  if (diffInMinutes < 60) {
    return `${diffInMinutes}m`;
  }

  const diffInHours = Math.floor(diffInMinutes / 60);
  if (diffInHours < 24) {
    return `${diffInHours}hr`;
  }

  return `${Math.floor(diffInHours / 24)}d`;
}

type SidebarContentProps = {
  isPWA: boolean;
  isMobile: boolean;
  isLoading: boolean;
  projects: Project[];
  runningSessionsCount: number;
  recentListProps: ComponentProps<typeof RecentChatsList>;
  archivedProjects: ArchivedProjectListItem[];
  archivedSessions: ArchivedSessionListItem[];
  archivedSessionsCount: number;
  archivedProjectFilter?: string | null;
  onClearArchivedProjectFilter?: () => void;
  isArchivedSessionsLoading: boolean;
  searchFilter: string;
  onSearchFilterChange: (value: string) => void;
  onClearSearchFilter: () => void;
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  onRestoreArchivedProject: (projectId: string) => void;
  onArchivedSessionClick: (session: ArchivedSessionListItem) => void;
  onRestoreArchivedSession: (sessionId: string) => void;
  onDeleteArchivedSession: (session: ArchivedSessionListItem) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onCreateProject: () => void;
  onCollapseSidebar: () => void;
  restartRequired: boolean;
  currentVersion: string;
  onShowSettings: () => void;
  onGoHome?: () => void;
  onOpenAttention?: () => void;
  projectSortOrder?: ProjectSortOrder;
  onProjectSortOrderChange?: (order: ProjectSortOrder) => void;
  sessionSortOrder?: SessionSortOrder;
  onSessionSortOrderChange?: (order: SessionSortOrder) => void;
  /** Счётчик «Канцелярии» — на кнопке «Настройки» внизу. */
  attentionCount?: number;
  sidebarInboxLayout?: boolean;
  onToggleSidebarLayout?: () => void;
  onQuickArchivedSession?: (sessionId: string) => void;
  projectListProps: SidebarProjectListProps;
  t: TFunction;
};

export default function SidebarContent({
  isPWA,
  isMobile,
  isLoading,
  projects,
  runningSessionsCount,
  recentListProps,
  archivedProjects,
  archivedSessions,
  archivedSessionsCount,
  archivedProjectFilter = null,
  onClearArchivedProjectFilter,
  isArchivedSessionsLoading,
  searchFilter,
  onSearchFilterChange,
  onClearSearchFilter,
  searchMode,
  onSearchModeChange,
  onRestoreArchivedProject,
  onArchivedSessionClick,
  onRestoreArchivedSession,
  onDeleteArchivedSession,
  onRefresh,
  isRefreshing,
  onCreateProject,
  onCollapseSidebar,
  restartRequired,
  currentVersion,
  onShowSettings,
  onGoHome,
  onOpenAttention,
  projectSortOrder,
  onProjectSortOrderChange,
  sessionSortOrder,
  onSessionSortOrderChange,
  attentionCount = 0,
  sidebarInboxLayout = false,
  onToggleSidebarLayout,
  onQuickArchivedSession,
  projectListProps,
  t,
}: SidebarContentProps) {
  const groupedArchivedSessions = groupArchivedSessionsByProject(archivedSessions);
  const filteredArchiveProjectName = archivedProjectFilter
    ? (projects.find((project) => project.projectId === archivedProjectFilter)?.displayName ?? null)
    : null;
  const scopedArchivedCount = archivedProjects.length + archivedSessions.length;
  // Ширина на компьютере — тянется за правый край (SidebarResizeHandle);
  // на телефоне панель — шторка своей ширины, ручки нет.
  const rootRef = useRef<HTMLDivElement>(null);
  const { width: sidebarWidth, commitWidth } = useSidebarWidth(sidebarInboxLayout);

  return (
    // Размытие даёт обёртка (`.app-sidebar`, на телефоне ещё и лист стекла),
    // здесь его нет. Заливка `bg-background/80` — фон шторки в темах со
    // сплошной панелью («Био»); темы с материалом гасят её сами (index.css).
    <div
      ref={rootRef}
      className="sidebar-root relative flex h-full flex-col bg-background/80 md:w-72 md:select-none"
      style={isMobile ? undefined : { width: sidebarWidth }}
    >
      {!isMobile && (
        <SidebarResizeHandle
          targetRef={rootRef}
          width={sidebarWidth}
          onCommit={commitWidth}
          inboxMode={sidebarInboxLayout}
        />
      )}
      <SessionMoveNewProjectZone />
      {sidebarInboxLayout && onToggleSidebarLayout ? (
        <SidebarInboxView
          isPWA={isPWA}
          isMobile={isMobile}
          isLoading={isLoading}
          projects={projects}
          filteredProjects={projectListProps.filteredProjects}
          selectedProject={projectListProps.selectedProject}
          selectedSession={projectListProps.selectedSession}
          activeSessions={projectListProps.activeSessions}
          currentTime={projectListProps.currentTime}
          runningSessionsCount={runningSessionsCount}
          getProjectSessions={projectListProps.getProjectSessions}
          loadingMoreProjects={projectListProps.loadingMoreProjects}
          sessionPreviewKeepIds={projectListProps.sessionPreviewKeepIds}
          recentListProps={recentListProps}
          archivedSessions={archivedSessions}
          isArchivedSessionsLoading={isArchivedSessionsLoading}
          searchFilter={searchFilter}
          onSearchFilterChange={onSearchFilterChange}
          onClearSearchFilter={onClearSearchFilter}
          searchMode={searchMode}
          onSearchModeChange={onSearchModeChange}
          projectSortOrder={projectSortOrder}
          onProjectSortOrderChange={onProjectSortOrderChange}
          sessionSortOrder={sessionSortOrder}
          onSessionSortOrderChange={onSessionSortOrderChange}
          editingSession={projectListProps.editingSession}
          editingSessionName={projectListProps.editingSessionName}
          onEditingSessionNameChange={projectListProps.onEditingSessionNameChange}
          onStartEditingSession={projectListProps.onStartEditingSession}
          onCancelEditingSession={projectListProps.onCancelEditingSession}
          onSaveEditingSession={projectListProps.onSaveEditingSession}
          onDeleteSession={projectListProps.onDeleteSession}
          onArchivedSessionClick={onArchivedSessionClick}
          onRestoreArchivedSession={onRestoreArchivedSession}
          onDeleteArchivedSession={onDeleteArchivedSession}
          onProjectSelect={projectListProps.onProjectSelect}
          onSessionSelect={projectListProps.onSessionSelect}
          onNewSession={projectListProps.onNewSession}
          onLoadMoreSessions={projectListProps.onLoadMoreSessions}
          onRefresh={onRefresh}
          isRefreshing={isRefreshing}
          onCreateProject={onCreateProject}
          onCollapseSidebar={onCollapseSidebar}
          onShowSettings={onShowSettings}
          onGoHome={onGoHome}
          onOpenAttention={onOpenAttention}
          onToggleSidebarLayout={onToggleSidebarLayout}
          isProjectStarred={projectListProps.isProjectStarred}
          onToggleStarProject={projectListProps.onToggleStarProject}
          onQuickArchivedSession={onQuickArchivedSession}
          t={t}
        />
      ) : (
      <>
      <SidebarHeader
        isPWA={isPWA}
        isMobile={isMobile}
        isLoading={isLoading}
        projectsCount={projects.length}
        runningSessionsCount={runningSessionsCount}
        archivedSessionsCount={archivedSessionsCount}
        isArchivedSessionsLoading={isArchivedSessionsLoading}
        searchFilter={searchFilter}
        onSearchFilterChange={onSearchFilterChange}
        onClearSearchFilter={onClearSearchFilter}
        searchMode={searchMode}
        onSearchModeChange={onSearchModeChange}
        onRefresh={onRefresh}
        isRefreshing={isRefreshing}
        onCreateProject={onCreateProject}
        onCollapseSidebar={onCollapseSidebar}
        onGoHome={onGoHome}
        onOpenAttention={onOpenAttention}
        projectSortOrder={projectSortOrder}
        onProjectSortOrderChange={onProjectSortOrderChange}
        sessionSortOrder={sessionSortOrder}
        onSessionSortOrderChange={onSessionSortOrderChange}
        onToggleSidebarLayout={onToggleSidebarLayout}
        t={t}
      />

      <ScrollArea className="flex-1 overflow-y-auto overscroll-contain md:px-1.5 md:py-2">
        {/* На телефоне список уходит под плавающую нижнюю панель и
            доскролливается выше неё; с баннером перезапуска место под панель
            держит подвал (SidebarFooter). */}
        <div
          className={cn(!restartRequired && 'max-md:pb-[calc(max(var(--safe-bottom),var(--bottom-bar-space))+0.5rem)]')}
          data-sidebar-scroll
        >
        {searchMode === 'running' ? (
          projectListProps.filteredProjects.length === 0 ? (
            <div className="px-4 py-12 text-center md:py-8">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border/70 bg-muted/50 md:mb-3">
                <Activity className="h-6 w-6 text-muted-foreground" />
              </div>
              <h3 className="mb-2 text-base font-medium text-foreground md:mb-1">
                {t('running.emptyTitle', 'No sessions running')}
              </h3>
              <p className="text-sm text-muted-foreground">
                {runningSessionsCount > 0
                  ? t('running.noMatchingSessions', 'No running sessions match this search.')
                  : t('running.emptyDescription', 'Active work will appear here while a provider is processing.')}
              </p>
            </div>
          ) : (
            <SidebarProjectList {...projectListProps} />
          )
        ) : searchMode === 'recent' ? (
          <RecentChatsList {...recentListProps} />
        ) : searchMode === 'archived' ? (
          isArchivedSessionsLoading ? (
            <div className="px-4 py-12 text-center md:py-8">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-muted md:mb-3">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
              </div>
              <h3 className="mb-2 text-base font-medium text-foreground md:mb-1">
                {t('archived.loadingTitle', 'Loading archive...')}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t('archived.loadingDescription', 'Fetching hidden workspaces and sessions you can restore later.')}
              </p>
            </div>
          ) : archivedProjects.length === 0 && groupedArchivedSessions.length === 0 ? (
            <div className="px-4 py-12 text-center md:py-8">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-muted md:mb-3">
                <Archive className="h-6 w-6 text-muted-foreground" />
              </div>
              <h3 className="mb-2 text-base font-medium text-foreground md:mb-1">
                {archivedProjectFilter && !searchFilter.trim()
                  ? (filteredArchiveProjectName
                      ? `В архиве «${filteredArchiveProjectName}» пусто`
                      : 'В архиве проекта пусто')
                  : archivedSessionsCount > 0
                    ? t('archived.noMatchingSessions', 'No matching archived items')
                    : t('archived.emptyTitle', 'No archived items')}
              </h3>
              <p className="text-sm text-muted-foreground">
                {archivedProjectFilter && !searchFilter.trim()
                  ? 'Заархивированные чаты этого проекта появятся здесь — их всегда можно вернуть.'
                  : archivedSessionsCount > 0
                    ? t('archived.tryDifferentSearch', 'Try a different search term.')
                    : t('archived.emptyDescription', 'Archived workspaces and sessions will appear here when you hide them from the active list.')}
              </p>
              {archivedProjectFilter && onClearArchivedProjectFilter && archivedSessionsCount > 0 && (
                <button
                  type="button"
                  data-archive-show-all
                  onClick={onClearArchivedProjectFilter}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-primary/35 bg-accent px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:border-primary"
                >
                  Показать весь архив ({archivedSessionsCount})
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3 px-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <p className="min-w-0 truncate text-xs text-muted-foreground">
                  {filteredArchiveProjectName
                    ? `Архив: ${filteredArchiveProjectName} (${scopedArchivedCount})`
                    : `${archivedSessionsCount} ${t(
                        archivedSessionsCount === 1 ? 'archived.sessionCountOne' : 'archived.sessionCountOther',
                        archivedSessionsCount === 1 ? 'archived item' : 'archived items',
                      )}`}
                </p>
                {archivedProjectFilter && onClearArchivedProjectFilter && (
                  <button
                    type="button"
                    data-archive-show-all
                    onClick={onClearArchivedProjectFilter}
                    className="flex-shrink-0 text-xs font-medium text-primary hover:underline"
                  >
                    Весь архив ({archivedSessionsCount})
                  </button>
                )}
              </div>
              {archivedProjects.map((project) => {
                const projectSessions = getAllSessions(project);

                return (
                  <div key={project.projectId} className="overflow-hidden rounded-xl border border-border/70 bg-card/60 shadow-sm">
                    <div className="flex items-start justify-between gap-3 border-b border-border/60 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Folder className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                          <span className="truncate text-sm font-normal text-foreground">
                            {project.displayName}
                          </span>
                          <span className="inline-flex items-center justify-center rounded-full bg-muted px-1 py-px text-center text-[7px] font-medium uppercase leading-none tracking-[0.02em] text-muted-foreground">
                            {t('archived.projectArchived', 'Project archived')}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-muted-foreground/70" title={project.fullPath}>
                          {project.fullPath}
                        </p>
                      </div>
                      <button
                        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-success/10 text-success transition-colors hover:bg-success/20"
                        onClick={() => onRestoreArchivedProject(project.projectId)}
                        title={t('archived.restoreProject', 'Restore workspace')}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {projectSessions.length > 0 && (
                      <div className="divide-y divide-border/50">
                        {projectSessions.map((session) => (
                          <button
                            key={String(session.id)}
                            className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-accent/40"
                            onClick={() => onArchivedSessionClick({
                              sessionId: String(session.id),
                              provider: session.__provider,
                              projectId: project.projectId,
                              projectPath: project.fullPath,
                              projectDisplayName: project.displayName,
                              sessionTitle:
                                (typeof session.summary === 'string' && session.summary.trim().length > 0
                                  ? session.summary
                                  : typeof session.name === 'string' && session.name.trim().length > 0
                                    ? session.name
                                    : String(session.id)),
                              createdAt: typeof session.created_at === 'string' ? session.created_at : null,
                              updatedAt: typeof session.updated_at === 'string' ? session.updated_at : null,
                              lastActivity:
                                typeof session.lastActivity === 'string'
                                  ? session.lastActivity
                                  : typeof session.updated_at === 'string'
                                    ? session.updated_at
                                    : typeof session.created_at === 'string'
                                      ? session.created_at
                                      : null,
                              isProjectArchived: true,
                            })}
                          >
                            <SessionProviderLogo provider={session.__provider} model={session.model} className="h-3.5 w-3.5 flex-shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-xs font-normal text-foreground">
                                  {(typeof session.summary === 'string' && session.summary.trim().length > 0
                                    ? session.summary
                                    : typeof session.name === 'string' && session.name.trim().length > 0
                                      ? session.name
                                      : String(session.id))}
                                </span>
                                <span className="ml-auto flex-shrink-0 text-[11px] text-muted-foreground">
                                  {formatCompactArchivedAge(
                                    typeof session.lastActivity === 'string'
                                      ? session.lastActivity
                                      : typeof session.updated_at === 'string'
                                        ? session.updated_at
                                        : typeof session.created_at === 'string'
                                          ? session.created_at
                                          : null,
                                  )}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] uppercase tracking-wide text-muted-foreground/70">
                                {session.__provider}
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {groupedArchivedSessions.map((group) => (
                <div key={group.key} className="overflow-hidden rounded-xl border border-border/70 bg-card/60 shadow-sm">
                  <div className="flex items-start justify-between gap-3 border-b border-border/60 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Folder className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-normal text-foreground">
                          {group.projectDisplayName}
                        </span>
                        {group.isProjectArchived && (
                          <span className="inline-flex items-center justify-center rounded-full bg-muted px-1 py-px text-center text-[7px] font-medium uppercase leading-none tracking-[0.02em] text-muted-foreground">
                            {t('archived.projectArchived', 'Project archived')}
                          </span>
                        )}
                      </div>
                      {group.projectPath && (
                        <p className="mt-1 truncate text-xs text-muted-foreground/70" title={group.projectPath}>
                          {group.projectPath}
                        </p>
                      )}
                    </div>
                    <span className="flex-shrink-0 text-[11px] text-muted-foreground">
                      {group.sessions.length}
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {group.sessions.map((session) => (
                      <div key={session.sessionId} className="flex items-center gap-2 px-3 py-2.5">
                        <button
                          className="flex min-w-0 flex-1 items-center gap-2 text-left transition-colors hover:text-foreground"
                          onClick={() => onArchivedSessionClick(session)}
                        >
                          <SessionProviderLogo provider={session.provider} className="h-3.5 w-3.5 flex-shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-xs font-normal text-foreground">
                                {session.sessionTitle}
                              </span>
                              {session.lastActivity && (
                                <span className="ml-auto flex-shrink-0 text-[11px] text-muted-foreground">
                                  {formatCompactArchivedAge(session.lastActivity)}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-[11px] uppercase tracking-wide text-muted-foreground/70">
                              {session.provider}
                            </p>
                          </div>
                        </button>
                        <button
                          className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-success/10 text-success transition-colors hover:bg-success/20"
                          onClick={() => onRestoreArchivedSession(session.sessionId)}
                          title={t('archived.restore', 'Restore session')}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive transition-colors hover:bg-destructive/20"
                          onClick={() => onDeleteArchivedSession(session)}
                          title={t('archived.deletePermanently', 'Delete permanently')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : (
          <SidebarProjectList {...projectListProps} />
        )}
        </div>
      </ScrollArea>

      <SidebarFooter
        restartRequired={restartRequired}
        currentVersion={currentVersion}
        onShowSettings={onShowSettings}
        attentionCount={attentionCount}
        t={t}
      />
      </>
      )}
    </div>
  );
}

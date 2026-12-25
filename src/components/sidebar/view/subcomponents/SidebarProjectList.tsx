import { useEffect } from 'react';
import type { TFunction } from 'i18next';

import type { LoadingProgress, Project, ProjectSession, LLMProvider } from '../../../../types/app';
import type { SessionActivityMap } from '../../../../hooks/useSessionProtection';
import type { SessionWithProvider } from '../../types/types';
import { APP_NAME } from '../../../../constants/branding';
import { partitionCodexInboxProjects } from '../../utils/utils';
import GroupedProjectList from '../../groups/GroupedProjectList';
import { setPageBaseTitle } from '../../../../utils/pageTitleNotification';
import SessionProviderLogo from '../../../llm-logo-provider/SessionProviderLogo';

import SidebarProjectItem from './SidebarProjectItem';
import SidebarProjectsState from './SidebarProjectsState';

export type SidebarProjectListProps = {
  projects: Project[];
  filteredProjects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  isLoading: boolean;
  loadingProgress: LoadingProgress | null;
  expandedProjects: Set<string>;
  editingProject: string | null;
  editingName: string;
  initialSessionsLoaded: Set<string>;
  currentTime: Date;
  editingSession: string | null;
  editingSessionName: string;
  deletingProjects: Set<string>;
  getProjectSessions: (project: Project) => SessionWithProvider[];
  onLoadMoreSessions: (projectId: string) => void;
  loadingMoreProjects: Set<string>;
  /** Чаты, видные всегда; null — показывать все (поиск, журналы). */
  sessionPreviewKeepIds: ReadonlySet<string> | null;
  activeSessions: SessionActivityMap;
  isJournalView?: boolean;
  expandedJournalProjects: Set<string>;
  isProjectStarred: (projectName: string) => boolean;
  onEditingNameChange: (value: string) => void;
  onToggleProject: (projectName: string) => void;
  onProjectSelect: (project: Project) => void;
  onToggleStarProject: (projectName: string) => void;
  onStartEditingProject: (project: Project) => void;
  onCancelEditingProject: () => void;
  onSaveProjectName: (projectName: string) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onNewSession: (project: Project) => void;
  onEditingSessionNameChange: (value: string) => void;
  onStartEditingSession: (sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (session: SessionWithProvider, sessionName: string) => void;
  onReorderSessions: (projectId: string, orderedSessionIds: string[]) => void;
  archivedCountByProject?: ReadonlyMap<string, number>;
  onOpenProjectArchive?: (projectId: string) => void;
  t: TFunction;
};

export default function SidebarProjectList({
  projects,
  filteredProjects,
  selectedProject,
  selectedSession,
  isLoading,
  loadingProgress,
  expandedProjects,
  editingProject,
  editingName,
  initialSessionsLoaded,
  currentTime,
  editingSession,
  editingSessionName,
  deletingProjects,
  getProjectSessions,
  onLoadMoreSessions,
  loadingMoreProjects,
  sessionPreviewKeepIds,
  activeSessions,
  isJournalView = false,
  expandedJournalProjects,
  isProjectStarred,
  onEditingNameChange,
  onToggleProject,
  onProjectSelect,
  onToggleStarProject,
  onStartEditingProject,
  onCancelEditingProject,
  onSaveProjectName,
  onSessionSelect,
  onNewSession,
  onEditingSessionNameChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onDeleteSession,
  onReorderSessions,
  archivedCountByProject,
  onOpenProjectArchive,
  t,
}: SidebarProjectListProps) {
  const state = (
    <SidebarProjectsState
      isLoading={isLoading}
      loadingProgress={loadingProgress}
      projectsCount={projects.length}
      filteredProjectsCount={filteredProjects.length}
      t={t}
    />
  );

  // Имя продукта — из общей константы, а не хардкодом: иначе во вкладке
  // браузера и в заголовке TWA-приложения светился бренд апстрима.
  useEffect(() => {
    let baseTitle = APP_NAME;
    const displayName = selectedProject?.displayName?.trim();
    if (displayName) {
      baseTitle = `${displayName} — ${baseTitle}`;
    }
    // Only the base part: the «(N)» attention counter is owned separately
    // and must survive project switches.
    setPageBaseTitle(baseTitle);
  }, [selectedProject]);

  const showProjects = !isLoading && projects.length > 0 && filteredProjects.length > 0;
  const { workspaceProjects, codexInboxProjects } = isJournalView
    ? { workspaceProjects: filteredProjects, codexInboxProjects: [] as Project[] }
    : partitionCodexInboxProjects(filteredProjects);

  const renderProject = (project: Project) => (
    // React key + per-project state lookups all use the DB `projectId`
    // so they remain stable across renames and session changes.
    <SidebarProjectItem
      key={project.projectId}
      project={project}
      selectedProject={selectedProject}
      selectedSession={selectedSession}
      isExpanded={
        isJournalView
          ? expandedJournalProjects.has(project.projectId)
          : expandedProjects.has(project.projectId)
      }
      isDeleting={deletingProjects.has(project.projectId)}
      isStarred={isProjectStarred(project.projectId)}
      editingProject={editingProject}
      editingName={editingName}
      sessions={getProjectSessions(project)}
      initialSessionsLoaded={initialSessionsLoaded.has(project.projectId)}
      isLoadingMoreSessions={loadingMoreProjects.has(project.projectId)}
      sessionPreviewKeepIds={sessionPreviewKeepIds}
      currentTime={currentTime}
      editingSession={editingSession}
      editingSessionName={editingSessionName}
      onEditingNameChange={onEditingNameChange}
      onToggleProject={onToggleProject}
      onProjectSelect={onProjectSelect}
      onToggleStarProject={onToggleStarProject}
      onStartEditingProject={onStartEditingProject}
      onCancelEditingProject={onCancelEditingProject}
      onSaveProjectName={onSaveProjectName}
      onSessionSelect={onSessionSelect}
      onLoadMoreSessions={onLoadMoreSessions}
      activeSessions={activeSessions}
      isFoldOnlyHeader={isJournalView}
      onNewSession={onNewSession}
      onEditingSessionNameChange={onEditingSessionNameChange}
      onStartEditingSession={onStartEditingSession}
      onCancelEditingSession={onCancelEditingSession}
      onSaveEditingSession={onSaveEditingSession}
      onDeleteSession={onDeleteSession}
      onReorderSessions={onReorderSessions}
      archivedCount={archivedCountByProject?.get(project.projectId) ?? 0}
      onOpenArchive={!isJournalView ? onOpenProjectArchive : undefined}
      t={t}
    />
  );

  return (
    // Нижний отступ (полоса айфона, плавающая панель) держит SidebarContent.
    <div className="md:space-y-1">
      {!showProjects
        ? state
        : (
          <>
            {isJournalView
              ? workspaceProjects.map(renderProject)
              : <GroupedProjectList projects={workspaceProjects} renderProject={renderProject} />}
            {codexInboxProjects.length > 0 && (
              <div className="mx-3 mt-3 mb-1 flex items-center gap-1.5 px-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                <SessionProviderLogo provider="codex" className="h-3 w-3 flex-shrink-0" />
                <span>{t('projects.codexChats', 'Codex chats')}</span>
              </div>
            )}
            {codexInboxProjects.map(renderProject)}
          </>
        )}
    </div>
  );
}

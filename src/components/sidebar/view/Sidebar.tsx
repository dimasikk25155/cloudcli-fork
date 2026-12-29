import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../auth/context/AuthContext';
import { useDeviceSettings } from '../../../hooks/useDeviceSettings';
import { useVersionCheck } from '../../../hooks/useVersionCheck';
import { useUiPreferences } from '../../../hooks/useUiPreferences';
import { useModEnabled } from '../../../hooks/useModEnabled';
import { useSidebarGroupsSync } from '../groups/useSidebarGroups';
import { useSidebarController } from '../hooks/useSidebarController';
import { useSidebarAutoHideControl } from '../hooks/useSidebarAutoHide';
import { useRecentChats } from '../hooks/useRecentChats';
import { archivedSessionsStore } from '../utils/archivedSessionsStore';
import { SessionMoveContext } from '../sessionMove/SessionMoveContext';
import { SessionMoveLayer } from '../sessionMove/SessionMoveLayer';
import { useSessionMoveController } from '../sessionMove/useSessionMoveController';
import { usePaletteOps } from '../../../contexts/PaletteOpsContext';
import { settingsTabForAttention } from '../../bottom-bar/bottomBarModel';
import { usePlannerAttention } from '../../consigliere/usePlannerAttention';
import type { LLMProvider } from '../../../types/app';
import type { RecentChatRow } from '../utils/recentChats';
import AttentionHub from '../../attention/view/AttentionHub';
import { knownProvider } from '../../attention/utils/provider';
import { sessionIdeasGate } from '../../improvement-ideas/sessionIdeasGate';
import type { SessionWithProvider, SidebarProps } from '../types/types';

import SidebarCollapsed from './subcomponents/SidebarCollapsed';
import SidebarContent from './subcomponents/SidebarContent';
import SidebarModals from './subcomponents/SidebarModals';
import type RecentChatsList from './subcomponents/RecentChatsList';
import type { SidebarProjectListProps } from './subcomponents/SidebarProjectList';

function Sidebar({
  projects,
  selectedProject,
  selectedSession,
  activeSessions,
  onProjectSelect,
  onSessionSelect,
  onNewSession,
  onSessionDelete,
  onLoadMoreSessions,
  onProjectDelete,
  isLoading,
  loadingProgress,
  onRefresh,
  onShowSettings,
  showSettings,
  settingsInitialTab,
  onCloseSettings,
  isMobile,
  onGoHome,
  searchFilter: navSearchFilter,
  onSearchFilterChange: onNavSearchFilterChange,
}: SidebarProps) {
  const { t } = useTranslation(['sidebar', 'common']);
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { isPWA } = useDeviceSettings({ trackMobile: false });
  const { restartRequired, currentVersion } = useVersionCheck(
    'siteboon',
    'claudecodeui',
  );
  const { preferences, setPreference } = useUiPreferences();
  const { sidebarVisible, sidebarInboxLayout } = preferences;
  // Автоскрытие: панель прячется целиком, узкая полоса «свёрнуто» не нужна.
  const autoHide = useSidebarAutoHideControl();
  const paletteOps = usePaletteOps();
  useSidebarGroupsSync();

  const {
    isSidebarCollapsed,
    expandedProjects,
    expandedJournalProjects,
    editingProject,
    showNewProject,
    editingName,
    initialSessionsLoaded,
    currentTime,
    isRefreshing,
    editingSession,
    editingSessionName,
    searchFilter,
    searchMode,
    setSearchMode,
    runningSessionsCount,
    debouncedSearchQuery,
    expandJournalProject,
    deletingProjects,
    deleteConfirmation,
    sessionDeleteConfirmation,
    filteredProjects,
    archivedProjects,
    archivedSessions,
    archivedSessionsCount,
    archivedCountByProject,
    archivedProjectFilter,
    openProjectArchive,
    clearArchivedProjectFilter,
    isArchivedSessionsLoading,
    toggleProject,
    reorderProjectSessions,
    handleSessionClick,
    toggleStarProject,
    isProjectStarred,
    getProjectSessions,
    loadingMoreProjects,
    loadMoreSessionsForProject,
    sessionPreviewKeepIds,
    startEditing,
    cancelEditing,
    saveProjectName,
    showDeleteSessionConfirmation,
    confirmDeleteSession,
    confirmDeleteProject,
    handleProjectSelect,
    openArchivedSession,
    restoreArchivedProject,
    restoreArchivedSession,
    refreshProjects,
    updateSessionSummary,
    collapseSidebar: handleCollapseSidebar,
    expandSidebar: handleExpandSidebar,
    setShowNewProject,
    setEditingName,
    setEditingSession,
    setEditingSessionName,
    setSearchFilter,
    setDeleteConfirmation,
    setSessionDeleteConfirmation,
    projectSortOrder,
    changeProjectSortOrder,
    sessionSortOrder,
    changeSessionSortOrder,
  } = useSidebarController({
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
    setSidebarVisible: (visible) => setPreference('sidebarVisible', visible),
    sidebarVisible,
    searchFilter: navSearchFilter,
    onSearchFilterChange: onNavSearchFilterChange,
  });

  // «Перенести в проект»: чат тянут на другой проект или в зону нового.
  const sessionMove = useSessionMoveController(projects, refreshProjects);

  // The red counter on «Настройки» is «Канцелярия», which lives in the
  // «Инструменты» tab: with it Settings open right there.
  const { items: plannerAttention } = usePlannerAttention(isAdmin);
  const attentionCount = plannerAttention.length;
  const showSettingsFromSidebar = useCallback(
    () => onShowSettings(settingsTabForAttention(attentionCount)),
    [attentionCount, onShowSettings],
  );

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    document.documentElement.classList.toggle('pwa-mode', isPWA);
    document.body.classList.toggle('pwa-mode', isPWA);
  }, [isPWA]);

  const [isAttentionHubOpen, setAttentionHubOpen] = useState(false);
  const openAttentionHub = useCallback(() => setAttentionHubOpen(true), []);
  // «Ждут тебя» off in «Встроенные моды»: no hub, no hub button.
  const attentionOn = useModEnabled('modAttention');

  // Push «Агент просит ключ NAME» opens «Ждут тебя»: `/?panel=attention` on load,
  // or the service worker's `notification:navigate` in an already open window.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('panel') === 'attention') {
      setAttentionHubOpen(true);
    }
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return undefined;
    }
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'notification:navigate' && event.data?.panel === 'attention') {
        setAttentionHubOpen(true);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  // A chat opened by id (hub row, «Недавние» row): select its project, then the
  // session — the same way the archive opens one. The chat need not be loaded in
  // the project's list. On a phone selecting the project closes the drawer.
  const openChatById = useCallback((target: { sessionId: string; projectId: string; provider: string; title: string | null }) => {
    const project = projects.find((candidate) => candidate.projectId === target.projectId);
    if (project) {
      handleProjectSelect(project);
    }
    const base = { id: target.sessionId, summary: target.title ?? undefined, __projectId: target.projectId || undefined };
    const provider = knownProvider(target.provider);
    if (provider) {
      const session: SessionWithProvider = { ...base, __provider: provider };
      handleSessionClick(session, target.projectId);
      return;
    }
    // Engine this client does not know: open the session without claiming a provider.
    onSessionSelect(base);
  }, [handleProjectSelect, handleSessionClick, onSessionSelect, projects]);

  const openAttentionSession = useCallback(
    (item: { sessionId: string; projectId: string; provider: string; title: string | null }) => openChatById(item),
    [openChatById],
  );

  const openRecentChat = useCallback((row: RecentChatRow) => {
    openChatById({
      sessionId: row.sessionId,
      projectId: row.projectId,
      provider: row.item.provider,
      title: row.title || row.item.title,
    });
  }, [openChatById]);

  const recentKeepSessionIds = useMemo(
    () => (sessionPreviewKeepIds ? [...sessionPreviewKeepIds] : undefined),
    [sessionPreviewKeepIds],
  );

  const recentChats = useRecentChats({
    enabled: searchMode === 'recent',
    projects,
    query: debouncedSearchQuery,
    selectedSessionId: selectedSession?.id ? String(selectedSession.id) : null,
    pinnedSessionIds: recentKeepSessionIds,
    onSessionArchived: onSessionDelete,
    onSessionRestored: () => {
      void onRefresh();
    },
  });
  const recentListProps: ComponentProps<typeof RecentChatsList> = {
    rows: recentChats.rows,
    total: recentChats.total,
    query: debouncedSearchQuery,
    selectedSessionId: selectedSession?.id ? String(selectedSession.id) : null,
    isMobile,
    showStatus: attentionOn,
    undo: recentChats.undo,
    restoring: recentChats.restoring,
    error: recentChats.error,
    projects,
    excludedProjectIds: recentChats.excludedProjectIds,
    onToggleExcludeProject: recentChats.toggleExcludeProject,
    dismissedRows: recentChats.dismissedRows,
    onRestoreDismissed: recentChats.restoreDismissed,
    onResetFeed: recentChats.resetFeed,
    archiveOnClose: true,
    onOpen: openRecentChat,
    onClose: (row: RecentChatRow) => {
      void sessionIdeasGate.guardClose({
        sessionId: row.sessionId,
        sessionTitle: row.title || row.item.title || 'Чат',
        actionKind: 'archive',
        proceed: () => { void recentChats.archiveChat(row); },
      });
    },
    onUndo: recentChats.restoreLast,
    t,
  };

  const handleProjectCreated = () => {
    void paletteOps.refreshProjects();
  };

  const projectListProps: SidebarProjectListProps = {
    projects,
    filteredProjects,
    selectedProject,
    selectedSession,
    isLoading,
    loadingProgress,
    expandedProjects,
    expandedJournalProjects,
    editingProject,
    editingName,
    initialSessionsLoaded,
    currentTime,
    editingSession,
    editingSessionName,
    deletingProjects,
    getProjectSessions,
    loadingMoreProjects,
    sessionPreviewKeepIds: searchMode === 'running' ? null : sessionPreviewKeepIds,
    activeSessions,
    isJournalView: searchMode === 'running',
    isProjectStarred,
    onEditingNameChange: setEditingName,
    onToggleProject: toggleProject,
    onProjectSelect: handleProjectSelect,
    onToggleStarProject: toggleStarProject,
    onStartEditingProject: startEditing,
    onCancelEditingProject: cancelEditing,
    onSaveProjectName: (projectName) => {
      void saveProjectName(projectName);
    },
    onSessionSelect: handleSessionClick,
    onReorderSessions: reorderProjectSessions,
    onLoadMoreSessions: loadMoreSessionsForProject,
    onNewSession: (project) => {
      expandJournalProject(project.projectId);
      onNewSession(project);
    },
    onEditingSessionNameChange: setEditingSessionName,
    onStartEditingSession: (sessionId, initialName) => {
      setEditingSession(sessionId);
      setEditingSessionName(initialName);
    },
    onCancelEditingSession: () => {
      setEditingSession(null);
      setEditingSessionName('');
    },
    onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => {
      void updateSessionSummary(projectName, sessionId, summary, provider);
    },
    onDeleteSession: (session, sessionName) => {
      showDeleteSessionConfirmation(null, session.id, sessionName, session.__provider);
    },
    archivedCountByProject,
    onOpenProjectArchive: openProjectArchive,
    t,
  };

  return (
    <SessionMoveContext.Provider value={sessionMove.control}>
        <SessionMoveLayer
          toast={sessionMove.toast}
          onDismissToast={sessionMove.dismissToast}
          prompt={sessionMove.prompt}
          busy={sessionMove.busy}
          onCancel={sessionMove.cancelPrompt}
          onCreate={(name) => { void sessionMove.createAndMove(name); }}
        />
        <SidebarModals
          projects={projects}
        showSettings={showSettings}
        settingsInitialTab={settingsInitialTab}
        onCloseSettings={onCloseSettings}
        showNewProject={showNewProject}
        onCloseNewProject={() => setShowNewProject(false)}
        onProjectCreated={handleProjectCreated}
        deleteConfirmation={deleteConfirmation}
        onCancelDeleteProject={() => setDeleteConfirmation(null)}
        onConfirmDeleteProject={confirmDeleteProject}
        sessionDeleteConfirmation={sessionDeleteConfirmation}
        onCancelDeleteSession={() => setSessionDeleteConfirmation(null)}
        onConfirmDeleteSession={confirmDeleteSession}
        onOpenSessionFromDelete={(targetSessionId) => {
          if (sessionDeleteConfirmation) {
            openChatById({
              sessionId: targetSessionId,
              projectId: sessionDeleteConfirmation.projectId ?? '',
              provider: sessionDeleteConfirmation.provider,
              title: sessionDeleteConfirmation.sessionTitle || null,
            });
          } else {
            onSessionSelect({ id: targetSessionId });
          }
        }}
        t={t}
      />

      {attentionOn && isAttentionHubOpen && (
        <AttentionHub onClose={() => setAttentionHubOpen(false)} onOpenSession={openAttentionSession} />
      )}

      {isSidebarCollapsed && !autoHide.active ? (
        <SidebarCollapsed
          onExpand={handleExpandSidebar}
          onShowSettings={showSettingsFromSidebar}
          attentionCount={attentionCount}
          onGoHome={onGoHome}
          onOpenAttention={attentionOn ? openAttentionHub : undefined}
          restartRequired={restartRequired}
          t={t}
        />
      ) : (
        <>
        <SidebarContent
            isPWA={isPWA}
            isMobile={isMobile}
            isLoading={isLoading}
            projects={projects}
            runningSessionsCount={runningSessionsCount}
            recentListProps={recentListProps}
            archivedProjects={archivedProjects}
            archivedSessions={archivedSessions}
            archivedSessionsCount={archivedSessionsCount}
            archivedProjectFilter={archivedProjectFilter}
            onClearArchivedProjectFilter={clearArchivedProjectFilter}
            isArchivedSessionsLoading={isArchivedSessionsLoading}
            searchFilter={searchFilter}
            onSearchFilterChange={setSearchFilter}
            onClearSearchFilter={() => setSearchFilter('')}
            searchMode={searchMode}
            onSearchModeChange={setSearchMode}
            projectSortOrder={projectSortOrder}
            onProjectSortOrderChange={changeProjectSortOrder}
            sessionSortOrder={sessionSortOrder}
            onSessionSortOrderChange={changeSessionSortOrder}
            onRestoreArchivedProject={restoreArchivedProject}
            onArchivedSessionClick={openArchivedSession}
            onRestoreArchivedSession={restoreArchivedSession}
            onDeleteArchivedSession={(session) => {
              showDeleteSessionConfirmation(
                session.projectId,
                session.sessionId,
                session.sessionTitle,
                session.provider,
                { isArchived: true },
              );
            }}
            onRefresh={() => {
              void refreshProjects();
            }}
            isRefreshing={isRefreshing}
            onCreateProject={() => setShowNewProject(true)}
            onCollapseSidebar={handleCollapseSidebar}
            restartRequired={restartRequired}
            currentVersion={currentVersion}
            onShowSettings={showSettingsFromSidebar}
            attentionCount={attentionCount}
            onGoHome={onGoHome}
            onOpenAttention={attentionOn ? openAttentionHub : undefined}
            sidebarInboxLayout={sidebarInboxLayout}
            onToggleSidebarLayout={() => setPreference('sidebarInboxLayout', !sidebarInboxLayout)}
            onQuickArchivedSession={(sessionId) => {
              onSessionDelete?.(sessionId);
              void archivedSessionsStore.refresh();
            }}
            projectListProps={projectListProps}
            t={t}
          />
        </>
      )}

    </SessionMoveContext.Provider>
  );
}

export default Sidebar;

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import Sidebar from '../sidebar/view/Sidebar';
import MainContent from '../main-content/view/MainContent';
import CommandPalette from '../command-palette/CommandPalette';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { PaletteOpsProvider, usePaletteOpsRegister } from '../../contexts/PaletteOpsContext';
import { useAuth } from '../auth/context/AuthContext';
import { useDeviceSettings } from '../../hooks/useDeviceSettings';
import { useSessionProtection } from '../../hooks/useSessionProtection';
import { useProjectsState } from '../../hooks/useProjectsState';
import {
  hasPriorHistoryEntry,
  isProjectRouteState,
  shouldReplaceInSessionNavigation,
} from '../../hooks/projectRouteState';
import { useBackToCloseOverlay } from '../../hooks/useBackToCloseOverlay';
import { useUiPreferences } from '../../hooks/useUiPreferences';
import { runLocalQueueMigration } from '../chat/queued/runLocalQueueMigration';
import { useUiPreferencesSync } from '../../hooks/useUiPreferencesSync';
import { useAttentionSync, attentionStore } from '../attention/useAttention';
import { useGoalsBoardSync } from '../goals-board/useGoalsBoard';
import { api } from '../../utils/api';
import { actionKeys, reliableActionQueue, runFetchAttempt } from '../../utils/reliableActionQueue';
import { ActionStatusToast } from './ActionStatusToast';
import { useTheme } from '../../contexts/ThemeContext';
import ThemeBackground from '../branding/ThemeBackground';
import LiveWallpaperCycleButton from '../branding/LiveWallpaperCycleButton';
import BottomBar from '../bottom-bar/BottomBar';
import { pickNewChatProject, settingsTabForAttention } from '../bottom-bar/bottomBarModel';
import { usePlannerAttention } from '../consigliere/usePlannerAttention';
import ToolPanelsHost from '../tools/ToolPanelsHost';
import { SessionIdeasReviewHost } from '../improvement-ideas/SessionIdeasReviewModal';
import { sessionIdeasGate } from '../improvement-ideas/sessionIdeasGate';
import { getOpenSidebarProject, onProjectSessionsRequest } from '../sidebar/utils/openProjectSessions';
import { sidebarGroupsStore, useSidebarGroups } from '../sidebar/groups/useSidebarGroups';
import { SidebarAutoHideContext, useSidebarAutoHide } from '../sidebar/hooks/useSidebarAutoHide';
import { useRecentChats } from '../sidebar/hooks/useRecentChats';
import type { ArchivedSessionListItem } from '../sidebar/types/types';
import { useArchivedSessions } from '../sidebar/utils/archivedSessionsStore';
import type { RecentChatRow } from '../sidebar/utils/recentChats';
import HomeBoardView from '../home-board/HomeBoardView';
import MobileHomeBoardView from '../home-board/MobileHomeBoardView';
import MobilePulseSheet from '../home-board/MobilePulseSheet';
import PulsePanel from '../home-board/PulsePanel';
import {
  mergePinnedSessionIds,
  resolvePinnedSessionRows,
  type BoardStatusFilter,
} from '../home-board/homeBoardModel';
import { useHomeBoardConfig } from '../home-board/useHomeBoardConfig';
import { QuickSettingsPanel } from '../quick-settings-panel';
import type { Project } from '../../types/app';

import { computeKeyboardInsets } from './keyboard-insets';
import { ClientUpdateBanner } from './ClientUpdateBanner';

type RunningSessionApiItem = {
  sessionId?: unknown;
  startedAt?: unknown;
  statusText?: unknown;
  canInterrupt?: unknown;
};

type RunningSessionsApiPayload = {
  data?: {
    sessions?: RunningSessionApiItem[];
  };
};

const parseStartedAt = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export default function AppContent() {
  return (
    <PaletteOpsProvider>
      <AppContentInner />
    </PaletteOpsProvider>
  );
}

function AppContentInner() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const { sessionId } = useParams<{ sessionId?: string }>();
  const { t } = useTranslation('common');
  const { isMobile } = useDeviceSettings({ trackPWA: false });
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { preferences } = useUiPreferences();
  const boardEnabled = preferences.homeBoardLayout;
  const isDesktopBoard = !isMobile && boardEnabled;
  const isMobileBoard = isMobile && boardEnabled;
  // Панель проектов на компьютере прячется, пока курсор не у левого края.
  const sidebarAutoHide = useSidebarAutoHide(isMobile);
  const { ws, sendMessage, subscribe } = useWebSocket();
  const { shaderEnabled, theme, playingVariant, customBackgroundUrl, cycleLiveWallpaper, liveWallpaperAuto } = useTheme();

  const {
    processingSessions,
    markSessionProcessing,
    markSessionIdle,
    syncProcessingSessions,
  } = useSessionProtection();

  const {
    selectedProject,
    selectedSession,
    activeTab,
    sidebarOpen,
    showSettings,
    isLoadingProjects,
    externalMessageUpdate,
    newSessionTrigger,
    setActiveTab,
    setSidebarOpen,
    setShowSettings,
    setIsInputFocused,
    openSettings,
    refreshProjectsSilently,
    registerOptimisticSession,
    sidebarSharedProps,
    handleNewSession,
    handleProjectSelect,
    goHome,
    handleToggleStar,
    projects,
  } = useProjectsState({
    sessionId,
    locationState: location.state,
    navigationType,
    navigate,
    subscribe,
    isMobile,
    activeSessions: processingSessions,
  });

  // Нижняя панель телефона. Строка её поиска одна на оба места: на «Домой»
  // она фильтрует проекты, в шторке — список шторки.
  const [navQuery, setNavQuery] = useState('');
  const [navSearchOpen, setNavSearchOpen] = useState(false);
  const { items: plannerAttention } = usePlannerAttention(isAdmin);
  const isHome = selectedProject === null;
  const onNavSurface = isMobile && (isHome || sidebarOpen);

  // Workspace Board + admin-only Pulse (always pinned on desktop Home, sheet on mobile Home).
  const [boardFilter, setBoardFilter] = useState<BoardStatusFilter>('all');
  const [boardQuery, setBoardQuery] = useState('');
  const [mobilePulseOpen, setMobilePulseOpen] = useState(false);
  const lastEscAtRef = useRef(0);
  const homeBoard = useHomeBoardConfig(boardEnabled);
  const sidebarGroups = useSidebarGroups();
  const { archivedSessions, loading: archivedSessionsLoading } = useArchivedSessions(isDesktopBoard);
  const mergedPinnedSessionIds = useMemo(
    () => mergePinnedSessionIds({
      sidebarPins: sidebarGroups.tree.pins,
      boardPinnedSessionIds: homeBoard.config.pinnedSessionIds,
      groupsEnabled: sidebarGroups.enabled,
    }),
    [sidebarGroups.enabled, sidebarGroups.tree.pins, homeBoard.config.pinnedSessionIds],
  );

  const recentFeed = useRecentChats({
    enabled: boardEnabled,
    projects,
    query: '',
    selectedSessionId: selectedSession?.id ?? null,
    pinnedSessionIds: mergedPinnedSessionIds,
    onSessionArchived: sidebarSharedProps.onSessionDelete,
    onSessionRestored: () => {
      void refreshProjectsSilently();
    },
  });

  const effectiveHomeBoardConfig = useMemo(
    () => ({
      ...homeBoard.config,
      pinnedSessionIds: mergedPinnedSessionIds,
    }),
    [homeBoard.config, mergedPinnedSessionIds],
  );

  const pinnedBoardRows = useMemo(
    () => resolvePinnedSessionRows({
      pinnedSessionIds: mergedPinnedSessionIds,
      recentRows: recentFeed.rows,
      allAttentionItems: recentFeed.allItems,
      projects,
    }),
    [mergedPinnedSessionIds, recentFeed.rows, recentFeed.allItems, projects],
  );

  const handleTogglePinSession = useCallback((targetSessionId: string) => {
    const inSidebarPins = sidebarGroups.enabled && sidebarGroups.tree.pins.includes(targetSessionId);
    const inBoardPins = homeBoard.config.pinnedSessionIds.includes(targetSessionId);
    if (inSidebarPins || inBoardPins) {
      if (inSidebarPins) {
        void sidebarGroupsStore.unpin(targetSessionId);
      }
      if (inBoardPins) {
        homeBoard.togglePinSession(targetSessionId);
      }
      return;
    }
    if (sidebarGroups.enabled) {
      void sidebarGroupsStore.pin(targetSessionId);
      return;
    }
    homeBoard.togglePinSession(targetSessionId);
  }, [homeBoard, sidebarGroups.enabled, sidebarGroups.tree.pins]);

  const showDesktopPulse = isDesktopBoard && isHome && isAdmin;
  const showMobilePulse = isMobileBoard && isHome && isAdmin;

  const closeMobileSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const closeSettings = useCallback(() => setShowSettings(false), [setShowSettings]);
  const closeMobilePulse = useCallback(() => setMobilePulseOpen(false), []);

  useBackToCloseOverlay('sidebar', isMobile && sidebarOpen, closeMobileSidebar);
  useBackToCloseOverlay('settings', showSettings, closeSettings);
  useBackToCloseOverlay('pulse', showMobilePulse && mobilePulseOpen, closeMobilePulse);

  useEffect(() => {
    if (!isHome) setMobilePulseOpen(false);
  }, [isHome]);

  const navigateToSession = useCallback((targetSessionId: string, options?: { replace?: boolean }) => {
    const replace = targetSessionId === sessionId
      || shouldReplaceInSessionNavigation({
        currentSessionId: sessionId,
        currentLocationState: location.state,
        hasPriorEntry: hasPriorHistoryEntry(),
      })
      || (Boolean(options?.replace) && (!isProjectRouteState(location.state) || hasPriorHistoryEntry()));
    navigate(`/session/${targetSessionId}`, { replace });
  }, [location.state, navigate, sessionId]);

  const handleOpenBoardRow = useCallback((row: RecentChatRow) => {
    setMobilePulseOpen(false);
    if (sessionId !== row.sessionId) {
      navigateToSession(row.sessionId);
    }
  }, [navigateToSession, sessionId]);

  const handleOpenSessionId = useCallback((targetSessionId: string) => {
    setMobilePulseOpen(false);
    if (sessionId !== targetSessionId) {
      navigateToSession(targetSessionId);
    }
  }, [navigateToSession, sessionId]);

  const handlePulseFilterClick = useCallback((filter: BoardStatusFilter) => {
    setBoardFilter(filter);
    setMobilePulseOpen(false);
    if (!isHome) goHome();
  }, [goHome, isHome]);

  const handleRenameBoardSession = useCallback(async (targetSessionId: string, nextTitle: string) => {
    const key = actionKeys.sessionRename(targetSessionId);
    const { promise } = reliableActionQueue.enqueue({
      key,
      label: 'Переименование сессии',
      doneLabel: 'Сессия переименована',
      run: (signal) =>
        runFetchAttempt(
          () => api.renameSession(targetSessionId, nextTitle, { signal }),
          { fallbackError: 'Не удалось переименовать сессию' },
        ),
      onSuccess: async () => {
        await Promise.all([refreshProjectsSilently(), attentionStore.refresh()]);
      },
    });
    const outcome = await promise;
    if (!outcome.ok) {
      throw new Error(outcome.error);
    }
  }, [refreshProjectsSilently]);

  const handleArchiveBoardSession = useCallback((row: RecentChatRow) => {
    void sessionIdeasGate.guardClose({
      sessionId: row.sessionId,
      sessionTitle: row.title || row.item.title || 'Чат',
      actionKind: 'archive',
      proceed: async () => {
        await recentFeed.archiveChat(row);
      },
    });
  }, [recentFeed]);

  const handleRestoreBoardArchivedSession = useCallback(async (targetSessionId: string) => {
    await recentFeed.restoreArchived(targetSessionId);
  }, [recentFeed]);

  const handleOpenBoardArchivedSession = useCallback((session: ArchivedSessionListItem) => {
    setMobilePulseOpen(false);
    if (sessionId !== session.sessionId) {
      navigateToSession(session.sessionId);
    }
  }, [navigateToSession, sessionId]);

  useEffect(() => {
    if (!isDesktopBoard || isHome) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) {
        const value = (target as HTMLInputElement | HTMLTextAreaElement).value;
        if (value && value.length > 0) return;
      }
      const now = Date.now();
      if (now - lastEscAtRef.current < 450) {
        lastEscAtRef.current = 0;
        goHome();
      } else {
        lastEscAtRef.current = now;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goHome, isDesktopBoard, isHome]);

  // Ушли с «Домой» и из шторки (открыли чат, расширили окно) — поиск кончился:
  // вернувшись, человек видит все проекты, а не остаток прошлого запроса.
  useEffect(() => {
    if (onNavSurface) return;
    setNavQuery('');
    setNavSearchOpen(false);
  }, [onNavSurface]);

  const handleBarHome = useCallback(() => {
    setSidebarOpen(false);
    goHome();
  }, [goHome, setSidebarOpen]);

  // Шторка на телефоне во весь экран (29.11) — затемнения сбоку, по которому
  // её закрывали, больше нет; «Проекты» в нижней панели открывает и закрывает её.
  // Тап по проекту на «Домой» (телефон) открывает шторку с его чатами;
  // раскрывает проект сама шторка (useSidebarController).
  useEffect(() => onProjectSessionsRequest(() => setSidebarOpen(true)), [setSidebarOpen]);

  const handleBarProjects = useCallback(() => setSidebarOpen((open) => !open), [setSidebarOpen]);

  const handleBarNewChat = useCallback(() => {
    // Шторка открыта — чат в проекте, раскрытом в ней (или в том, чей чат под
    // ней); на «Домой» — где был последний разговор.
    const project = pickNewChatProject(projects, sidebarOpen
      ? { openProjectId: getOpenSidebarProject(), selectedProjectId: selectedProject?.projectId }
      : {});
    if (project) {
      handleNewSession(project);
    } else {
      // Разговоров ещё не было — выбрать проект можно только в списке.
      setSidebarOpen(true);
    }
  }, [handleNewSession, projects, selectedProject?.projectId, setSidebarOpen, sidebarOpen]);

  const handleBarSettings = useCallback(() => {
    openSettings(settingsTabForAttention(plannerAttention.length));
  }, [openSettings, plannerAttention.length]);

  const openSettingsDefault = useCallback(() => openSettings(), [openSettings]);

  // «Ждут тебя»: server-side session statuses → sidebar dots, tab «(N)»,
  // app-icon badge; the session on screen is marked seen.
  useAttentionSync(selectedSession?.id ?? sessionId ?? null);

  // Settings (incl. mod switches) saved on another device show up here too.
  useUiPreferencesSync();

  // «Доска целей»: one board per account, kept in step across devices.
  useGoalsBoardSync();

  // Messages queued in this browser before the queue moved to the server go
  // over once, here (never per chat view, so the second chat does nothing).
  useEffect(() => {
    void runLocalQueueMigration();
  }, []);

  const refreshRunningSessions = useCallback(async () => {
    try {
      const response = await api.runningSessions();
      if (!response.ok) {
        return;
      }

      const payload = (await response.json()) as RunningSessionsApiPayload;
      const sessions = Array.isArray(payload.data?.sessions) ? payload.data.sessions : [];

      syncProcessingSessions(
        sessions
          .map((session) => {
            if (typeof session.sessionId !== 'string' || !session.sessionId) {
              return null;
            }

            return {
              sessionId: session.sessionId,
              startedAt: parseStartedAt(session.startedAt),
              statusText: typeof session.statusText === 'string' ? session.statusText : undefined,
              canInterrupt: typeof session.canInterrupt === 'boolean' ? session.canInterrupt : undefined,
            };
          })
          .filter((session): session is NonNullable<typeof session> => Boolean(session)),
      );
    } catch (error) {
      console.error('[AppContent] Failed to sync running sessions:', error);
    }
  }, [syncProcessingSessions]);

  useEffect(() => {
    void refreshRunningSessions();
  }, [refreshRunningSessions]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      void refreshRunningSessions();
    }, 5000);

    return () => window.clearInterval(interval);
  }, [refreshRunningSessions]);

  usePaletteOpsRegister({
    openSettings,
    refreshProjects: refreshProjectsSilently,
  });

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return undefined;
    }

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const message = event.data;
      if (!message || message.type !== 'notification:navigate') {
        return;
      }

      if (typeof message.provider === 'string' && message.provider.trim()) {
        localStorage.setItem('selected-provider', message.provider);
      }

      setActiveTab('chat');
      setSidebarOpen(false);
      void refreshProjectsSilently();

      if (typeof message.sessionId === 'string' && message.sessionId) {
        navigateToSession(message.sessionId);
        return;
      }

      if (typeof message.urlPath === 'string' && message.urlPath.startsWith('/session/')) {
        const replace = shouldReplaceInSessionNavigation({
          currentSessionId: sessionId,
          currentLocationState: location.state,
          hasPriorEntry: hasPriorHistoryEntry(),
        });
        navigate(message.urlPath, { replace });
        return;
      }

      // No resolvable session id in the payload. Never yank the user off a
      // session they're already viewing onto the empty New Session screen —
      // that's the "idle redirect" bug. Only fall back to the root when we
      // aren't already on a session route.
      if (!window.location.pathname.startsWith('/session/')) {
        navigate('/');
      }
    };

    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);

    return () => {
      navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, [location.state, navigate, navigateToSession, refreshProjectsSilently, sessionId, setActiveTab, setSidebarOpen]);

  // Pending tool permissions are recovered through the `chat.subscribe` flow:
  // the `chat_subscribed` ack carries them on session open and on reconnect,
  // so no separate permission-recovery message is needed here.

  // Keep the app shell glued to the visible part of the screen while the
  // on-screen keyboard is up. On Chrome for Android the layout viewport itself
  // shrinks, so inset-0 already follows. Every iOS browser (Safari, and Chrome
  // too — Apple only allows the WebKit engine) instead keeps the page at full
  // height, overlays the keyboard AND scrolls the visible window down so the
  // focused field clears it. Tracking only the height loss therefore fixes the
  // bottom edge but not the top: the shell keeps its origin at the layout
  // viewport, so its top slides off-screen and an equally tall dead strip is
  // left above the keyboard. We publish both the height loss and the shift,
  // and `.app-shell` (index.css) positions itself against the visible window.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;

    const root = document.documentElement;
    let frame = 0;

    const apply = () => {
      frame = 0;
      const { offset, height } = computeKeyboardInsets(window.innerHeight, vv.height, vv.offsetTop);

      root.style.setProperty('--keyboard-offset', `${offset}px`);
      root.style.setProperty('--keyboard-height', `${height}px`);
      // Клавиатура открыта — панели ввода не нужен нижний отступ под скругление
      // экрана (см. --composer-bottom-gap в index.css).
      root.classList.toggle('keyboard-open', offset + height > 0);
    };

    // Both events fire in bursts while the keyboard animates; coalesce them
    // into one write per frame so the shell follows it smoothly.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };

    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    apply();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      root.style.removeProperty('--keyboard-offset');
      root.style.removeProperty('--keyboard-height');
      root.classList.remove('keyboard-open');
    };
  }, []);

  // «Светлая Claude» — как claude.ai: там фон статичный, без картинки,
  // поэтому для неё фон-компонент не рендерим вообще (кроме своей
  // загруженной картинки). Какой фон у остальных тем — видео, фото
  // варианта или ничего — решает сам ThemeBackground.
  const themeBackground = (theme !== 'claudeLight' || customBackgroundUrl) ? (
    <ThemeBackground
      theme={theme}
      enabled={shaderEnabled}
      variant={playingVariant}
      customUrl={customBackgroundUrl}
      onVideoEnded={liveWallpaperAuto ? cycleLiveWallpaper : undefined}
      contained={!isMobile}
    />
  ) : null;

  const homeBoardNode = isDesktopBoard ? (
    <HomeBoardView
      projects={projects}
      rows={recentFeed.rows}
      dismissedRows={recentFeed.dismissedRows}
      archivedSessions={archivedSessions}
      archivedSessionsLoading={archivedSessionsLoading}
      excludedProjectIds={recentFeed.excludedProjectIds}
      config={effectiveHomeBoardConfig}
      filter={boardFilter}
      query={boardQuery}
      undo={recentFeed.undo}
      layoutUndo={homeBoard.layoutUndo}
      restoring={recentFeed.restoring}
      onFilterChange={setBoardFilter}
      onQueryChange={setBoardQuery}
      onDensityChange={homeBoard.setDensity}
      onShowPreviewChange={homeBoard.setShowPreview}
      onLayoutModeChange={homeBoard.setLayoutMode}
      onCardRectChange={homeBoard.setCardRect}
      onResetCardRect={homeBoard.resetCardRect}
      onBringCardToFront={homeBoard.bringCardToFront}
      onResetAllLayout={homeBoard.resetAllCardRects}
      onUndoLayoutReset={homeBoard.restoreLayoutUndo}
      onTogglePinProject={homeBoard.togglePinProject}
      onTogglePinSession={handleTogglePinSession}
      onReorderProjects={homeBoard.reorderProjects}
      onReorderSessions={homeBoard.reorderSessions}
      onResetOrder={homeBoard.resetProjectOrder}
      onOpenSession={handleOpenBoardRow}
      onCloseChat={handleArchiveBoardSession}
      onRenameSession={handleRenameBoardSession}
      onArchiveSession={handleArchiveBoardSession}
      onRestoreArchivedSession={handleRestoreBoardArchivedSession}
      onOpenArchivedSession={handleOpenBoardArchivedSession}
      onRestoreDismissed={recentFeed.restoreDismissed}
      onToggleExcludeProject={recentFeed.toggleExcludeProject}
      onResetFeed={recentFeed.resetFeed}
      onUndo={recentFeed.restoreLast}
      onProjectSelect={handleProjectSelect}
      onNewSession={handleNewSession}
      onToggleStarProject={handleToggleStar}
      onShowSettings={openSettingsDefault}
    />
  ) : isMobileBoard ? (
    <MobileHomeBoardView
      projects={projects}
      rows={recentFeed.rows}
      dismissedRows={recentFeed.dismissedRows}
      excludedProjectIds={recentFeed.excludedProjectIds}
      config={effectiveHomeBoardConfig}
      filter={boardFilter}
      query={navQuery}
      undo={recentFeed.undo}
      restoring={recentFeed.restoring}
      onFilterChange={setBoardFilter}
      onTogglePinProject={homeBoard.togglePinProject}
      onTogglePinSession={handleTogglePinSession}
      onOpenSession={handleOpenBoardRow}
      onCloseChat={handleArchiveBoardSession}
      onResetFeed={recentFeed.resetFeed}
      onUndo={recentFeed.restoreLast}
      onNewSession={handleNewSession}
      onToggleExcludeProject={recentFeed.toggleExcludeProject}
      onRenameSession={handleRenameBoardSession}
      onArchiveSession={handleArchiveBoardSession}
      onToggleStarProject={handleToggleStar}
      onOpenPulse={showMobilePulse ? () => setMobilePulseOpen(true) : undefined}
    />
  ) : undefined;

  return (
    <SidebarAutoHideContext.Provider value={sidebarAutoHide.control}>
    <div className="app-shell fixed inset-0 flex">
      {isMobile && themeBackground}
      {!isMobile && sidebarAutoHide.active ? (
        <>
          {/* Автоскрытие: панель всегда в DOM и выезжает поверх чата
              transform'ом — колонка чата не перестраивается. Полоска у
              левого края окна выдвигает её. */}
          <div
            aria-hidden="true"
            className="sidebar-edge-trigger absolute inset-y-0 left-0 z-30 w-1"
            {...sidebarAutoHide.edgeProps}
          />
          <div
            {...sidebarAutoHide.panelProps}
            className={`app-sidebar app-sidebar--peek absolute inset-y-0 left-0 z-40 h-full border-r border-border/50${sidebarAutoHide.open ? ' is-open' : ''}`}
          >
            <Sidebar {...sidebarSharedProps} onGoHome={goHome} />
          </div>
        </>
      ) : !isMobile ? (
        <div className="app-sidebar relative z-10 h-full flex-shrink-0 border-r border-border/50">
          <Sidebar {...sidebarSharedProps} onGoHome={goHome} />
        </div>
      ) : (
        <div
          className={`fixed inset-0 z-50 flex transition-all duration-150 ease-out ${sidebarOpen ? 'visible opacity-100' : 'invisible opacity-0'
            }`}
        >
          {/* Затемнение за шторкой — цвет затемнения темы, а не её фон: в
              светлой теме фон осветлял экран под шторкой вместо того, чтобы
              его затемнить. */}
          <button
            className="glass-scrim fixed inset-0 transition-opacity duration-150 ease-out"
            onClick={(event) => {
              event.stopPropagation();
              setSidebarOpen(false);
            }}
            onTouchStart={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setSidebarOpen(false);
            }}
            aria-label={t('versionUpdate.ariaLabels.closeSidebar')}
          />
          {/* Шторка лежит поверх «Домой»: плотный лист (.glass-dense), чтобы
              значки под ней не читались и там, где размытия нет. На телефоне —
              во весь экран (29.11, Дима: названия чатов не читались). */}
          <div
            className={`app-sidebar glass-sheet glass-dense relative h-full w-full transform border-y-0 border-l-0 transition-transform duration-150 ease-out motion-reduce:transition-none sm:w-80 sm:max-w-sm ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'
              }`}
            onClick={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
          >
            <Sidebar
              {...sidebarSharedProps}
              onGoHome={goHome}
              searchFilter={navQuery}
              onSearchFilterChange={setNavQuery}
            />
          </div>
        </div>
      )}

      <div
        className="relative z-10 flex min-w-0 flex-1 flex-col"
        {...(sidebarAutoHide.active ? sidebarAutoHide.columnProps : {})}
      >
        {/* На компьютере фон вписан в углы области чата: колонка тянется при
            перетаскивании края панели — и фон вместе с ней. Панель слева стоит
            на материале темы и сквозь неё ничего не просвечивает (29.11). */}
        {!isMobile && themeBackground}
        {/* Кнопка смены обоев стоит на своих 96 px от низа — но от верха нижней
            панели, а не от края экрана: нулевая опора поднимается на высоту
            панели и сама нажатий не перехватывает. */}
        <div className="absolute bottom-[var(--bottom-bar-space)] left-0 z-20 h-0 w-0">
          <LiveWallpaperCycleButton />
        </div>
        <MainContent
          selectedProject={selectedProject}
          selectedSession={selectedSession}
          projects={projects}
          onProjectSelect={handleProjectSelect}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          ws={ws}
          sendMessage={sendMessage}
          isMobile={isMobile}
          onMenuClick={() => setSidebarOpen(true)}
          isLoading={isLoadingProjects}
          onInputFocusChange={setIsInputFocused}
          onSessionProcessing={markSessionProcessing}
          onSessionIdle={markSessionIdle}
          processingSessions={processingSessions}
          onNavigateToSession={navigateToSession}
          onSessionEstablished={(targetSessionId, context) =>
            registerOptimisticSession({ sessionId: targetSessionId, ...context })
          }
          onShowSettings={openSettings}
          onGoHome={goHome}
          onToggleStarProject={handleToggleStar}
          externalMessageUpdate={externalMessageUpdate}
          newSessionTrigger={newSessionTrigger}
          onStartNewChat={handleNewSession}
          navQuery={isMobile ? navQuery : undefined}
          navSearchActive={isMobile && navSearchOpen}
          desktopHomeBoard={homeBoardNode}
          showComposerHomeButton={isDesktopBoard}
        />
      </div>

      {isDesktopBoard && isHome && (
        <QuickSettingsPanel showAutoRelay={false} />
      )}

      {showDesktopPulse && (
        <PulsePanel
          width={homeBoard.config.pulseWidth}
          rows={recentFeed.rows}
          pinnedSessionIds={mergedPinnedSessionIds}
          pinnedRows={pinnedBoardRows}
          activeFilter={boardFilter}
          onWidthChange={homeBoard.setPulseWidth}
          onFilterClick={handlePulseFilterClick}
          onOpenSession={handleOpenBoardRow}
          onOpenSessionId={handleOpenSessionId}
          onTogglePinSession={handleTogglePinSession}
          onRenameSession={handleRenameBoardSession}
          onArchiveSession={handleArchiveBoardSession}
        />
      )}

      {showMobilePulse && (
        <MobilePulseSheet
          open={mobilePulseOpen}
          rows={recentFeed.rows}
          pinnedSessionIds={mergedPinnedSessionIds}
          pinnedRows={pinnedBoardRows}
          activeFilter={boardFilter}
          onClose={() => setMobilePulseOpen(false)}
          onFilterClick={handlePulseFilterClick}
          onOpenSession={handleOpenBoardRow}
          onOpenSessionId={handleOpenSessionId}
          onTogglePinSession={handleTogglePinSession}
        />
      )}

      <BottomBar
        isMobile={isMobile}
        isHome={isHome}
        drawerOpen={sidebarOpen}
        query={navQuery}
        onQueryChange={setNavQuery}
        searchOpen={navSearchOpen}
        onSearchOpenChange={setNavSearchOpen}
        attentionCount={plannerAttention.length}
        onGoHome={handleBarHome}
        onOpenProjects={handleBarProjects}
        onNewChat={handleBarNewChat}
        onOpenSettings={handleBarSettings}
      />

      {/* Экраны «Инструментов»: открываются ссылкой, уведомлением и кнопками
          из любого места, в том числе при свёрнутой шторке. */}
      <ToolPanelsHost onOpenSettings={openSettingsDefault} />

      <SessionIdeasReviewHost onOpenSession={(targetSessionId) => navigateToSession(targetSessionId)} />

      <ClientUpdateBanner />
      <ActionStatusToast />

      <CommandPalette
        selectedProject={selectedProject}
        onStartNewChat={handleNewSession}
        onOpenSettings={openSettings}
        onShowTab={setActiveTab}
      />
    </div>
    </SidebarAutoHideContext.Provider>
  );
}

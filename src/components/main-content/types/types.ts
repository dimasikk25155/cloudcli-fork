import type { Dispatch, ReactNode, SetStateAction } from 'react';

import type { AppTab, Project, ProjectSession } from '../../../types/app';
import type {
  MarkSessionIdle,
  MarkSessionProcessing,
  SessionActivityMap,
} from '../../../hooks/useSessionProtection';
import type { SessionEstablishedContext, SessionNavigationOptions } from '../../chat/types/types';
import type { SettingsMainTab } from '../../settings/types/types';

export type MainContentProps = {
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  projects?: Project[];
  onProjectSelect?: (project: Project) => void;
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  isMobile: boolean;
  onMenuClick: () => void;
  isLoading: boolean;
  onInputFocusChange: (focused: boolean) => void;
  onSessionProcessing: MarkSessionProcessing;
  onSessionIdle: MarkSessionIdle;
  processingSessions: SessionActivityMap;
  onNavigateToSession: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings: (tab?: SettingsMainTab) => void;
  onGoHome?: () => void;
  onToggleStarProject?: (projectId: string) => void;
  externalMessageUpdate: number;
  newSessionTrigger: number;
  /** Starts a brand-new chat in the current project (same path as the sidebar button). */
  onStartNewChat?: (project: Project) => void;
  /** Phone: the bottom bar's search query, handed to Home as is. */
  navQuery?: string;
  /** Phone: the bottom bar's search field is open. */
  navSearchActive?: boolean;
  /** Desktop Command Board rendered on Home instead of HomeLauncher. */
  desktopHomeBoard?: ReactNode;
  /** Show the «← Домой» button next to the chat composer (desktop Command Board). */
  showComposerHomeButton?: boolean;
  /** Toggle button for the right-side Pulse panel in the chat header. */
  pulseToggle?: ReactNode;
};

export type MainContentHeaderProps = {
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  selectedProject: Project;
  selectedSession: ProjectSession | null;
  shouldShowBrowserTab: boolean;
  shouldShowAutopilotTab: boolean;
  isMobile: boolean;
  onMenuClick: () => void;
  onGoHome?: () => void;
  /** «Рабочий стол» switch, shown on the chat tab (mod `modWorkbench`). */
  workbenchToggle?: ReactNode;
  /** Workbench on: no tab switcher in the header, the chat is the only main view. */
  workbenchOn?: boolean;
  /** Toggle button for the right-side Pulse panel. */
  pulseToggle?: ReactNode;
};

export type MainContentStateViewProps = {
  mode: 'loading' | 'empty';
  isMobile: boolean;
  onMenuClick: () => void;
  projects?: Project[];
  onProjectSelect?: (project: Project) => void;
  onShowSettings?: (tab?: SettingsMainTab) => void;
  onToggleStarProject?: (projectId: string) => void;
  /** Open a chat by id — the status bar on Home («Диалоги»). */
  onNavigateToSession?: (sessionId: string) => void;
  /** Phone: the bottom bar's search query and whether its field is open. */
  navQuery?: string;
  navSearchActive?: boolean;
  /** Desktop Command Board rendered instead of HomeLauncher when provided. */
  desktopHomeBoard?: ReactNode;
};

export type MobileMenuButtonProps = {
  onMenuClick: () => void;
  compact?: boolean;
};

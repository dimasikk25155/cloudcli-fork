import type { Project, ProjectSession, LLMProvider } from '../../../types/app';
import type {
  MarkSessionIdle,
  MarkSessionProcessing,
  SessionActivityMap,
} from '../../../hooks/useSessionProtection';

export type Provider = LLMProvider;

/**
 * Three backend modes: ask (default), never ask (bypassPermissions) and
 * read-only (plan). See PROVIDER_CAPABILITIES in
 * server/modules/providers/services/provider-capabilities.service.ts.
 *
 * `planBypass` is a fourth, UI-only mode: it runs as `plan` on the wire and the
 * client approves the plan (and everything after it) by itself — see
 * ../utils/autoPlanMode.
 */
export type PermissionMode = 'default' | 'bypassPermissions' | 'plan' | 'planBypass';

/**
 * How much the agent checks in while it works — a different axis from
 * PermissionMode, which only decides whether a tool call needs an OK.
 * Mirrors WORK_MODES in server/shared/work-mode.ts.
 */
export type WorkMode = 'autopilot' | 'checkpoints' | 'interrogate' | 'build';

export const WORK_MODES: WorkMode[] = ['autopilot', 'checkpoints', 'interrogate', 'build'];

export interface ChatImage {
  /** Inline data URL (Claude history stores attachments as base64). */
  data?: string;
  /** Project-relative path under `.cloudcli/assets` served via the files API. */
  path?: string;
  name?: string;
  mimeType?: string;
}

export interface ToolResult {
  content?: unknown;
  isError?: boolean;
  timestamp?: string | number | Date;
  toolUseResult?: unknown;
  [key: string]: unknown;
}

export interface SubagentChildTool {
  toolId: string;
  toolName: string;
  toolInput: unknown;
  toolResult?: ToolResult | null;
  timestamp: Date;
}

export interface ChatMessage {
  completionDurationMs?: number;
  thinkingDurationMs?: number;
  type: string;
  content?: string;
  displayText?: string;
  timestamp: string | number | Date;
  images?: ChatImage[];
  reasoning?: string;
  isThinking?: boolean;
  isStreaming?: boolean;
  isInteractivePrompt?: boolean;
  isToolUse?: boolean;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  toolId?: string;
  toolCallId?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  isSubagentContainer?: boolean;
  subagentState?: SubagentState;
  [key: string]: unknown;
}

export interface SubagentUsage {
  toolUses?: number;
  durationMs?: number;
  totalTokens?: number;
}

export interface SubagentState {
  childTools: SubagentChildTool[];
  currentToolIndex: number;
  /** The subagent is back: its result (sync) or its task notification (async) arrived. */
  isComplete: boolean;
  /** Launched in the background: the tool result only says «started». */
  isAsync?: boolean;
  /** How it ended, when known: completed | failed | stopped. */
  status?: string;
  /** Model the subagent runs on (resolved by the CLI, else requested). */
  model?: string;
  /** Epoch ms. */
  startedAt?: number;
  finishedAt?: number;
  usage?: SubagentUsage;
}

export interface ClaudeSettings {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
  projectSortOrder: string;
  lastUpdated?: string;
  [key: string]: unknown;
}

export interface ClaudePermissionSuggestion {
  toolName: string;
  entry: string;
  isAllowed: boolean;
}

export interface PermissionGrantResult {
  success: boolean;
  alreadyAllowed?: boolean;
  updatedSettings?: ClaudeSettings;
}

export interface PendingPermissionRequest {
  requestId: string;
  toolName: string;
  input?: unknown;
  context?: unknown;
  sessionId?: string | null;
  receivedAt?: Date;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface Question {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

export type SessionNavigationOptions = {
  replace?: boolean;
};

export type SessionEstablishedContext = {
  provider: LLMProvider;
  project: Project;
  summary?: string | null;
};

/**
 * A chat rendered inside a canvas tab («Второй чат», «Побочный чат») next to
 * the main one. It does only its own chat: no page-wide sounds, title marks,
 * connection watchdog, global engine choice or route changes.
 */
export type ChatEmbedding = {
  /** Session of the canvas this tab lives on — `/btw`, `/advisor` open their tabs there. */
  hostSessionId: string | null;
  /** Instead of navigating: point this tab at another chat (relay, thread, child). */
  onRetarget: (sessionId: string) => void;
  /** The tab is the visible one and the canvas is on screen. */
  isVisible: boolean;
};

export interface ChatInterfaceProps {
  /** Set for a chat inside a canvas tab; absent — the main chat, unchanged. */
  embedded?: ChatEmbedding;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  onFileOpen?: (filePath: string, diffInfo?: any) => void;
  onInputFocusChange?: (focused: boolean) => void;
  onSessionProcessing?: MarkSessionProcessing;
  onSessionIdle?: MarkSessionIdle;
  processingSessions?: SessionActivityMap;
  onNavigateToSession?: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings?: () => void;
  showRawParameters?: boolean;
  showThinking?: boolean;
  sendByCtrlEnter?: boolean;
  sendByDoubleEnter?: boolean;
  externalMessageUpdate?: number;
  newSessionTrigger?: number;
  /**
   * Opens a fresh chat in the same project. Used when the model picker is asked
   * for a model belonging to another engine while a session is already running:
   * a session belongs to one CLI, so the switch has to happen in a new chat.
   */
  onStartNewChat?: () => void;
  /** Return to Home screen (Command Board). */
  onGoHome?: () => void;
  /** Show the desktop «← Домой» button next to the composer. */
  showComposerHomeButton?: boolean;
  onTaskClick?: (...args: unknown[]) => void;
  onShowAllTasks?: (() => void) | null;
}

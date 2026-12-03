import { displayChatTitle } from '../../../../shared/relay-rules';
import type { LLMProvider, Project, ProjectSession } from '../../../types/app';
import type { AttentionItem, AttentionState } from '../../attention/types';
import { knownProvider } from '../../attention/utils/provider';

/** Sidebar tabs: folders («Проекты») or the flat list of chats of all projects («Недавние»). */
export type SidebarView = 'projects' | 'recent';
export const SIDEBAR_VIEW_STORAGE_KEY = 'neo3-sidebar-view';
export const RECENT_CHATS_PAGE_SIZE = 50;

export type RecentChatRow = {
  sessionId: string;
  projectId: string;
  projectName: string;
  /** Chat title; '' = unnamed (the view shows «Новая сессия»). */
  title: string;
  provider: LLMProvider | null;
  state: AttentionState;
  unread: boolean;
  /** ms; the order key — the later of the status change and Dima's last prompt. */
  activityAt: number;
  project: Project | null;
  /** The status record, for the status dot. */
  item: AttentionItem;
};

const toMs = (value: unknown): number => {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Order key of a chat: max(status change = agent answered/asked, last prompt =
 * Dima asked). `lastActivity` (file mtime) is not used: a live CLI process
 * touches the file and would shuffle the list.
 */
export function recentActivityAt(item: AttentionItem, session?: ProjectSession | null): number {
  return Math.max(toMs(item.updatedAt), toMs(session?.lastPromptAt));
}

/**
 * Rows of the «Недавние» tab: one per status item, newest first. Nothing is
 * dropped by age or state — a finished chat stays until it is closed with ✕.
 */
export function buildRecentChats(input: {
  items: readonly AttentionItem[];
  projects: readonly Project[];
  closedIds?: ReadonlySet<string>;
  keepId?: string | null;
  query?: string;
}): RecentChatRow[] {
  const { items, projects, closedIds, keepId } = input;
  const query = (input.query ?? '').trim().toLowerCase();

  const projectById = new Map<string, Project>();
  const sessionById = new Map<string, ProjectSession>();
  for (const project of projects) {
    projectById.set(project.projectId, project);
    for (const session of project.sessions ?? []) {
      sessionById.set(String(session.id), session);
    }
  }

  const rows: RecentChatRow[] = [];
  for (const item of items) {
    const id = item.sessionId;
    if (closedIds?.has(id)) continue;
    const session = sessionById.get(id) ?? null;
    if (id !== keepId && session?.links) {
      const hasLiveRelayChild = session.links.children.some(
        (child) => child.relation === 'relay' && !child.isArchived,
      );
      if (hasLiveRelayChild || session.links.parent?.relation === 'thread') continue;
    }
    const project = projectById.get(item.projectId) ?? null;
    const projectName = project?.displayName || item.projectName || '';
    const title = displayChatTitle(session?.summary || session?.name || item.title || '');
    if (query && !projectName.toLowerCase().includes(query) && !title.toLowerCase().includes(query)) {
      continue;
    }
    rows.push({
      sessionId: id,
      projectId: item.projectId,
      projectName,
      title,
      provider: knownProvider(item.provider),
      state: item.state,
      unread: item.unread,
      activityAt: recentActivityAt(item, session),
      project,
      item,
    });
  }

  rows.sort((a, b) => b.activityAt - a.activityAt || a.sessionId.localeCompare(b.sessionId));
  return rows;
}

export function isSidebarView(value: unknown): value is SidebarView {
  return value === 'projects' || value === 'recent';
}

export function readSidebarView(): SidebarView {
  try {
    const saved = window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY);
    return isSidebarView(saved) ? saved : 'projects';
  } catch {
    return 'projects';
  }
}

export function writeSidebarView(view: SidebarView): void {
  try {
    window.localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, view);
  } catch {
    // Private mode / full storage: the tab still applies until reload.
  }
}

/** How long an archive/restore error stays on screen. */
export const RECENT_ERROR_MS = 6_000;

export type RecentCloseState = {
  /** Closed with ✕ and not yet gone from the server list (the archive is not confirmed). */
  closedIds: ReadonlySet<string>;
  /** The «Чат в архиве · Вернуть» bar (6 s); null = hidden. */
  undo: { sessionId: string; title: string } | null;
  /** «Вернуть» request in flight for this id; a second tap does nothing. */
  restoring: string | null;
  /** 'archive' = the server refused to archive; 'restore' = to bring it back. */
  error: 'archive' | 'restore' | null;
};

export type RecentCloseAction =
  | { type: 'close'; sessionId: string; title: string }
  | { type: 'closeFailed'; sessionId: string }
  | { type: 'restoreStarted'; sessionId: string }
  | { type: 'restoreFailed'; sessionId: string }
  | { type: 'restored'; sessionId: string }
  | { type: 'undoExpired'; sessionId: string }
  /** The ids the server lists now: a closed id missing there is archived — forget it. */
  | { type: 'sync'; presentIds: ReadonlySet<string> }
  | { type: 'clearError' };

export const RECENT_CLOSE_INITIAL: RecentCloseState = {
  closedIds: new Set(),
  undo: null,
  restoring: null,
  error: null,
};

const without = (ids: ReadonlySet<string>, id: string): Set<string> => {
  const next = new Set(ids);
  next.delete(id);
  return next;
};

/** «Вернуть» does something only while the bar is up and no request runs. */
export function canRestore(state: RecentCloseState): boolean {
  return state.undo !== null && state.restoring === null;
}

/**
 * ✕ hides the row at once; a failed archive brings it back with an error;
 * «Вернуть» brings it back. A closed id is forgotten as soon as the server
 * stops listing the chat, so a chat restored any other way (the «Архив» tab)
 * shows up again.
 */
export function recentCloseReducer(state: RecentCloseState, action: RecentCloseAction): RecentCloseState {
  switch (action.type) {
    case 'close':
      return {
        closedIds: new Set(state.closedIds).add(action.sessionId),
        undo: { sessionId: action.sessionId, title: action.title },
        restoring: null,
        error: null,
      };
    case 'closeFailed':
      return {
        ...state,
        closedIds: without(state.closedIds, action.sessionId),
        undo: state.undo?.sessionId === action.sessionId ? null : state.undo,
        error: 'archive',
      };
    case 'restoreStarted':
      if (!canRestore(state) || state.undo?.sessionId !== action.sessionId) return state;
      return { ...state, restoring: action.sessionId, error: null };
    case 'restoreFailed':
      return {
        ...state,
        undo: state.undo?.sessionId === action.sessionId ? null : state.undo,
        restoring: state.restoring === action.sessionId ? null : state.restoring,
        error: 'restore',
      };
    case 'restored':
      return {
        closedIds: without(state.closedIds, action.sessionId),
        undo: state.undo?.sessionId === action.sessionId ? null : state.undo,
        restoring: state.restoring === action.sessionId ? null : state.restoring,
        error: null,
      };
    case 'undoExpired':
      // A request in flight keeps its bar until it answers.
      return state.undo?.sessionId === action.sessionId && state.restoring !== action.sessionId
        ? { ...state, undo: null }
        : state;
    case 'sync': {
      const gone = [...state.closedIds].filter((id) => !action.presentIds.has(id));
      if (gone.length === 0) return state;
      const closedIds = new Set(state.closedIds);
      gone.forEach((id) => closedIds.delete(id));
      return { ...state, closedIds };
    }
    case 'clearError':
      return state.error ? { ...state, error: null } : state;
    default:
      return state;
  }
}

/** What «Недавние» reads from the status store. */
export type RecentStoreSnapshot = { items: readonly AttentionItem[]; loaded: boolean };

type RecentStoreLike<S extends RecentStoreSnapshot> = {
  getSnapshot: () => S;
  subscribe: (listener: () => void) => () => void;
};

const IDLE_SNAPSHOT: RecentStoreSnapshot = Object.freeze({ items: Object.freeze([]) as readonly AttentionItem[], loaded: true });
const noopUnsubscribe = () => undefined;
const idleSource = {
  getSnapshot: (): RecentStoreSnapshot => IDLE_SNAPSHOT,
  subscribe: (): (() => void) => noopUnsubscribe,
};

/**
 * `useSyncExternalStore` arguments for the status store: off (the «Проекты»
 * tab) it neither subscribes nor changes its snapshot, so status changes do
 * not re-render the sidebar.
 */
export function recentStoreSource<S extends RecentStoreSnapshot>(
  store: RecentStoreLike<S>,
  enabled: boolean,
): { getSnapshot: () => RecentStoreSnapshot; subscribe: (listener: () => void) => () => void } {
  if (!enabled) return idleSource;
  return {
    getSnapshot: () => store.getSnapshot(),
    subscribe: (listener) => store.subscribe(listener),
  };
}

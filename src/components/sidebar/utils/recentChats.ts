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

export type RecentCloseState = {
  closedIds: ReadonlySet<string>;
  /** The «Чат в архиве · Вернуть» bar (6 s); null = hidden. */
  undo: { sessionId: string; title: string } | null;
  /** 'archive' = the server refused to archive. */
  error: 'archive' | null;
};

export type RecentCloseAction =
  | { type: 'close'; sessionId: string; title: string }
  | { type: 'closeFailed'; sessionId: string }
  | { type: 'restored'; sessionId: string }
  | { type: 'undoExpired'; sessionId: string }
  | { type: 'clearError' };

export const RECENT_CLOSE_INITIAL: RecentCloseState = { closedIds: new Set(), undo: null, error: null };

const without = (ids: ReadonlySet<string>, id: string): Set<string> => {
  const next = new Set(ids);
  next.delete(id);
  return next;
};

/** ✕ hides the row at once; a failed archive brings it back with an error; «Вернуть» brings it back. */
export function recentCloseReducer(state: RecentCloseState, action: RecentCloseAction): RecentCloseState {
  switch (action.type) {
    case 'close':
      return {
        closedIds: new Set(state.closedIds).add(action.sessionId),
        undo: { sessionId: action.sessionId, title: action.title },
        error: null,
      };
    case 'closeFailed':
      return {
        closedIds: without(state.closedIds, action.sessionId),
        undo: state.undo?.sessionId === action.sessionId ? null : state.undo,
        error: 'archive',
      };
    case 'restored':
      return {
        closedIds: without(state.closedIds, action.sessionId),
        undo: state.undo?.sessionId === action.sessionId ? null : state.undo,
        error: null,
      };
    case 'undoExpired':
      return state.undo?.sessionId === action.sessionId ? { ...state, undo: null } : state;
    case 'clearError':
      return state.error ? { ...state, error: null } : state;
    default:
      return state;
  }
}

import { displayChatTitle } from '../../../../shared/relay-rules';
import type { LLMProvider, Project, ProjectSession } from '../../../types/app';
import type { AttentionItem, AttentionState } from '../../attention/types';
import { knownProvider } from '../../attention/utils/provider';

import { isStaleTimestamp } from './staleSessions';

/** Sidebar tabs: folders («Проекты») or the flat list of chats of all projects («Все сессии»). */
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

type RecentBuildMaps = {
  projectById: Map<string, Project>;
  sessionById: Map<string, ProjectSession>;
};

function buildLookupMaps(projects: readonly Project[]): RecentBuildMaps {
  const projectById = new Map<string, Project>();
  const sessionById = new Map<string, ProjectSession>();
  for (const project of projects) {
    projectById.set(project.projectId, project);
    for (const session of project.sessions ?? []) {
      sessionById.set(String(session.id), session);
    }
  }
  return { projectById, sessionById };
}

function buildRowFromItem(
  item: AttentionItem,
  maps: RecentBuildMaps,
  keepId?: string | null,
  query?: string,
): RecentChatRow | null {
  const id = item.sessionId;
  const session = maps.sessionById.get(id) ?? null;
  if (id !== keepId && session?.links) {
    const hasLiveRelayChild = session.links.children.some(
      (child) => child.relation === 'relay' && !child.isArchived,
    );
    if (hasLiveRelayChild || session.links.parent?.relation === 'thread') return null;
  }
  const project = maps.projectById.get(item.projectId) ?? null;
  const projectName = project?.displayName || item.projectName || '';
  const title = displayChatTitle(session?.summary || session?.name || item.title || '');
  if (query && !projectName.toLowerCase().includes(query) && !title.toLowerCase().includes(query)) {
    return null;
  }
  return {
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
  };
}

/** Highest `recentActivityAt` timestamp across all attention items (0 if empty). */
export function maxRecentActivityAt(
  items: readonly AttentionItem[],
  projects: readonly Project[],
): number {
  const { sessionById } = buildLookupMaps(projects);
  let max = 0;
  for (const item of items) {
    const at = recentActivityAt(item, sessionById.get(item.sessionId) ?? null);
    if (at > max) max = at;
  }
  return max;
}

/**
 * Rows of the «Все сессии» tab: one per status item, newest first. Supports
 * zero-baseline cutoff (`sinceAt`), project exclusions, and tab-local dismiss.
 */
export function buildRecentChats(input: {
  items: readonly AttentionItem[];
  projects: readonly Project[];
  closedIds?: ReadonlySet<string>;
  keepId?: string | null;
  keepIds?: ReadonlySet<string>;
  query?: string;
  sinceAt?: number;
  maxAgeMs?: number;
  nowMs?: number;
  excludedProjectIds?: ReadonlySet<string>;
  dismissed?: Readonly<Record<string, number>>;
}): RecentChatRow[] {
  const {
    items,
    projects,
    closedIds,
    keepId,
    keepIds,
    sinceAt = 0,
    maxAgeMs = 0,
    nowMs = Date.now(),
    excludedProjectIds,
    dismissed,
  } = input;
  const query = (input.query ?? '').trim().toLowerCase();
  const maps = buildLookupMaps(projects);

  const rows: RecentChatRow[] = [];
  for (const item of items) {
    const id = item.sessionId;
    if (closedIds?.has(id)) continue;
    if (excludedProjectIds?.has(item.projectId)) continue;
    const row = buildRowFromItem(item, maps, keepId, query);
    if (!row) continue;
    if (sinceAt > 0 && row.activityAt <= sinceAt) continue;
    const isKept = id === keepId || Boolean(keepIds?.has(id)) || row.state === 'working';
    if (maxAgeMs > 0 && !isKept && isStaleTimestamp(row.activityAt, nowMs, maxAgeMs)) {
      continue;
    }
    const dismissedAt = dismissed?.[id];
    if (typeof dismissedAt === 'number' && row.activityAt <= dismissedAt) continue;
    rows.push(row);
  }

  rows.sort((a, b) => b.activityAt - a.activityAt || a.sessionId.localeCompare(b.sessionId));
  return rows;
}

/**
 * Computes a `sinceAt` cutoff that exposes the newest `limit` visible chats
 * (after applying project exclusions and relay/thread hiding).
 * Returns 0 when there are at most `limit` chats (show all of them).
 */
export function recentBaselineForTopN(input: {
  items: readonly AttentionItem[];
  projects: readonly Project[];
  excludedProjectIds?: ReadonlySet<string>;
  keepId?: string | null;
  limit: number;
}): number {
  const safeLimit = Math.max(0, Math.floor(input.limit));
  if (safeLimit === 0) {
    return maxRecentActivityAt(input.items, input.projects);
  }
  const all = buildRecentChats({
    items: input.items,
    projects: input.projects,
    excludedProjectIds: input.excludedProjectIds,
    keepId: input.keepId,
    sinceAt: 0,
  });
  if (all.length <= safeLimit) {
    return 0;
  }
  const lastIncluded = all[safeLimit - 1];
  const firstExcluded = all[safeLimit];
  if (firstExcluded.activityAt >= lastIncluded.activityAt) {
    return Math.max(0, lastIncluded.activityAt - 1);
  }
  return firstExcluded.activityAt;
}

/**
 * Tab-local dismissed chats inside «Все сессии»: passes `sinceAt` and
 * `excludedProjectIds`, and has `activityAt <= dismissed[id]`.
 * Sorted by `dismissed[id]` descending (most recently hidden first).
 */
export function buildDismissedRecentChats(input: {
  items: readonly AttentionItem[];
  projects: readonly Project[];
  sinceAt?: number;
  excludedProjectIds?: ReadonlySet<string>;
  dismissed: Readonly<Record<string, number>>;
  keepId?: string | null;
  query?: string;
}): RecentChatRow[] {
  const {
    items,
    projects,
    sinceAt = 0,
    excludedProjectIds,
    dismissed,
    keepId,
  } = input;
  const query = (input.query ?? '').trim().toLowerCase();
  const maps = buildLookupMaps(projects);

  const rows: Array<{ row: RecentChatRow; dismissedAt: number }> = [];
  for (const item of items) {
    const id = item.sessionId;
    const dismissedAt = dismissed[id];
    if (typeof dismissedAt !== 'number') continue;
    if (excludedProjectIds?.has(item.projectId)) continue;
    const row = buildRowFromItem(item, maps, keepId, query);
    if (!row) continue;
    if (sinceAt > 0 && row.activityAt <= sinceAt) continue;
    if (row.activityAt > dismissedAt) continue;
    rows.push({ row, dismissedAt });
  }

  rows.sort(
    (a, b) =>
      b.dismissedAt - a.dismissedAt
      || b.row.activityAt - a.row.activityAt
      || a.row.sessionId.localeCompare(b.row.sessionId),
  );
  return rows.map((entry) => entry.row);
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

/** Undo payload for the 6 s toast bar in «Все сессии» and the workspace board. */
export type RecentChatsUndo =
  | { kind?: 'dismiss'; sessionId: string; title: string }
  | { kind: 'archive'; sessionId: string; title: string }
  | { kind: 'reset'; previousSinceAt: number; previousDismissed: Record<string, number> };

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

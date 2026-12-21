import type { Project, ProjectSession } from '../types/app';

export type ProjectRouteState = {
  view: 'project';
  projectId: string;
};

export type RouteNavigationType = 'POP' | 'PUSH' | 'REPLACE';

export type LastNavSnapshot = {
  awayFromHome: boolean;
  historyIdx: number | null;
};

export const HOME_SEED_KEY = 'neo3-home-seed';
export const SESSION_SEED_KEY = 'neo3-session-seed';

export function createProjectRouteState(projectId: string): ProjectRouteState {
  return { view: 'project', projectId };
}

export function readProjectRouteId(state: unknown): string | null {
  if (!state || typeof state !== 'object') {
    return null;
  }

  const candidate = state as { view?: unknown; projectId?: unknown };
  if (candidate.view !== 'project' || typeof candidate.projectId !== 'string') {
    return null;
  }

  const trimmed = candidate.projectId.trim();
  return trimmed ? trimmed : null;
}

export function isProjectRouteState(state: unknown): boolean {
  return readProjectRouteId(state) !== null;
}

export function isSessionPathname(pathname: string): boolean {
  return /(?:^|\/)session\/.+/.test(pathname);
}

type HistoryLike = Pick<History, 'state' | 'replaceState' | 'pushState'>;
type LocationLike = Pick<Location, 'pathname' | 'search' | 'hash'>;

export function readHistoryIndex(
  win: { history: Pick<History, 'state'> } | undefined = typeof window !== 'undefined' ? window : undefined,
): number | null {
  const rawState = win?.history?.state as { idx?: unknown } | null | undefined;
  return typeof rawState?.idx === 'number' ? rawState.idx : null;
}

export function hasPriorHistoryEntry(
  win: { history: Pick<History, 'state'> } | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  const idx = readHistoryIndex(win);
  return idx !== null && idx > 0;
}

/**
 * Whether navigating into a session or project draft should replace the
 * current history entry instead of pushing a new one.
 *
 * We keep a flat 2-level history (`Desktop -> current session/draft`) so
 * pressing browser/mouse Back from ANY session always lands directly on the
 * Desktop («Рабочий стол») in one click rather than cycling through prior
 * chats. Only transitions leaving Desktop push a new entry.
 */
export function shouldReplaceInSessionNavigation(args: {
  currentSessionId?: string | null;
  currentLocationState?: unknown;
  hasPriorEntry?: boolean;
}): boolean {
  const alreadyAwayFromHome = Boolean(args.currentSessionId) || isProjectRouteState(args.currentLocationState);
  if (!alreadyAwayFromHome) {
    return false;
  }
  if (!args.currentSessionId && args.hasPriorEntry === false) {
    return false;
  }
  return true;
}

export function shouldReplaceForLocation(
  location: { pathname: string; state?: unknown },
  hasPriorEntry = hasPriorHistoryEntry(),
): boolean {
  return shouldReplaceInSessionNavigation({
    currentSessionId: isSessionPathname(location.pathname) ? 'active' : null,
    currentLocationState: location.state,
    hasPriorEntry,
  });
}

/**
 * Safety net for tabs that already hold older stacked session entries (e.g.
 * an already-open tab after F5, or any third-party push): if the user pressed
 * Back (`POP` with strictly decreasing history index) while inside a session
 * or draft and landed on another session/draft instead of Desktop, redirect
 * straight to Desktop (`/`). Forward (`idx` increased) is untouched.
 */
export function shouldRedirectPopBackToHome(args: {
  navigationType: RouteNavigationType;
  previous: LastNavSnapshot | null;
  currentAwayFromHome: boolean;
  currentHistoryIdx: number | null;
}): boolean {
  if (args.navigationType !== 'POP' || !args.previous) {
    return false;
  }
  if (!args.previous.awayFromHome || !args.currentAwayFromHome) {
    return false;
  }
  if (args.previous.historyIdx === null || args.currentHistoryIdx === null) {
    return false;
  }
  return args.currentHistoryIdx < args.previous.historyIdx;
}

/**
 * Resolve what `(selectedProject, selectedSession)` should be when the URL has
 * no `:sessionId` parameter (route `/`).
 *
 * Returns `null` when no state change is needed (already in sync, or projects
 * have not loaded yet for a project-draft route).
 */
export function resolveRootRouteSelection(args: {
  locationState: unknown;
  projects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
}): { project: Project | null; session: null } | null {
  const routeProjectId = readProjectRouteId(args.locationState);

  if (!routeProjectId) {
    if (args.selectedProject === null && args.selectedSession === null) {
      return null;
    }
    return { project: null, session: null };
  }

  const matchedProject = args.projects.find((project) => project.projectId === routeProjectId);
  if (!matchedProject) {
    if (args.projects.length === 0) {
      return null;
    }
    if (args.selectedProject === null && args.selectedSession === null) {
      return null;
    }
    return { project: null, session: null };
  }

  if (args.selectedProject?.projectId === matchedProject.projectId && args.selectedSession === null) {
    return null;
  }

  return { project: matchedProject, session: null };
}

/**
 * When a tab opens directly at `/session/:id` (bookmark, Telegram link, new
 * tab) with no prior in-app history entry (`idx` missing or `0`), seed Home
 * (`/`) underneath it before React Router creates its browser history.
 * Pressing browser/mouse Back then returns to the Desktop board instead of
 * doing nothing or leaving Neo3.
 */
export function seedHomeHistoryEntry(
  routerBasename: string,
  win: { history: HistoryLike; location: LocationLike } | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  if (!win) {
    return false;
  }

  const normalizedBase = routerBasename.replace(/\/+$/, '');
  const { pathname, search, hash } = win.location;

  let relativePath = pathname;
  if (normalizedBase) {
    if (pathname === normalizedBase) {
      relativePath = '/';
    } else if (pathname.startsWith(`${normalizedBase}/`)) {
      relativePath = pathname.slice(normalizedBase.length);
    } else {
      return false;
    }
  }

  if (!relativePath.startsWith('/session/') || relativePath.length <= '/session/'.length) {
    return false;
  }

  if (hasPriorHistoryEntry(win)) {
    return false;
  }

  const homeUrl = normalizedBase ? `${normalizedBase}/` : '/';
  const currentUrl = `${pathname}${search}${hash}`;

  try {
    win.history.replaceState({ usr: null, key: HOME_SEED_KEY, idx: 0 }, '', homeUrl);
    win.history.pushState({ usr: null, key: SESSION_SEED_KEY, idx: 1 }, '', currentUrl);
    return true;
  } catch {
    return false;
  }
}

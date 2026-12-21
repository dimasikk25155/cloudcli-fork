import assert from 'node:assert/strict';
import test from 'node:test';

import type { Project, ProjectSession } from '../types/app';

import {
  HOME_SEED_KEY,
  SESSION_SEED_KEY,
  createProjectRouteState,
  decideOverlayHistoryAction,
  hasOverlayState,
  hasPriorHistoryEntry,
  isProjectRouteState,
  isSessionPathname,
  pushOverlayState,
  readOverlayStack,
  readProjectRouteId,
  removeOverlayState,
  resolveRootRouteSelection,
  seedHomeHistoryEntry,
  shouldRedirectPopBackToHome,
  shouldReplaceForLocation,
  shouldReplaceInSessionNavigation,
} from './projectRouteState';

const projectA: Project = {
  projectId: 'proj-a',
  path: '/tmp/a',
  fullPath: '/tmp/a',
  displayName: 'Project A',
  sessions: [],
};

const projectB: Project = {
  projectId: 'proj-b',
  path: '/tmp/b',
  fullPath: '/tmp/b',
  displayName: 'Project B',
  sessions: [],
};

const sessionA: ProjectSession = {
  id: 'sess-1',
  summary: 'Test session',
  __provider: 'claude',
  __projectId: 'proj-a',
};

function makeFakeWindow(initialPath: string, initialState: unknown = null) {
  const ops: Array<{ method: 'replaceState' | 'pushState'; state: unknown; url: string }> = [];
  let state = initialState;
  const parsed = new URL(initialPath, 'https://claude.neo3.ru');
  const win = {
    location: {
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    history: {
      get state() {
        return state;
      },
      replaceState(nextState: unknown, _unused: string, url?: string | URL | null) {
        state = nextState;
        ops.push({ method: 'replaceState', state: nextState, url: String(url ?? '') });
      },
      pushState(nextState: unknown, _unused: string, url?: string | URL | null) {
        state = nextState;
        ops.push({ method: 'pushState', state: nextState, url: String(url ?? '') });
      },
    },
  };
  return { win, ops };
}

test('createProjectRouteState / readProjectRouteId round-trips and rejects invalid shapes', () => {
  const state = createProjectRouteState('proj-a');
  assert.equal(readProjectRouteId(state), 'proj-a');
  assert.equal(isProjectRouteState(state), true);

  assert.equal(readProjectRouteId(null), null);
  assert.equal(readProjectRouteId(undefined), null);
  assert.equal(readProjectRouteId({}), null);
  assert.equal(readProjectRouteId({ view: 'home', projectId: 'proj-a' }), null);
  assert.equal(readProjectRouteId({ view: 'project', projectId: '   ' }), null);
  assert.equal(isProjectRouteState(null), false);
});

test('overlay state helpers preserve project draft state, deduplicate, and clean up to null', () => {
  assert.deepEqual(readOverlayStack(null), []);
  assert.equal(hasOverlayState(null), false);

  const draft = createProjectRouteState('proj-a');
  const withSidebar = pushOverlayState(draft, 'sidebar');
  assert.equal(readProjectRouteId(withSidebar), 'proj-a');
  assert.deepEqual(readOverlayStack(withSidebar), ['sidebar']);
  assert.equal(hasOverlayState(withSidebar), true);

  const withSettings = pushOverlayState(withSidebar, 'settings');
  assert.deepEqual(readOverlayStack(withSettings), ['sidebar', 'settings']);

  // Removing out-of-order keeps settings and project draft intact.
  const withoutSidebar = removeOverlayState(withSettings, 'sidebar');
  assert.equal(readProjectRouteId(withoutSidebar), 'proj-a');
  assert.deepEqual(readOverlayStack(withoutSidebar), ['settings']);

  // Removing the last overlay from a plain state collapses back to null.
  const plainOverlay = pushOverlayState(null, 'canvas');
  assert.equal(removeOverlayState(plainOverlay, 'canvas'), null);

  // Unknown overlay ids are ignored.
  assert.deepEqual(readOverlayStack({ overlays: ['canvas', 'bogus', 'canvas', 42] }), ['canvas']);
});

test('decideOverlayHistoryAction handles open, Back close, X close, out-of-order close, and session navigation', () => {
  // 1. Fresh open -> push history entry.
  assert.deepEqual(
    decideOverlayHistoryAction({ id: 'canvas', isOpen: true, phase: 'idle', overlayStack: [] }),
    { kind: 'push', nextPhase: 'pushing' },
  );

  // 2. Intermediate re-render before navigate commits -> no duplicate push.
  assert.deepEqual(
    decideOverlayHistoryAction({ id: 'canvas', isOpen: true, phase: 'pushing', overlayStack: [] }),
    { kind: 'none', nextPhase: 'pushing' },
  );

  // 3. History committed -> synced.
  assert.deepEqual(
    decideOverlayHistoryAction({ id: 'canvas', isOpen: true, phase: 'pushing', overlayStack: ['canvas'] }),
    { kind: 'none', nextPhase: 'synced' },
  );

  // 4. User swipes Back -> overlay vanished from location.state -> close UI.
  assert.deepEqual(
    decideOverlayHistoryAction({ id: 'canvas', isOpen: true, phase: 'synced', overlayStack: [] }),
    { kind: 'close_ui', nextPhase: 'idle' },
  );

  // 5. User clicks X while overlay is on top -> pop history (-1).
  assert.deepEqual(
    decideOverlayHistoryAction({ id: 'canvas', isOpen: false, phase: 'synced', overlayStack: ['canvas'] }),
    { kind: 'pop_history', nextPhase: 'idle' },
  );

  // 6. Out-of-order close while Settings is above Sidebar -> strip in place without popping Settings.
  assert.deepEqual(
    decideOverlayHistoryAction({
      id: 'sidebar',
      isOpen: false,
      phase: 'synced',
      overlayStack: ['sidebar', 'settings'],
    }),
    { kind: 'strip_overlay', nextPhase: 'idle' },
  );

  // 7. Closed because user picked a session (route already cleared overlays) -> no-op (must NOT navigate(-1)).
  assert.deepEqual(
    decideOverlayHistoryAction({ id: 'sidebar', isOpen: false, phase: 'synced', overlayStack: [] }),
    { kind: 'none', nextPhase: 'idle' },
  );
});

test('shouldReplaceInSessionNavigation pushes from Desktop and replaces between sessions/drafts/overlays', () => {
  // Leaving Desktop -> push so Back returns to Desktop.
  assert.equal(
    shouldReplaceInSessionNavigation({ currentSessionId: undefined, currentLocationState: null, hasPriorEntry: true }),
    false,
  );

  // Opening a session from Desktop while mobile Projects/Pulse sheet is open replaces the overlay entry.
  assert.equal(
    shouldReplaceInSessionNavigation({
      currentSessionId: undefined,
      currentLocationState: pushOverlayState(null, 'sidebar'),
      hasPriorEntry: true,
    }),
    true,
  );

  // Switching session A -> session B replaces so Back skips session A and goes straight to Desktop.
  assert.equal(
    shouldReplaceInSessionNavigation({ currentSessionId: 'sess-a', currentLocationState: null, hasPriorEntry: true }),
    true,
  );

  // Leaving a project draft (with Desktop underneath) replaces so Back skips empty draft.
  assert.equal(
    shouldReplaceInSessionNavigation({
      currentSessionId: undefined,
      currentLocationState: createProjectRouteState('proj-a'),
      hasPriorEntry: true,
    }),
    true,
  );

  // Single-project user who landed at idx 0 with auto-selected draft still pushes once.
  assert.equal(
    shouldReplaceInSessionNavigation({
      currentSessionId: undefined,
      currentLocationState: createProjectRouteState('proj-a'),
      hasPriorEntry: false,
    }),
    false,
  );
});

test('isSessionPathname / shouldReplaceForLocation detects root vs session routes including basename', () => {
  assert.equal(isSessionPathname('/'), false);
  assert.equal(isSessionPathname('/session/'), false);
  assert.equal(isSessionPathname('/session/abc-123'), true);
  assert.equal(isSessionPathname('/ai/session/abc-123'), true);

  assert.equal(shouldReplaceForLocation({ pathname: '/', state: null }, true), false);
  assert.equal(shouldReplaceForLocation({ pathname: '/session/abc-123', state: null }, true), true);
  assert.equal(
    shouldReplaceForLocation({ pathname: '/', state: createProjectRouteState('proj-a') }, true),
    true,
  );
  assert.equal(
    shouldReplaceForLocation({ pathname: '/', state: pushOverlayState(null, 'pulse') }, true),
    true,
  );
});

test('shouldRedirectPopBackToHome keeps session when closing an overlay and forces Desktop on session Back', () => {
  // Closing Canvas/Settings/Projects overlay inside a session -> MUST stay in the session!
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: { awayFromHome: true, historyIdx: 2, hasOverlay: true },
      currentAwayFromHome: true,
      currentHistoryIdx: 1,
    }),
    false,
  );

  // Old tab had [Desktop, sess-1, sess-2, sess-3]; Back from sess-3 (no overlay) -> force Desktop!
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: { awayFromHome: true, historyIdx: 3, hasOverlay: false },
      currentAwayFromHome: true,
      currentHistoryIdx: 2,
    }),
    true,
  );

  // Back already landed on Desktop -> no extra redirect needed.
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: { awayFromHome: true, historyIdx: 1, hasOverlay: false },
      currentAwayFromHome: false,
      currentHistoryIdx: 0,
    }),
    false,
  );

  // Forward from Desktop to session -> must NOT be redirected.
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: { awayFromHome: false, historyIdx: 0, hasOverlay: false },
      currentAwayFromHome: true,
      currentHistoryIdx: 1,
    }),
    false,
  );

  // Forward between sessions, initial load, same index (re-render), or PUSH/REPLACE -> never redirect.
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: { awayFromHome: true, historyIdx: 1, hasOverlay: false },
      currentAwayFromHome: true,
      currentHistoryIdx: 2,
    }),
    false,
  );
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: null,
      currentAwayFromHome: true,
      currentHistoryIdx: 1,
    }),
    false,
  );
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'POP',
      previous: { awayFromHome: true, historyIdx: 1, hasOverlay: false },
      currentAwayFromHome: true,
      currentHistoryIdx: 1,
    }),
    false,
  );
  assert.equal(
    shouldRedirectPopBackToHome({
      navigationType: 'REPLACE',
      previous: { awayFromHome: true, historyIdx: 2, hasOverlay: false },
      currentAwayFromHome: true,
      currentHistoryIdx: 1,
    }),
    false,
  );
});

test('navigating Back from a session to `/` (Home) clears selectedProject and selectedSession', () => {
  const next = resolveRootRouteSelection({
    locationState: null,
    projects: [projectA, projectB],
    selectedProject: projectA,
    selectedSession: sessionA,
  });

  assert.deepEqual(next, { project: null, session: null });
});

test('staying on `/` (Home) with nothing selected is a no-op', () => {
  const next = resolveRootRouteSelection({
    locationState: null,
    projects: [projectA, projectB],
    selectedProject: null,
    selectedSession: null,
  });

  assert.equal(next, null);
});

test('project-draft route restores the matching project and clears session (Back/Forward support)', () => {
  const next = resolveRootRouteSelection({
    locationState: createProjectRouteState('proj-b'),
    projects: [projectA, projectB],
    selectedProject: projectA,
    selectedSession: sessionA,
  });

  assert.deepEqual(next, { project: projectB, session: null });

  const synced = resolveRootRouteSelection({
    locationState: createProjectRouteState('proj-b'),
    projects: [projectA, projectB],
    selectedProject: projectB,
    selectedSession: null,
  });
  assert.equal(synced, null);
});

test('project-draft route preserves selection while projects are still loading, clears if project vanished', () => {
  const loading = resolveRootRouteSelection({
    locationState: createProjectRouteState('proj-a'),
    projects: [],
    selectedProject: projectA,
    selectedSession: null,
  });
  assert.equal(loading, null);

  const vanished = resolveRootRouteSelection({
    locationState: createProjectRouteState('deleted-proj'),
    projects: [projectA, projectB],
    selectedProject: projectA,
    selectedSession: sessionA,
  });
  assert.deepEqual(vanished, { project: null, session: null });
});

test('seedHomeHistoryEntry seeds `/` underneath a direct `/session/:id` landing so mouse Back returns Home', () => {
  const { win, ops } = makeFakeWindow('/session/abc-123?tab=chat#msg', null);
  const seeded = seedHomeHistoryEntry('', win);

  assert.equal(seeded, true);
  assert.deepEqual(ops, [
    {
      method: 'replaceState',
      state: { usr: null, key: HOME_SEED_KEY, idx: 0 },
      url: '/',
    },
    {
      method: 'pushState',
      state: { usr: null, key: SESSION_SEED_KEY, idx: 1 },
      url: '/session/abc-123?tab=chat#msg',
    },
  ]);
  assert.equal(hasPriorHistoryEntry(win), true);
});

test('seedHomeHistoryEntry respects router basename and ignores unrelated prefixes', () => {
  const { win, ops } = makeFakeWindow('/ai/session/xyz', null);
  assert.equal(seedHomeHistoryEntry('/ai', win), true);
  assert.deepEqual(ops.map((op) => op.url), ['/ai/', '/ai/session/xyz']);

  const unrelated = makeFakeWindow('/ai-other/session/xyz', null);
  assert.equal(seedHomeHistoryEntry('/ai', unrelated.win), false);
  assert.equal(unrelated.ops.length, 0);
});

test('seedHomeHistoryEntry does nothing on Home, empty session path, or when history already has prior entry', () => {
  const home = makeFakeWindow('/', null);
  assert.equal(seedHomeHistoryEntry('', home.win), false);
  assert.equal(home.ops.length, 0);

  const emptySession = makeFakeWindow('/session/', null);
  assert.equal(seedHomeHistoryEntry('', emptySession.win), false);
  assert.equal(emptySession.ops.length, 0);

  const reloadedAfterNav = makeFakeWindow('/session/abc-123', { usr: null, key: 'k1', idx: 1 });
  assert.equal(seedHomeHistoryEntry('', reloadedAfterNav.win), false);
  assert.equal(reloadedAfterNav.ops.length, 0);
});

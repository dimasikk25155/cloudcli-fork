import assert from 'node:assert/strict';
import test from 'node:test';

import type { Project, ProjectSession } from '../types/app';

import {
  HOME_SEED_KEY,
  SESSION_SEED_KEY,
  createProjectRouteState,
  hasPriorHistoryEntry,
  isProjectRouteState,
  readProjectRouteId,
  resolveRootRouteSelection,
  seedHomeHistoryEntry,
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

  // Once already synced to proj-b with no session, it becomes a no-op.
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

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, goalsBoardDb, initializeDatabase, userDb } from '@/modules/database/index.js';
import { createIsModOn } from '@/shared/mods.js';

import { createGoalsBoardService } from '../goals-board.service.js';

async function fixture(t: test.TestContext, options: { modOff?: boolean } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'goals-board-'));
  const previous = process.env.DATABASE_PATH;
  t.after(async () => {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  });
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  const alice = Number(userDb.createUser('alice', 'hash').id);
  const bob = Number(userDb.createUser('bob', 'hash').id);
  const notified: number[] = [];
  let ids = 0;
  let clock = 0;
  const access = { projects: new Set(['p1', 'p2']), sessions: new Set(['s1', 's2']) };
  const service = createGoalsBoardService({
    repo: goalsBoardDb,
    // alice sees p1, p2 and chats s1 (in p1), s2 (in p2); bob sees nothing.
    canAccessProject: (userId, projectId) => userId === alice && access.projects.has(projectId),
    canAccessSession: (userId, sessionId) => userId === alice && access.sessions.has(sessionId),
    projectOfSession: (sessionId) => ({ s1: 'p1', s2: 'p2' } as Record<string, string>)[sessionId] ?? null,
    projectName: (projectId) => ({ p1: 'Neo3', p2: 'Шины' } as Record<string, string>)[projectId] ?? null,
    sessionTitle: (sessionId) => (sessionId === 's1' ? 'Чат про доску' : null),
    notify: (userId) => notified.push(userId),
    isModOn: createIsModOn(() => (options.modOff ? { modGoalsBoard: false } : {})),
    now: () => `2026-12-09T10:00:${String(clock++).padStart(2, '0')}.000Z`,
    newId: () => `g${++ids}`,
  });
  return { service, alice, bob, notified, access };
}

test('add goals: general, project, chat — the chat files the goal under its own project', async (t) => {
  const { service, alice, notified } = await fixture(t);
  service.create(alice, { text: '  Запустить   рекламу  ' });
  service.create(alice, { text: 'Доска целей', projectId: 'p2' });
  const board = service.create(alice, { text: 'Довести чат', projectId: 'p2', sessionId: 's1' });
  assert.deepEqual(board.open.map((goal) => [goal.text, goal.projectId, goal.projectName, goal.sessionId, goal.sessionTitle]), [
    ['Запустить рекламу', null, null, null, null],
    ['Доска целей', 'p2', 'Шины', null, null],
    ['Довести чат', 'p1', 'Neo3', 's1', 'Чат про доску'],
  ]);
  assert.deepEqual(board.done, []);
  assert.deepEqual(notified, [alice, alice, alice]);
});

test('empty, too long, foreign project or chat — refused', async (t) => {
  const { service, alice } = await fixture(t);
  assert.throws(() => service.create(alice, { text: '   ' }), { code: 'GOAL_TEXT_REQUIRED' });
  assert.throws(() => service.create(alice, { text: 'x'.repeat(301) }), { code: 'GOAL_TEXT_TOO_LONG' });
  assert.throws(() => service.create(alice, { text: 'a', projectId: 'p9' }), { code: 'GOAL_LINK_FORBIDDEN' });
  assert.throws(() => service.create(alice, { text: 'a', sessionId: 's9' }), { code: 'GOAL_LINK_FORBIDDEN' });
});

test('«Сделано» moves the goal off the board, back returns it to the bottom, «Стереть» deletes', async (t) => {
  const { service, alice } = await fixture(t);
  service.create(alice, { text: 'один' });
  service.create(alice, { text: 'два' });
  service.create(alice, { text: 'три' });

  let board = service.update(alice, 'g1', { done: true });
  assert.deepEqual(board.open.map((goal) => goal.text), ['два', 'три']);
  assert.deepEqual(board.done.map((goal) => goal.text), ['один']);
  assert.ok(board.done[0].doneAt);

  board = service.update(alice, 'g1', { done: false });
  assert.deepEqual(board.open.map((goal) => goal.text), ['два', 'три', 'один']);
  assert.equal(board.open[2].doneAt, null);

  board = service.update(alice, 'g3', { top: true });
  assert.deepEqual(board.open.map((goal) => goal.text), ['три', 'два', 'один']);

  board = service.remove(alice, 'g2');
  assert.deepEqual(board.open.map((goal) => goal.text), ['три', 'один']);
  assert.equal(goalsBoardDb.get('g2'), undefined);
});

test('edit text and links: a new project drops the old chat, a chat brings its project, null clears', async (t) => {
  const { service, alice } = await fixture(t);
  service.create(alice, { text: 'задача', sessionId: 's1' });
  let board = service.update(alice, 'g1', { text: 'задача 2', projectId: 'p2' });
  assert.deepEqual([board.open[0].text, board.open[0].projectId, board.open[0].sessionId], ['задача 2', 'p2', null]);
  board = service.update(alice, 'g1', { sessionId: 's1' });
  assert.deepEqual([board.open[0].projectId, board.open[0].sessionId], ['p1', 's1']);
  board = service.update(alice, 'g1', { projectId: null, sessionId: null });
  assert.deepEqual([board.open[0].projectId, board.open[0].sessionId], [null, null]);
});

test('another user sees nothing and cannot touch a goal; lost access hides the goal, a closed chat loses its link', async (t) => {
  const { service, alice, bob, access } = await fixture(t);
  service.create(alice, { text: 'в проекте', projectId: 'p2' });
  service.create(alice, { text: 'в чате', sessionId: 's1' });
  assert.deepEqual(service.list(bob), { open: [], done: [] });
  assert.throws(() => service.update(bob, 'g1', { done: true }), { code: 'GOAL_NOT_FOUND' });
  assert.throws(() => service.remove(bob, 'g1'), { code: 'GOAL_NOT_FOUND' });

  access.projects.delete('p2');
  access.sessions.delete('s1');
  const board = service.list(alice);
  assert.deepEqual(board.open.map((goal) => [goal.text, goal.sessionId]), [['в чате', null]]);
});

test('switch «Доска целей» off → MOD_OFF on every call', async (t) => {
  const { service, alice } = await fixture(t, { modOff: true });
  assert.throws(() => service.list(alice), { code: 'MOD_OFF' });
  assert.throws(() => service.create(alice, { text: 'a' }), { code: 'MOD_OFF' });
});

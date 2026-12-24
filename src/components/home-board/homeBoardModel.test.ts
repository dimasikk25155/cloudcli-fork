import assert from 'node:assert/strict';
import test from 'node:test';

import type { Project } from '../../types/app.js';
import type { AttentionItem } from '../attention/types.js';
import type { RecentChatRow } from '../sidebar/utils/recentChats.js';

import {
  computeBoardCounts,
  computeDefaultCardRects,
  extractSessionPreview,
  findFreeCardRect,
  fitCardRectToWidth,
  formatCompactAge,
  groupRecentRowsByProject,
  mergePinnedSessionIds,
  moveIdInList,
  resolvePinnedSessionRows,
} from './homeBoardModel.js';
import { CARD_MIN_H, CARD_MIN_W, CARD_SNAP, DEFAULT_HOME_BOARD_CONFIG } from './homeBoardStore.js';

const makeProject = (id: string, name: string): Project => ({
  projectId: id,
  displayName: name,
  fullPath: `/tmp/${id}`,
  path: `/tmp/${id}`,
  sessions: [],
});

const makeRow = (
  sessionId: string,
  projectId: string,
  projectName: string,
  state: AttentionItem['state'],
  activityAt: number,
  title = sessionId,
  detail: AttentionItem['detail'] = null,
): RecentChatRow => {
  const item: AttentionItem = {
    sessionId,
    projectId,
    projectName,
    provider: 'claude',
    title,
    state,
    reason: state === 'waiting' ? 'ask' : null,
    detail,
    updatedAt: new Date(activityAt).toISOString(),
    unread: state === 'waiting',
  };
  return {
    sessionId,
    projectId,
    projectName,
    title,
    provider: 'claude',
    state,
    unread: item.unread,
    activityAt,
    project: makeProject(projectId, projectName),
    item,
  };
};

test('groupRecentRowsByProject puts pinned and waiting projects first', () => {
  const rows = [
    makeRow('s-done', 'p-done', 'Done Project', 'done', 5000),
    makeRow('s-work', 'p-work', 'Work Project', 'working', 3000),
    makeRow('s-wait', 'p-wait', 'Wait Project', 'waiting', 2000),
    makeRow('s-pin', 'p-pin', 'Pinned Project', 'done', 1000),
  ];
  const groups = groupRecentRowsByProject({
    rows,
    projects: rows.map((r) => r.project!),
    config: { ...DEFAULT_HOME_BOARD_CONFIG, pinnedProjectIds: ['p-pin'] },
    filter: 'all',
  });
  assert.deepEqual(groups.map((g) => g.projectId), ['p-pin', 'p-wait', 'p-work', 'p-done']);
});

test('groupRecentRowsByProject honours manual projectOrder and sessionOrder', () => {
  const rows = [
    makeRow('a1', 'pa', 'Alpha', 'done', 1000),
    makeRow('a2', 'pa', 'Alpha', 'done', 2000),
    makeRow('a3', 'pa', 'Alpha', 'done', 3000),
    makeRow('b1', 'pb', 'Beta', 'waiting', 4000),
  ];
  const groups = groupRecentRowsByProject({
    rows,
    projects: [makeProject('pa', 'Alpha'), makeProject('pb', 'Beta')],
    config: {
      ...DEFAULT_HOME_BOARD_CONFIG,
      projectOrder: ['pa', 'pb'],
      sessionOrderByProject: { pa: ['a1', 'a3', 'a2'] },
    },
    filter: 'all',
  });
  assert.deepEqual(groups.map((g) => g.projectId), ['pa', 'pb']);
  assert.deepEqual(groups[0].rows.map((r) => r.sessionId), ['a1', 'a3', 'a2']);
});

test('groupRecentRowsByProject filters by status and query', () => {
  const rows = [
    makeRow('s1', 'p1', 'Dolphin Anty', 'waiting', 2000, 'Прокси слот'),
    makeRow('s2', 'p1', 'Dolphin Anty', 'done', 3000, 'Старый чат'),
    makeRow('s3', 'p2', 'TikTok Ads', 'working', 4000, 'Ролик Казахстан'),
  ];
  const waitingOnly = groupRecentRowsByProject({
    rows,
    projects: [makeProject('p1', 'Dolphin Anty'), makeProject('p2', 'TikTok Ads')],
    config: DEFAULT_HOME_BOARD_CONFIG,
    filter: 'waiting',
  });
  assert.equal(waitingOnly.length, 1);
  assert.deepEqual(waitingOnly[0].rows.map((r) => r.sessionId), ['s1']);

  const searched = groupRecentRowsByProject({
    rows,
    projects: [makeProject('p1', 'Dolphin Anty'), makeProject('p2', 'TikTok Ads')],
    config: DEFAULT_HOME_BOARD_CONFIG,
    filter: 'all',
    query: 'казахстан',
  });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].projectId, 'p2');
});

test('extractSessionPreview returns question for waiting and tool/excerpt for working', () => {
  const waitRow = makeRow('w1', 'p1', 'A', 'waiting', 1000, 'T', { question: 'Оставить режим?' });
  const workRow = makeRow('r1', 'p1', 'A', 'working', 1000, 'T', { excerpt: 'Собираю сборку' });
  const doneRow = makeRow('d1', 'p1', 'A', 'done', 1000, 'T', { excerpt: 'Готово' });
  assert.deepEqual(extractSessionPreview(waitRow.item), { kind: 'waiting', text: 'Оставить режим?' });
  assert.deepEqual(extractSessionPreview(workRow.item), { kind: 'working', text: 'Собираю сборку' });
  assert.equal(extractSessionPreview(doneRow.item), null);
});

test('computeBoardCounts, moveIdInList, and formatCompactAge behave deterministically', () => {
  const rows = [
    makeRow('1', 'p1', 'A', 'working', 1000),
    makeRow('2', 'p1', 'A', 'waiting', 1000),
    makeRow('3', 'p1', 'A', 'done', 1000),
    makeRow('4', 'p1', 'A', 'failed', 1000),
  ];
  assert.deepEqual(computeBoardCounts(rows), { working: 1, waiting: 1, done: 1, failed: 1 });
  assert.deepEqual(moveIdInList(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  const now = 10 * 86400_000;
  assert.equal(formatCompactAge(now - 20_000, now), 'сейчас');
  assert.equal(formatCompactAge(now - 5 * 60_000, now), '5 мин');
  assert.equal(formatCompactAge(now - 3 * 3600_000, now), '3 ч');
  assert.equal(formatCompactAge(now - 2 * 86400_000, now), '2 дн');
});

test('computeDefaultCardRects places cards on 8px grid without column overlap', () => {
  const rows = [
    makeRow('a1', 'pa', 'Alpha', 'waiting', 5000),
    makeRow('a2', 'pa', 'Alpha', 'done', 4000),
    makeRow('b1', 'pb', 'Beta', 'working', 3000),
    makeRow('c1', 'pc', 'Gamma', 'done', 2000),
    makeRow('d1', 'pd', 'Delta', 'done', 1000),
  ];
  const groups = groupRecentRowsByProject({
    rows,
    projects: rows.map((r) => r.project!),
    config: DEFAULT_HOME_BOARD_CONFIG,
    filter: 'all',
  });
  const rects = computeDefaultCardRects(groups, 1080, 'normal');
  assert.equal(Object.keys(rects).length, 4);

  for (const rect of Object.values(rects)) {
    assert.equal(rect.x % CARD_SNAP, 0);
    assert.equal(rect.y % CARD_SNAP, 0);
    assert.equal(rect.w % CARD_SNAP, 0);
    assert.equal(rect.h % CARD_SNAP, 0);
    assert.ok(rect.h >= CARD_MIN_H && rect.h <= 360);
    assert.ok(rect.x >= 0 && rect.y >= 0);
  }

  // The fourth card stacks below the shortest card in its column (no overlap).
  const placed = Object.values(rects);
  const byX = new Map<number, typeof placed>();
  for (const rect of placed) {
    const list = byX.get(rect.x) ?? [];
    list.push(rect);
    byX.set(rect.x, list);
  }
  for (const column of byX.values()) {
    const sorted = column.sort((a, b) => a.y - b.y);
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(sorted[i].y >= sorted[i - 1].y + sorted[i - 1].h);
    }
  }
});

test('fitCardRectToWidth keeps cards inside shrinking container width', () => {
  // Fits as-is when wide enough.
  assert.deepEqual(
    fitCardRectToWidth({ x: 100, y: 24, w: 320, h: 200 }, 800),
    { x: 100, y: 24, w: 320, h: 200 },
  );

  // Slides left when right edge overflows narrowed container.
  assert.deepEqual(
    fitCardRectToWidth({ x: 400, y: 24, w: 320, h: 200 }, 500),
    { x: 180, y: 24, w: 320, h: 200 },
  );

  // Shrinks width and pins x=0 when card is wider than container.
  assert.deepEqual(
    fitCardRectToWidth({ x: 200, y: 24, w: 600, h: 200 }, 400),
    { x: 0, y: 24, w: 400, h: 200 },
  );

  // Respects CARD_MIN_W floor.
  assert.deepEqual(
    fitCardRectToWidth({ x: 120, y: 16, w: 300, h: 180 }, 100),
    { x: 0, y: 16, w: CARD_MIN_W, h: 180 },
  );
});

test('groupRecentRowsByProject inherits desktop cardRects order for mobile/grid when projectOrder is empty', () => {
  const rows = [
    makeRow('s1', 'p-bottom', 'Bottom', 'waiting', 9000),
    makeRow('s2', 'p-top-left', 'TopLeft', 'done', 1000),
    makeRow('s3', 'p-top-right', 'TopRight', 'done', 2000),
  ];
  const groups = groupRecentRowsByProject({
    rows,
    projects: rows.map((r) => r.project!),
    config: {
      ...DEFAULT_HOME_BOARD_CONFIG,
      cardRects: {
        'p-top-left': { x: 16, y: 0, w: 328, h: 200 },
        'p-top-right': { x: 400, y: 8, w: 328, h: 200 },
        'p-bottom': { x: 16, y: 360, w: 328, h: 200 },
      },
    },
    filter: 'all',
  });
  assert.deepEqual(groups.map((g) => g.projectId), ['p-top-left', 'p-top-right', 'p-bottom']);
});

test('findFreeCardRect places a new project without overlapping existing cards', () => {
  const existing = [
    { x: 16, y: 0, w: 328, h: 240 },
    { x: 360, y: 0, w: 328, h: 240 },
    { x: 704, y: 0, w: 328, h: 240 },
  ];
  const placed = findFreeCardRect(existing, { w: 328, h: 200 }, 1080, 'normal');
  for (const rect of existing) {
    const overlaps =
      placed.x < rect.x + rect.w &&
      placed.x + placed.w > rect.x &&
      placed.y < rect.y + rect.h &&
      placed.y + placed.h > rect.y;
    assert.equal(overlaps, false, `New card ${JSON.stringify(placed)} overlapped ${JSON.stringify(rect)}`);
  }
});

test('mergePinnedSessionIds puts newest sidebar pins first, merges legacy board pins, and deduplicates', () => {
  assert.deepEqual(
    mergePinnedSessionIds({
      sidebarPins: ['old-pin', 'mid-pin', 'newest-pin'],
      boardPinnedSessionIds: ['mid-pin', 'legacy-board-pin'],
      groupsEnabled: true,
    }),
    ['newest-pin', 'mid-pin', 'old-pin', 'legacy-board-pin'],
  );

  // When modGroups is off, fall back strictly to boardPinnedSessionIds.
  assert.deepEqual(
    mergePinnedSessionIds({
      sidebarPins: ['old-pin', 'newest-pin'],
      boardPinnedSessionIds: ['legacy-1', 'legacy-1', 'legacy-2'],
      groupsEnabled: false,
    }),
    ['legacy-1', 'legacy-2'],
  );
});

test('resolvePinnedSessionRows resolves pinned chats even when outside recentRows and skips archived/missing ones', () => {
  const projectA: Project = {
    projectId: 'p-a',
    displayName: 'Alpha',
    fullPath: '/tmp/alpha',
    path: '/tmp/alpha',
    sessions: [
      { id: 's-proj-only', name: 'Только из проекта', provider: 'grok', updated_at: '2026-12-20T10:00:00.000Z' },
    ],
  };
  const projectB = makeProject('p-b', 'Beta');
  const recentRow = makeRow('s-recent', 'p-a', 'Alpha', 'working', 5000, 'Свежий чат');
  const olderAttentionItem: AttentionItem = {
    sessionId: 's-old-attention',
    projectId: 'p-b',
    projectName: 'Beta',
    provider: 'claude',
    title: 'Старый закреп',
    state: 'waiting',
    reason: 'text_question',
    detail: { question: 'Продолжаем?' },
    updatedAt: '2026-12-10T10:00:00.000Z',
    unread: true,
  };

  const resolved = resolvePinnedSessionRows({
    pinnedSessionIds: ['s-old-attention', 's-recent', 's-archived-or-gone', 's-proj-only'],
    recentRows: [recentRow],
    allAttentionItems: [recentRow.item, olderAttentionItem],
    projects: [projectA, projectB],
  });

  assert.deepEqual(
    resolved.map((r) => r.sessionId),
    ['s-old-attention', 's-recent', 's-proj-only'],
  );
  assert.equal(resolved[0].title, 'Старый закреп');
  assert.equal(resolved[0].state, 'waiting');
  assert.equal(resolved[0].projectName, 'Beta');
  assert.equal(resolved[2].title, 'Только из проекта');
  assert.equal(resolved[2].provider, 'grok');
  assert.equal(resolved[2].state, 'done');
});

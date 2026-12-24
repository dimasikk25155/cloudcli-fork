import { displayChatTitle } from '../../../shared/relay-rules';
import type { Project, ProjectSession } from '../../types/app';
import type { AttentionItem } from '../attention/types';
import { knownProvider } from '../attention/utils/provider';
import { recentActivityAt, type RecentChatRow } from '../sidebar/utils/recentChats';

import {
  CARD_MIN_H,
  CARD_MIN_W,
  CARD_SNAP,
  deriveProjectOrderFromRects,
  snapToGrid,
  type BoardDensity,
  type CardRect,
  type HomeBoardConfig,
} from './homeBoardStore';

export type BoardStatusFilter = 'all' | 'waiting' | 'working' | 'done';

export type BoardCounts = {
  working: number;
  waiting: number;
  done: number;
  failed: number;
};

export type HomeBoardProjectGroup = {
  projectId: string;
  projectName: string;
  project: Project | null;
  pinned: boolean;
  waitingCount: number;
  workingCount: number;
  latestActivityAt: number;
  rows: RecentChatRow[];
};

export function extractSessionPreview(
  item: AttentionItem,
): { kind: 'waiting' | 'working'; text: string } | null {
  const detail = item.detail;
  if (!detail) return null;

  if (item.state === 'waiting') {
    const raw =
      detail.question?.trim() ||
      detail.questions?.[0]?.question?.trim() ||
      detail.excerpt?.trim() ||
      '';
    if (!raw) return null;
    return { kind: 'waiting', text: raw.replace(/\s+/g, ' ') };
  }

  if (item.state === 'working') {
    const raw = detail.excerpt?.trim() || detail.toolName?.trim() || '';
    if (!raw) return null;
    return { kind: 'working', text: raw.replace(/\s+/g, ' ') };
  }

  return null;
}

export function formatCompactAge(timestampMs: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'сейчас';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} мин`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} ч`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} дн`;
}

export function moveIdInList(ids: readonly string[], fromId: string, toId: string): string[] {
  const fromIdx = ids.indexOf(fromId);
  const toIdx = ids.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/**
 * Unifies sidebar pins (`session_pins`, ordered oldest→newest) with legacy
 * `homeBoardConfig.pinnedSessionIds` (newest→oldest) into a single
 * newest-pinned-first list without duplicates.
 */
export function mergePinnedSessionIds(input: {
  sidebarPins: readonly string[];
  boardPinnedSessionIds: readonly string[];
  groupsEnabled: boolean;
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (rawId: string) => {
    const id = rawId.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };

  if (input.groupsEnabled) {
    for (let i = input.sidebarPins.length - 1; i >= 0; i -= 1) {
      push(input.sidebarPins[i]);
    }
  }
  for (const id of input.boardPinnedSessionIds) {
    push(id);
  }
  return out;
}

const parseTimestampMs = (value: unknown): number => {
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Resolves pinned session IDs to renderable rows in pin order, independent of
 * the desktop feed's `sinceAt`, `dismissed`, or `excludedProjectIds` filters.
 * Archived/missing sessions (absent from both attention items and active
 * project sessions) are skipped.
 */
export function resolvePinnedSessionRows(input: {
  pinnedSessionIds: readonly string[];
  recentRows: readonly RecentChatRow[];
  allAttentionItems: readonly AttentionItem[];
  projects: readonly Project[];
}): RecentChatRow[] {
  if (input.pinnedSessionIds.length === 0) return [];

  const recentById = new Map<string, RecentChatRow>();
  for (const row of input.recentRows) {
    recentById.set(row.sessionId, row);
  }

  const attentionById = new Map<string, AttentionItem>();
  for (const item of input.allAttentionItems) {
    attentionById.set(item.sessionId, item);
  }

  const projectById = new Map<string, Project>();
  const sessionEntryById = new Map<string, { session: ProjectSession; project: Project }>();
  for (const project of input.projects) {
    projectById.set(project.projectId, project);
    for (const session of project.sessions ?? []) {
      sessionEntryById.set(String(session.id), { session, project });
    }
  }

  const resolved: RecentChatRow[] = [];
  for (const sessionId of input.pinnedSessionIds) {
    const fromRecent = recentById.get(sessionId);
    if (fromRecent) {
      resolved.push(fromRecent);
      continue;
    }

    const attention = attentionById.get(sessionId);
    const sessionEntry = sessionEntryById.get(sessionId);
    if (attention) {
      const project = projectById.get(attention.projectId) ?? sessionEntry?.project ?? null;
      const session = sessionEntry?.session ?? null;
      const projectName = project?.displayName || attention.projectName || '';
      const title = displayChatTitle(session?.summary || session?.name || session?.title || attention.title || '');
      resolved.push({
        sessionId,
        projectId: project?.projectId || attention.projectId,
        projectName,
        title,
        provider: knownProvider(attention.provider),
        state: attention.state,
        unread: attention.unread,
        activityAt: recentActivityAt(attention, session),
        project,
        item: attention,
      });
      continue;
    }

    if (sessionEntry) {
      const { session, project } = sessionEntry;
      const rawUpdatedAt =
        session.lastPromptAt ||
        session.updated_at ||
        session.lastActivity ||
        session.createdAt ||
        session.created_at ||
        '';
      const title = displayChatTitle(session.summary || session.name || session.title || '');
      const provider = knownProvider(session.provider || session.__provider || '');
      const syntheticItem: AttentionItem = {
        sessionId,
        projectId: project.projectId,
        projectName: project.displayName,
        provider: provider ?? 'claude',
        title: title || null,
        state: 'done',
        reason: null,
        detail: null,
        updatedAt: typeof rawUpdatedAt === 'string' ? rawUpdatedAt : '',
        unread: false,
      };
      resolved.push({
        sessionId,
        projectId: project.projectId,
        projectName: project.displayName,
        title,
        provider,
        state: 'done',
        unread: false,
        activityAt: parseTimestampMs(rawUpdatedAt),
        project,
        item: syntheticItem,
      });
    }
  }

  return resolved;
}

export function computeBoardCounts(rows: readonly RecentChatRow[]): BoardCounts {
  let working = 0;
  let waiting = 0;
  let done = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.state === 'working') working++;
    else if (row.state === 'waiting') waiting++;
    else if (row.state === 'failed') failed++;
    else done++;
  }
  return { working, waiting, done, failed };
}

function matchesStatusFilter(row: RecentChatRow, filter: BoardStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'waiting') return row.state === 'waiting';
  if (filter === 'working') return row.state === 'working';
  return row.state === 'done' || row.state === 'failed';
}

export function groupRecentRowsByProject(input: {
  rows: readonly RecentChatRow[];
  projects: readonly Project[];
  config: HomeBoardConfig;
  filter: BoardStatusFilter;
  query?: string;
}): HomeBoardProjectGroup[] {
  const { rows, projects, config, filter } = input;
  const query = (input.query ?? '').trim().toLowerCase();
  const projectById = new Map(projects.map((p) => [p.projectId, p]));
  const pinnedProjects = new Set(config.pinnedProjectIds);
  const pinnedSessions = new Set(config.pinnedSessionIds);
  const effectiveProjectOrder = config.projectOrder.length > 0
    ? config.projectOrder
    : deriveProjectOrderFromRects(config.cardRects);
  const projectOrderIndex = new Map(effectiveProjectOrder.map((id, idx) => [id, idx]));

  const buckets = new Map<string, RecentChatRow[]>();
  for (const row of rows) {
    if (!matchesStatusFilter(row, filter)) continue;
    if (query) {
      const hitTitle = row.title.toLowerCase().includes(query);
      const hitProject = row.projectName.toLowerCase().includes(query);
      if (!hitTitle && !hitProject) continue;
    }
    const existing = buckets.get(row.projectId);
    if (existing) existing.push(row);
    else buckets.set(row.projectId, [row]);
  }

  const groups: HomeBoardProjectGroup[] = [];
  for (const [projectId, projectRows] of buckets.entries()) {
    const project = projectById.get(projectId) ?? projectRows[0]?.project ?? null;
    const sessionOrder = config.sessionOrderByProject[projectId] ?? [];
    const sessionOrderIndex = new Map(sessionOrder.map((id, idx) => [id, idx]));

    const sortedRows = [...projectRows].sort((a, b) => {
      const aPin = pinnedSessions.has(a.sessionId) ? 0 : 1;
      const bPin = pinnedSessions.has(b.sessionId) ? 0 : 1;
      if (aPin !== bPin) return aPin - bPin;

      const aOrd = sessionOrderIndex.get(a.sessionId);
      const bOrd = sessionOrderIndex.get(b.sessionId);
      if (aOrd !== undefined && bOrd !== undefined) return aOrd - bOrd;
      if (aOrd !== undefined) return -1;
      if (bOrd !== undefined) return 1;

      return b.activityAt - a.activityAt || a.sessionId.localeCompare(b.sessionId);
    });

    const waitingCount = sortedRows.filter((r) => r.state === 'waiting').length;
    const workingCount = sortedRows.filter((r) => r.state === 'working').length;
    const latestActivityAt = sortedRows.reduce((max, r) => Math.max(max, r.activityAt), 0);

    groups.push({
      projectId,
      projectName: project?.displayName || projectRows[0]?.projectName || projectId,
      project,
      pinned: pinnedProjects.has(projectId),
      waitingCount,
      workingCount,
      latestActivityAt,
      rows: sortedRows,
    });
  }

  const hasCustomProjectOrder = effectiveProjectOrder.length > 0;
  groups.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;

    if (hasCustomProjectOrder) {
      const aOrd = projectOrderIndex.get(a.projectId);
      const bOrd = projectOrderIndex.get(b.projectId);
      if (aOrd !== undefined && bOrd !== undefined) return aOrd - bOrd;
      if (aOrd !== undefined) return -1;
      if (bOrd !== undefined) return 1;
    }

    const aScore = (a.waitingCount > 0 ? 2 : 0) + (a.workingCount > 0 ? 1 : 0);
    const bScore = (b.waitingCount > 0 ? 2 : 0) + (b.workingCount > 0 ? 1 : 0);
    if (aScore !== bScore) return bScore - aScore;

    return b.latestActivityAt - a.latestActivityAt || a.projectName.localeCompare(b.projectName);
  });

  return groups;
}

export function fitCardRectToWidth(rect: CardRect, containerWidth: number): CardRect {
  const safeWidth = Math.max(CARD_MIN_W, containerWidth);
  const w = Math.min(rect.w, safeWidth);
  const x = Math.max(0, Math.min(rect.x, safeWidth - w));
  return { ...rect, x, w };
}

/**
 * Computes tidy non-overlapping starter rects for freeform cards using a
 * shortest-column masonry layout.
 */
export function computeDefaultCardRects(
  groups: readonly HomeBoardProjectGroup[],
  containerWidth: number,
  density: BoardDensity,
): Record<string, CardRect> {
  const gap = density === 'compact' ? 12 : 16;
  const preferredW = density === 'compact' ? 280 : density === 'spacious' ? 368 : 328;
  const headerH = density === 'compact' ? 40 : density === 'spacious' ? 50 : 44;
  const rowH = density === 'compact' ? 32 : density === 'spacious' ? 40 : 36;
  const safeWidth = Math.max(preferredW, containerWidth || 1080);

  const cols = Math.max(1, Math.min(3, Math.floor((safeWidth + gap) / (preferredW + gap))));
  const cardW = snapToGrid(Math.min(preferredW, (safeWidth - gap * (cols - 1)) / cols));
  const totalRowW = cols * cardW + (cols - 1) * gap;
  const startX = Math.max(0, snapToGrid((safeWidth - totalRowW) / 2));

  const colHeights = new Array<number>(cols).fill(0);
  const out: Record<string, CardRect> = {};

  for (const group of groups) {
    let bestCol = 0;
    for (let i = 1; i < cols; i++) {
      if (colHeights[i] < colHeights[bestCol]) bestCol = i;
    }

    const previewBonus = group.waitingCount > 0 || group.workingCount > 0 ? 22 : 0;
    const rawH = headerH + Math.max(1, Math.min(6, group.rows.length)) * rowH + previewBonus + 18;
    const minSnappedH = Math.ceil(CARD_MIN_H / CARD_SNAP) * CARD_SNAP;
    const cardH = Math.max(minSnappedH, Math.min(360, snapToGrid(rawH)));

    out[group.projectId] = {
      x: snapToGrid(startX + bestCol * (cardW + gap)),
      y: snapToGrid(colHeights[bestCol]),
      w: cardW,
      h: cardH,
    };

    colHeights[bestCol] += cardH + gap;
  }

  return out;
}

function rectsOverlap(a: CardRect, b: CardRect, pad: number): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Finds a non-overlapping spot on the freeform canvas for a newly appeared
 * project card so it never lands on top of manually arranged cards.
 */
export function findFreeCardRect(
  existingRects: readonly CardRect[],
  size: { w: number; h: number },
  containerWidth: number,
  density: BoardDensity,
): CardRect {
  const gap = density === 'compact' ? 12 : 16;
  const w = snapToGrid(Math.max(CARD_MIN_W, size.w));
  const h = snapToGrid(Math.max(CARD_MIN_H, size.h));

  if (existingRects.length === 0) {
    return { x: gap, y: 0, w, h };
  }

  let maxRight = Math.max(containerWidth || 1080, w + gap);
  let maxBottom = 0;
  for (const rect of existingRects) {
    maxRight = Math.max(maxRight, rect.x + rect.w);
    maxBottom = Math.max(maxBottom, rect.y + rect.h);
  }

  const colStep = snapToGrid(w + gap);
  const rowStep = snapToGrid(Math.max(48, Math.min(80, h / 2)));
  const maxX = Math.max(0, maxRight - w);
  const maxTryY = maxBottom + gap;

  for (let y = 0; y <= maxTryY; y += rowStep) {
    for (let x = gap; x <= maxX + CARD_SNAP; x += colStep) {
      const candidate: CardRect = { x: snapToGrid(Math.min(x, maxX)), y: snapToGrid(y), w, h };
      if (!existingRects.some((other) => rectsOverlap(candidate, other, gap - 2))) {
        return candidate;
      }
    }
  }

  return { x: gap, y: snapToGrid(maxBottom + gap), w, h };
}

export type BoardDensity = 'compact' | 'normal' | 'spacious';
export type BoardLayoutMode = 'freeform' | 'grid';
export type PulsePersistedMode = 'pinned' | 'closed';

export type CardRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type HomeBoardConfig = {
  /** Monotonic epoch ms timestamp of the last user edit (0 for default/legacy). */
  updatedAt: number;
  density: BoardDensity;
  showPreview: boolean;
  layoutMode: BoardLayoutMode;
  cardRects: Record<string, CardRect>;
  cardZOrder: string[];
  projectOrder: string[];
  sessionOrderByProject: Record<string, string[]>;
  pinnedProjectIds: string[];
  pinnedSessionIds: string[];
  pulseMode: PulsePersistedMode;
  pulseWidth: number;
};

export const HOME_BOARD_STORAGE_KEY = 'neo3-home-board-config';
export const HOME_BOARD_CONFIG_EVENT = 'neo3:home-board-config';
export const PULSE_MIN_WIDTH = 280;
export const PULSE_MAX_WIDTH = 440;
export const PULSE_DEFAULT_WIDTH = 332;

export const CARD_MIN_W = 240;
export const CARD_MAX_W = 820;
export const CARD_MIN_H = 110;
export const CARD_MAX_H = 760;
export const CARD_SNAP = 8;

/** Vertical tolerance (px) to treat cards as sitting on the same visual row. */
const VISUAL_ROW_TOLERANCE_PX = 80;

export const DEFAULT_HOME_BOARD_CONFIG: HomeBoardConfig = {
  updatedAt: 0,
  density: 'normal',
  showPreview: true,
  layoutMode: 'freeform',
  cardRects: {},
  cardZOrder: [],
  projectOrder: [],
  sessionOrderByProject: {},
  pinnedProjectIds: [],
  pinnedSessionIds: [],
  pulseMode: 'pinned',
  pulseWidth: PULSE_DEFAULT_WIDTH,
};

export function clampPulseWidth(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return PULSE_DEFAULT_WIDTH;
  return Math.round(Math.min(PULSE_MAX_WIDTH, Math.max(PULSE_MIN_WIDTH, numeric)));
}

export function snapToGrid(value: number, step: number = CARD_SNAP): number {
  if (!Number.isFinite(value)) return 0;
  const safeStep = step > 0 ? step : 1;
  return Math.round(value / safeStep) * safeStep;
}

export function clampCardRect(rect: Partial<CardRect>, fallback: CardRect): CardRect {
  const rawX = typeof rect.x === 'number' && Number.isFinite(rect.x) ? rect.x : fallback.x;
  const rawY = typeof rect.y === 'number' && Number.isFinite(rect.y) ? rect.y : fallback.y;
  const rawW = typeof rect.w === 'number' && Number.isFinite(rect.w) ? rect.w : fallback.w;
  const rawH = typeof rect.h === 'number' && Number.isFinite(rect.h) ? rect.h : fallback.h;

  return {
    x: Math.max(0, snapToGrid(rawX)),
    y: Math.max(0, snapToGrid(rawY)),
    w: Math.min(CARD_MAX_W, Math.max(CARD_MIN_W, snapToGrid(rawW))),
    h: Math.min(CARD_MAX_H, Math.max(CARD_MIN_H, snapToGrid(rawH))),
  };
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeOrderMap(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
    const clean = normalizeStringList(list);
    if (key.trim() && clean.length > 0) {
      out[key] = clean;
    }
  }
  return out;
}

function normalizeCardRects(value: unknown): Record<string, CardRect> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, CardRect> = {};
  const fallback: CardRect = { x: 0, y: 0, w: 328, h: 220 };
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!key.trim() || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    if (
      typeof raw.x !== 'number' ||
      typeof raw.y !== 'number' ||
      typeof raw.w !== 'number' ||
      typeof raw.h !== 'number'
    ) {
      continue;
    }
    out[key] = clampCardRect({ x: raw.x, y: raw.y, w: raw.w, h: raw.h }, fallback);
  }
  return out;
}

export function normalizeHomeBoardConfig(raw: unknown): HomeBoardConfig | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const density: BoardDensity =
    obj.density === 'compact' || obj.density === 'normal' || obj.density === 'spacious'
      ? obj.density
      : DEFAULT_HOME_BOARD_CONFIG.density;
  const layoutMode: BoardLayoutMode =
    obj.layoutMode === 'freeform' || obj.layoutMode === 'grid'
      ? obj.layoutMode
      : DEFAULT_HOME_BOARD_CONFIG.layoutMode;
  const pulseMode: PulsePersistedMode =
    obj.pulseMode === 'pinned' || obj.pulseMode === 'closed'
      ? obj.pulseMode
      : DEFAULT_HOME_BOARD_CONFIG.pulseMode;

  const rawUpdatedAt = obj.updatedAt;
  const updatedAt =
    typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0
      ? Math.floor(rawUpdatedAt)
      : 0;

  return {
    updatedAt,
    density,
    showPreview: typeof obj.showPreview === 'boolean' ? obj.showPreview : DEFAULT_HOME_BOARD_CONFIG.showPreview,
    layoutMode,
    cardRects: normalizeCardRects(obj.cardRects),
    cardZOrder: normalizeStringList(obj.cardZOrder),
    projectOrder: normalizeStringList(obj.projectOrder),
    sessionOrderByProject: normalizeOrderMap(obj.sessionOrderByProject),
    pinnedProjectIds: normalizeStringList(obj.pinnedProjectIds),
    pinnedSessionIds: normalizeStringList(obj.pinnedSessionIds),
    pulseMode,
    pulseWidth: clampPulseWidth(obj.pulseWidth),
  };
}

export function hasCustomHomeBoardState(config: HomeBoardConfig): boolean {
  return (
    Object.keys(config.cardRects).length > 0 ||
    config.projectOrder.length > 0 ||
    Object.keys(config.sessionOrderByProject).length > 0 ||
    config.pinnedProjectIds.length > 0 ||
    config.pinnedSessionIds.length > 0 ||
    config.density !== DEFAULT_HOME_BOARD_CONFIG.density ||
    config.showPreview !== DEFAULT_HOME_BOARD_CONFIG.showPreview ||
    config.layoutMode !== DEFAULT_HOME_BOARD_CONFIG.layoutMode ||
    config.pulseMode !== DEFAULT_HOME_BOARD_CONFIG.pulseMode ||
    config.pulseWidth !== DEFAULT_HOME_BOARD_CONFIG.pulseWidth
  );
}

/** Stamps a strictly increasing `updatedAt` ms timestamp onto a mutated config. */
export function stampHomeBoardConfig(
  previous: HomeBoardConfig,
  next: HomeBoardConfig,
  nowMs: number = Date.now(),
): HomeBoardConfig {
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : 1;
  const updatedAt = Math.max(safeNow, previous.updatedAt + 1);
  return { ...next, updatedAt };
}

/**
 * Decides whether an incoming server config should replace the local one.
 * Newer `updatedAt` always wins; older `updatedAt` never overwrites newer state.
 */
export function shouldAdoptIncomingHomeBoardConfig(
  current: HomeBoardConfig,
  incoming: HomeBoardConfig,
  options: { preferIncomingOnTie?: boolean } = {},
): boolean {
  if (JSON.stringify(current) === JSON.stringify(incoming)) {
    return false;
  }
  if (incoming.updatedAt > current.updatedAt) {
    return true;
  }
  if (incoming.updatedAt < current.updatedAt) {
    return false;
  }
  // Equal timestamps (usually legacy 0 vs 0): prefer non-empty state, or server on clean pull.
  if (hasCustomHomeBoardState(incoming) && !hasCustomHomeBoardState(current)) {
    return true;
  }
  if (hasCustomHomeBoardState(current) && !hasCustomHomeBoardState(incoming)) {
    return false;
  }
  return Boolean(options.preferIncomingOnTie);
}

/**
 * Derives a natural top-to-bottom, left-to-right project order from freeform
 * `cardRects` so mobile and grid views follow the user's desktop arrangement.
 */
export function deriveProjectOrderFromRects(cardRects: Record<string, CardRect>): string[] {
  const entries = Object.entries(cardRects);
  if (entries.length === 0) return [];

  const byY = [...entries].sort((a, b) => a[1].y - b[1].y || a[1].x - b[1].x || a[0].localeCompare(b[0]));
  const rows: Array<{ topY: number; items: Array<[string, CardRect]> }> = [];

  for (const entry of byY) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && entry[1].y - lastRow.topY <= VISUAL_ROW_TOLERANCE_PX) {
      lastRow.items.push(entry);
    } else {
      rows.push({ topY: entry[1].y, items: [entry] });
    }
  }

  const ordered: string[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a[1].x - b[1].x || a[1].y - b[1].y || a[0].localeCompare(b[0]));
    for (const [projectId] of row.items) {
      ordered.push(projectId);
    }
  }
  return ordered;
}

export function readStoredHomeBoardConfig(): HomeBoardConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_HOME_BOARD_CONFIG, cardRects: {}, sessionOrderByProject: {} };
  }
  try {
    const raw = window.localStorage.getItem(HOME_BOARD_STORAGE_KEY);
    return normalizeHomeBoardConfig(raw) ?? { ...DEFAULT_HOME_BOARD_CONFIG, cardRects: {}, sessionOrderByProject: {} };
  } catch {
    return { ...DEFAULT_HOME_BOARD_CONFIG, cardRects: {}, sessionOrderByProject: {} };
  }
}

export function writeStoredHomeBoardConfig(config: HomeBoardConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HOME_BOARD_STORAGE_KEY, JSON.stringify(config));
    window.dispatchEvent(new CustomEvent(HOME_BOARD_CONFIG_EVENT, { detail: config }));
  } catch {
    // Ignore storage quota or privacy errors.
  }
}

export function subscribeHomeBoardConfig(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handleStorage = (event: StorageEvent) => {
    if (event.key === HOME_BOARD_STORAGE_KEY) onChange();
  };
  window.addEventListener(HOME_BOARD_CONFIG_EVENT, onChange);
  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener(HOME_BOARD_CONFIG_EVENT, onChange);
    window.removeEventListener('storage', handleStorage);
  };
}

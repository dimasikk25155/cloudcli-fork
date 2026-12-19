export type BoardDensity = 'compact' | 'normal' | 'spacious';
export type PulsePersistedMode = 'pinned' | 'closed';

export type HomeBoardConfig = {
  density: BoardDensity;
  showPreview: boolean;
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

export const DEFAULT_HOME_BOARD_CONFIG: HomeBoardConfig = {
  density: 'normal',
  showPreview: true,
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
  const pulseMode: PulsePersistedMode =
    obj.pulseMode === 'pinned' || obj.pulseMode === 'closed'
      ? obj.pulseMode
      : DEFAULT_HOME_BOARD_CONFIG.pulseMode;

  return {
    density,
    showPreview: typeof obj.showPreview === 'boolean' ? obj.showPreview : DEFAULT_HOME_BOARD_CONFIG.showPreview,
    projectOrder: normalizeStringList(obj.projectOrder),
    sessionOrderByProject: normalizeOrderMap(obj.sessionOrderByProject),
    pinnedProjectIds: normalizeStringList(obj.pinnedProjectIds),
    pinnedSessionIds: normalizeStringList(obj.pinnedSessionIds),
    pulseMode,
    pulseWidth: clampPulseWidth(obj.pulseWidth),
  };
}

export function readStoredHomeBoardConfig(): HomeBoardConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_HOME_BOARD_CONFIG, sessionOrderByProject: {} };
  }
  try {
    const raw = window.localStorage.getItem(HOME_BOARD_STORAGE_KEY);
    return normalizeHomeBoardConfig(raw) ?? { ...DEFAULT_HOME_BOARD_CONFIG, sessionOrderByProject: {} };
  } catch {
    return { ...DEFAULT_HOME_BOARD_CONFIG, sessionOrderByProject: {} };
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

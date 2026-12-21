import { authenticatedFetch } from './api';

export type BreakdownRange = 'week' | 'today' | '7d' | '30d';

export type SessionBreakdownItem = {
  sessionId: string;
  title: string | null;
  model: string | null;
  provider: string | null;
  runs: number;
  tokens: number;
  outputTokens: number;
  costUsd: number;
  priced: boolean;
  sharePct: number;
  weeklyLimitPct: number | null;
  thirdPartyLimitPct: number | null;
  lastActivity: string;
};

export type ProjectBreakdownItem = {
  project: string;
  projectPath: string | null;
  runs: number;
  tokens: number;
  outputTokens: number;
  costUsd: number;
  priced: boolean;
  sharePct: number;
  weeklyLimitPct: number | null;
  thirdPartyLimitPct: number | null;
  sessions: SessionBreakdownItem[];
};

export type UserBreakdownItem = {
  userId: number | null;
  username: string;
  isAdmin: boolean;
  runs: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  priced: boolean;
  sharePct: number;
  weeklyLimitPct: number | null;
  thirdPartyLimitPct: number | null;
  projects: ProjectBreakdownItem[];
};

export type PoolLimitSummary = {
  weeklyUsedPct: number | null;
  weeklyRemainingPct: number | null;
  fiveHourUsedPct: number | null;
  fiveHourRemainingPct: number | null;
  weeklyResetsAt: string | null;
  fiveHourResetsAt: string | null;
  estimatedWeeklyBudgetUsd: number | null;
};

export type UsageBreakdownData = {
  range: BreakdownRange;
  window: {
    label: string;
    fromIso: string;
    toIso: string;
    resetsAt: string | null;
  };
  limits: {
    gemini: PoolLimitSummary | null;
    thirdParty: PoolLimitSummary | null;
  };
  totals: {
    runs: number;
    tokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    costUsd: number;
    priced: boolean;
    weeklyLimitPct: number | null;
    thirdPartyLimitPct: number | null;
  };
  users: UserBreakdownItem[];
};

export async function fetchUsageBreakdown(
  range: BreakdownRange = 'week',
  options: { refresh?: boolean } = {},
): Promise<UsageBreakdownData> {
  const params = new URLSearchParams({ range });
  if (options.refresh) {
    params.set('refresh', '1');
  }
  const response = await authenticatedFetch(`/api/usage/breakdown?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`Не удалось загрузить разбивку расхода (${response.status})`);
  }
  return (await response.json()) as UsageBreakdownData;
}

/** Formats a percentage of the weekly subscription limit (`52.4%`, `<0.1%`, `0%`). */
export function formatLimitPct(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  if (value <= 0) return '0%';
  if (value < 0.1) return '<0.1%';
  if (value >= 100) return `${Math.round(value)}%`;
  return `${value.toFixed(1)}%`;
}

/** Formats a reset timestamp in Moscow time (`24 дек, 14:29 МСК` or `13:00 МСК` if today). */
export function formatResetMsk(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const dayNow = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' });
  const dayTarget = date.toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' });
  const timeStr = date.toLocaleTimeString('ru-RU', {
    timeZone: 'Europe/Moscow',
    hour: '2-digit',
    minute: '2-digit',
  });
  if (dayTarget === dayNow) {
    return `${timeStr} МСК`;
  }
  const dateStr = date.toLocaleDateString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: 'numeric',
    month: 'short',
  });
  return `${dateStr}, ${timeStr}`;
}

/** Formats last session activity compactly in Moscow time. */
export function formatActivityMsk(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const dayNow = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' });
  const dayTarget = date.toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' });
  const timeStr = date.toLocaleTimeString('ru-RU', {
    timeZone: 'Europe/Moscow',
    hour: '2-digit',
    minute: '2-digit',
  });
  if (dayTarget === dayNow) {
    return `сегодня ${timeStr}`;
  }
  const dateStr = date.toLocaleDateString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: 'numeric',
    month: 'short',
  });
  return `${dateStr}, ${timeStr}`;
}

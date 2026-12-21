import path from 'node:path';

import { getConnection } from '@/modules/database/index.js';
import type { GeminiUsageSnapshot } from '@/modules/providers/list/gemini/gemini-limits.js';
import { getGeminiUsage } from '@/modules/providers/index.js';

import { moscowDay } from './moscow-day.js';
import type { UsageHistoryDay, SessionUsage } from './session-usage.js';
import { estimateCostUsd, type TokenBreakdown } from './token-pricing.js';

export type BreakdownRange = 'week' | 'today' | '7d' | '30d';

export type AuditUsageRawRow = {
  ts: string;
  dayMsk: string;
  userId: number | null;
  username: string | null;
  userRole: string | null;
  projectPath: string | null;
  sessionId: string | null;
  provider: string | null;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  costMicroUsd: number;
};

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
  /** Estimated share of the Gemini Models weekly subscription limit (0..100). */
  weeklyLimitPct: number | null;
  /** Estimated share of the Claude/GPT 3p weekly limit when applicable. */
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

export type UsageBreakdownResult = {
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

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function parseBreakdownRange(raw: unknown): BreakdownRange {
  if (raw === 'today' || raw === '7d' || raw === '30d' || raw === 'week') {
    return raw;
  }
  return 'week';
}

/**
 * Classifies which Antigravity subscription pool a row draws from:
 * - `gemini`     -> Gemini Models (Neon, Carbon, Hydrogen, Helium, Orchestrator)
 * - `thirdParty` -> Claude & GPT models billed via the Antigravity subscription
 * - `null`       -> separate providers (direct Claude, Grok, Codex, etc.)
 */
export function classifyAntigravityPool(
  provider: string | null | undefined,
  model: string | null | undefined,
): 'gemini' | 'thirdParty' | null {
  if ((provider || '').toLowerCase() !== 'gemini') {
    return null;
  }
  const m = (model || '').toLowerCase();
  if (m.startsWith('claude-') || m.startsWith('gpt-') || m.startsWith('o3') || m.startsWith('o4')) {
    return 'thirdParty';
  }
  return 'gemini';
}

function rowBreakdown(row: AuditUsageRawRow): TokenBreakdown {
  return {
    inputTokens: Math.max(0, row.tokensIn || 0),
    outputTokens: Math.max(0, row.tokensOut || 0),
    cacheReadTokens: Math.max(0, row.cacheRead || 0),
    cacheWrite5mTokens: Math.max(0, row.cacheWrite5m || 0),
    cacheWrite1hTokens: Math.max(0, row.cacheWrite1h || 0),
  };
}

function rowTotalTokens(row: AuditUsageRawRow): number {
  return (
    Math.max(0, row.tokensIn || 0)
    + Math.max(0, row.tokensOut || 0)
    + Math.max(0, row.cacheRead || 0)
    + Math.max(0, row.cacheWrite5m || 0)
    + Math.max(0, row.cacheWrite1h || 0)
  );
}

/**
 * Computes honest API-rate USD for one audit row. Always prefers live rates
 * from `token-pricing.ts` so historical Gemini rows (recorded before rates were
 * added, when `cost_micro_usd` was 0) are priced accurately on the fly.
 */
export function computeAuditRowCostUsd(row: AuditUsageRawRow): { costUsd: number; priced: boolean } {
  const estimate = estimateCostUsd(rowBreakdown(row), row.model);
  if (estimate) {
    return { costUsd: estimate.totalUsd, priced: true };
  }
  if (Number.isFinite(row.costMicroUsd) && row.costMicroUsd > 0) {
    return { costUsd: row.costMicroUsd / 1_000_000, priced: true };
  }
  return { costUsd: 0, priced: false };
}

function moscowDayStartIso(dayStr: string): string {
  // Moscow is permanently UTC+3 (no DST since 2014).
  return new Date(`${dayStr}T00:00:00+03:00`).toISOString();
}

function shiftMoscowDay(dayStr: string, deltaDays: number): string {
  const [y, m, d] = dayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function roundPct(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 10) / 10;
}

function projectDisplayName(projectPath: string | null): string {
  if (!projectPath || !projectPath.trim()) return 'Без проекта';
  const base = path.basename(projectPath.replace(/[\\/]+$/, ''));
  return base || projectPath;
}

function cleanSessionTitle(raw: string | null | undefined, sessionId: string): string | null {
  const name = raw?.trim();
  if (!name || name === 'Untitled Claude Session' || name === sessionId) {
    return null;
  }
  return name;
}

export type BuildBreakdownOptions = {
  range: BreakdownRange;
  /** Rows covering at least the selected range AND the current weekly pool windows. */
  allRows: AuditUsageRawRow[];
  /** Optional filter applied after pool calibration (so teammates don't see others). */
  filterRow?: (row: AuditUsageRawRow) => boolean;
  sessionTitles?: Map<string, string>;
  geminiUsage?: GeminiUsageSnapshot | null;
  now?: Date;
};

/**
 * Pure aggregation engine for `GET /api/usage/breakdown`.
 *
 * Calibrates `weeklyLimitPct` against the live Antigravity weekly pool meter
 * using the full workspace rows (because quota is shared across all users),
 * then applies any per-user visibility filter before building the
 * User -> Project -> Session tree.
 */
export function buildUsageBreakdownFromRows(options: BuildBreakdownOptions): UsageBreakdownResult {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const todayMsk = moscowDay(now.toISOString());
  const geminiPool = options.geminiUsage?.pools?.gemini ?? null;
  const thirdPartyPool = options.geminiUsage?.pools?.thirdParty ?? null;

  const geminiWeeklyResetsAt = geminiPool?.sevenDay?.resetsAt ?? null;
  const thirdPartyWeeklyResetsAt = thirdPartyPool?.sevenDay?.resetsAt ?? null;

  // Weekly pool windows derived directly from Google's reset timestamps.
  const geminiWeekStartIso = geminiWeeklyResetsAt
    ? new Date(Date.parse(geminiWeeklyResetsAt) - SEVEN_DAYS_MS).toISOString()
    : moscowDayStartIso(shiftMoscowDay(todayMsk, -6));
  const thirdPartyWeekStartIso = thirdPartyWeeklyResetsAt
    ? new Date(Date.parse(thirdPartyWeeklyResetsAt) - SEVEN_DAYS_MS).toISOString()
    : moscowDayStartIso(shiftMoscowDay(todayMsk, -6));

  // Calibrate USD -> % of weekly limit on ALL rows inside each pool's active 7-day window.
  let geminiWeekUsd = 0;
  let thirdPartyWeekUsd = 0;
  for (const row of options.allRows) {
    const pool = classifyAntigravityPool(row.provider, row.model);
    if (!pool) continue;
    const { costUsd } = computeAuditRowCostUsd(row);
    if (costUsd <= 0) continue;
    if (pool === 'gemini' && row.ts >= geminiWeekStartIso) {
      geminiWeekUsd += costUsd;
    } else if (pool === 'thirdParty' && row.ts >= thirdPartyWeekStartIso) {
      thirdPartyWeekUsd += costUsd;
    }
  }

  const geminiWeeklyUsedPct = geminiPool?.sevenDay?.utilization ?? null;
  const thirdPartyWeeklyUsedPct = thirdPartyPool?.sevenDay?.utilization ?? null;

  const usdPerGeminiPct =
    geminiWeeklyUsedPct !== null && geminiWeeklyUsedPct > 0 && geminiWeekUsd > 0
      ? geminiWeekUsd / geminiWeeklyUsedPct
      : null;
  const usdPerThirdPartyPct =
    thirdPartyWeeklyUsedPct !== null && thirdPartyWeeklyUsedPct > 0 && thirdPartyWeekUsd > 0
      ? thirdPartyWeekUsd / thirdPartyWeeklyUsedPct
      : null;

  // Determine active display window.
  let fromIso: string;
  let windowLabel: string;
  let windowResetsAt: string | null = null;
  if (options.range === 'today') {
    fromIso = moscowDayStartIso(todayMsk);
    windowLabel = 'Сегодня';
  } else if (options.range === '7d') {
    fromIso = moscowDayStartIso(shiftMoscowDay(todayMsk, -6));
    windowLabel = 'Последние 7 дней';
  } else if (options.range === '30d') {
    fromIso = moscowDayStartIso(shiftMoscowDay(todayMsk, -29));
    windowLabel = 'Последние 30 дней';
  } else {
    fromIso = geminiWeekStartIso;
    windowLabel = geminiWeeklyResetsAt ? 'Текущая неделя лимита' : 'Последние 7 дней';
    windowResetsAt = geminiWeeklyResetsAt;
  }

  const visibleRows = options.allRows.filter((row) => {
    if (row.ts < fromIso) return false;
    if (options.filterRow && !options.filterRow(row)) return false;
    return true;
  });

  type SessionAcc = {
    sessionId: string;
    title: string | null;
    provider: string | null;
    modelTokens: Map<string, number>;
    runs: number;
    tokens: number;
    outputTokens: number;
    costUsd: number;
    priced: boolean;
    geminiUsd: number;
    thirdPartyUsd: number;
    lastActivity: string;
  };
  type ProjectAcc = {
    project: string;
    projectPath: string | null;
    runs: number;
    tokens: number;
    outputTokens: number;
    costUsd: number;
    priced: boolean;
    geminiUsd: number;
    thirdPartyUsd: number;
    sessions: Map<string, SessionAcc>;
  };
  type UserAcc = {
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
    geminiUsd: number;
    thirdPartyUsd: number;
    projects: Map<string, ProjectAcc>;
  };

  const usersMap = new Map<string, UserAcc>();
  let totalRuns = 0;
  let totalTokens = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCostUsd = 0;
  let totalPriced = false;
  let totalGeminiUsd = 0;
  let totalThirdPartyUsd = 0;

  for (const row of visibleRows) {
    const tokens = rowTotalTokens(row);
    const { costUsd, priced } = computeAuditRowCostUsd(row);
    const pool = classifyAntigravityPool(row.provider, row.model);
    const gUsd = pool === 'gemini' ? costUsd : 0;
    const tpUsd = pool === 'thirdParty' ? costUsd : 0;

    totalRuns += 1;
    totalTokens += tokens;
    totalInput += Math.max(0, row.tokensIn || 0);
    totalOutput += Math.max(0, row.tokensOut || 0);
    totalCacheRead += Math.max(0, row.cacheRead || 0);
    totalCostUsd += costUsd;
    if (priced) totalPriced = true;
    totalGeminiUsd += gUsd;
    totalThirdPartyUsd += tpUsd;

    const userKey = row.userId !== null ? `id:${row.userId}` : 'unknown';
    let userAcc = usersMap.get(userKey);
    if (!userAcc) {
      userAcc = {
        userId: row.userId,
        username: row.username?.trim() || (row.userId !== null ? `user-${row.userId}` : 'system'),
        isAdmin: row.userRole === 'admin',
        runs: 0,
        tokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        priced: false,
        geminiUsd: 0,
        thirdPartyUsd: 0,
        projects: new Map(),
      };
      usersMap.set(userKey, userAcc);
    }
    userAcc.runs += 1;
    userAcc.tokens += tokens;
    userAcc.inputTokens += Math.max(0, row.tokensIn || 0);
    userAcc.outputTokens += Math.max(0, row.tokensOut || 0);
    userAcc.cacheReadTokens += Math.max(0, row.cacheRead || 0);
    userAcc.costUsd += costUsd;
    if (priced) userAcc.priced = true;
    userAcc.geminiUsd += gUsd;
    userAcc.thirdPartyUsd += tpUsd;

    const projPath = row.projectPath?.trim() || null;
    const projKey = projPath ?? '__no_project__';
    let projAcc = userAcc.projects.get(projKey);
    if (!projAcc) {
      projAcc = {
        project: projectDisplayName(projPath),
        projectPath: projPath,
        runs: 0,
        tokens: 0,
        outputTokens: 0,
        costUsd: 0,
        priced: false,
        geminiUsd: 0,
        thirdPartyUsd: 0,
        sessions: new Map(),
      };
      userAcc.projects.set(projKey, projAcc);
    }
    projAcc.runs += 1;
    projAcc.tokens += tokens;
    projAcc.outputTokens += Math.max(0, row.tokensOut || 0);
    projAcc.costUsd += costUsd;
    if (priced) projAcc.priced = true;
    projAcc.geminiUsd += gUsd;
    projAcc.thirdPartyUsd += tpUsd;

    const sid = row.sessionId?.trim() || '__no_session__';
    let sessAcc = projAcc.sessions.get(sid);
    if (!sessAcc) {
      sessAcc = {
        sessionId: sid,
        title: cleanSessionTitle(options.sessionTitles?.get(sid), sid),
        provider: row.provider,
        modelTokens: new Map(),
        runs: 0,
        tokens: 0,
        outputTokens: 0,
        costUsd: 0,
        priced: false,
        geminiUsd: 0,
        thirdPartyUsd: 0,
        lastActivity: row.ts,
      };
      projAcc.sessions.set(sid, sessAcc);
    }
    sessAcc.runs += 1;
    sessAcc.tokens += tokens;
    sessAcc.outputTokens += Math.max(0, row.tokensOut || 0);
    sessAcc.costUsd += costUsd;
    if (priced) sessAcc.priced = true;
    sessAcc.geminiUsd += gUsd;
    sessAcc.thirdPartyUsd += tpUsd;
    if (row.ts > sessAcc.lastActivity) {
      sessAcc.lastActivity = row.ts;
    }
    if (row.model) {
      sessAcc.modelTokens.set(row.model, (sessAcc.modelTokens.get(row.model) ?? 0) + tokens);
    }
  }

  // Share basis: prefer USD when priced (accurate across cheap/expensive models),
  // fall back to tokens if nothing in the window has published rates.
  const shareDenominator = totalCostUsd > 0 ? totalCostUsd : totalTokens;
  const computeShare = (costUsd: number, tokens: number): number => {
    if (shareDenominator <= 0) return 0;
    const num = totalCostUsd > 0 ? costUsd : tokens;
    return Math.round((num / shareDenominator) * 1000) / 10;
  };
  const toGeminiPct = (gUsd: number): number | null =>
    usdPerGeminiPct && gUsd > 0 ? roundPct(gUsd / usdPerGeminiPct) : usdPerGeminiPct ? 0 : null;
  const toThirdPartyPct = (tpUsd: number): number | null =>
    usdPerThirdPartyPct && tpUsd > 0 ? roundPct(tpUsd / usdPerThirdPartyPct) : null;

  const sortByLoad = <T extends { costUsd: number; tokens: number }>(a: T, b: T): number =>
    b.costUsd - a.costUsd || b.tokens - a.tokens;

  const users: UserBreakdownItem[] = [...usersMap.values()]
    .map((u) => {
      const projects: ProjectBreakdownItem[] = [...u.projects.values()]
        .map((p) => {
          const sessions: SessionBreakdownItem[] = [...p.sessions.values()]
            .map((s) => {
              const topModel = [...s.modelTokens.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
              return {
                sessionId: s.sessionId,
                title: s.title,
                model: topModel,
                provider: s.provider,
                runs: s.runs,
                tokens: s.tokens,
                outputTokens: s.outputTokens,
                costUsd: s.costUsd,
                priced: s.priced,
                sharePct: computeShare(s.costUsd, s.tokens),
                weeklyLimitPct: toGeminiPct(s.geminiUsd),
                thirdPartyLimitPct: toThirdPartyPct(s.thirdPartyUsd),
                lastActivity: s.lastActivity,
              };
            })
            .sort(sortByLoad);

          return {
            project: p.project,
            projectPath: p.projectPath,
            runs: p.runs,
            tokens: p.tokens,
            outputTokens: p.outputTokens,
            costUsd: p.costUsd,
            priced: p.priced,
            sharePct: computeShare(p.costUsd, p.tokens),
            weeklyLimitPct: toGeminiPct(p.geminiUsd),
            thirdPartyLimitPct: toThirdPartyPct(p.thirdPartyUsd),
            sessions,
          };
        })
        .sort(sortByLoad);

      return {
        userId: u.userId,
        username: u.username,
        isAdmin: u.isAdmin,
        runs: u.runs,
        tokens: u.tokens,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cacheReadTokens: u.cacheReadTokens,
        costUsd: u.costUsd,
        priced: u.priced,
        sharePct: computeShare(u.costUsd, u.tokens),
        weeklyLimitPct: toGeminiPct(u.geminiUsd),
        thirdPartyLimitPct: toThirdPartyPct(u.thirdPartyUsd),
        projects,
      };
    })
    .sort(sortByLoad);

  const buildPoolSummary = (
    pool: typeof geminiPool,
    usdPerPct: number | null,
  ): PoolLimitSummary | null => {
    if (!pool) return null;
    return {
      weeklyUsedPct: pool.sevenDay?.utilization ?? null,
      weeklyRemainingPct: pool.sevenDay?.remainingPct ?? null,
      fiveHourUsedPct: pool.fiveHour?.utilization ?? null,
      fiveHourRemainingPct: pool.fiveHour?.remainingPct ?? null,
      weeklyResetsAt: pool.sevenDay?.resetsAt ?? null,
      fiveHourResetsAt: pool.fiveHour?.resetsAt ?? null,
      estimatedWeeklyBudgetUsd: usdPerPct !== null ? Math.round(usdPerPct * 100) : null,
    };
  };

  return {
    range: options.range,
    window: {
      label: windowLabel,
      fromIso,
      toIso: nowIso,
      resetsAt: windowResetsAt,
    },
    limits: {
      gemini: buildPoolSummary(geminiPool, usdPerGeminiPct),
      thirdParty: buildPoolSummary(thirdPartyPool, usdPerThirdPartyPct),
    },
    totals: {
      runs: totalRuns,
      tokens: totalTokens,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cacheReadTokens: totalCacheRead,
      costUsd: totalCostUsd,
      priced: totalPriced,
      weeklyLimitPct: toGeminiPct(totalGeminiUsd),
      thirdPartyLimitPct: toThirdPartyPct(totalThirdPartyUsd),
    },
    users,
  };
}

function queryAuditRowsSince(fromIso: string): AuditUsageRawRow[] {
  const db = getConnection();
  return db
    .prepare(
      `SELECT
         a.ts              AS ts,
         a.day_msk         AS dayMsk,
         a.user_id         AS userId,
         u.username        AS username,
         u.role            AS userRole,
         a.project_path    AS projectPath,
         a.session_id      AS sessionId,
         a.provider        AS provider,
         a.model           AS model,
         a.tokens_in       AS tokensIn,
         a.tokens_out      AS tokensOut,
         a.cache_read      AS cacheRead,
         a.cache_write_5m  AS cacheWrite5m,
         a.cache_write_1h  AS cacheWrite1h,
         a.cost_micro_usd  AS costMicroUsd
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.event IN ('run.finish', 'run.error')
         AND (a.tokens_in + a.tokens_out + a.cache_read + a.cache_write_5m + a.cache_write_1h) > 0
         AND a.ts >= ?
       ORDER BY a.ts ASC`,
    )
    .all(fromIso) as AuditUsageRawRow[];
}

function loadSessionTitlesMap(sessionIds: string[]): Map<string, string> {
  const titles = new Map<string, string>();
  const unique = [...new Set(sessionIds.filter((id) => id && id !== '__no_session__'))];
  if (unique.length === 0) return titles;

  const db = getConnection();
  const chunkSize = 400;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT session_id, provider_session_id, custom_name
         FROM sessions
         WHERE custom_name IS NOT NULL AND custom_name != ''
           AND (session_id IN (${placeholders}) OR provider_session_id IN (${placeholders}))`,
      )
      .all(...chunk, ...chunk) as Array<{
        session_id: string;
        provider_session_id: string | null;
        custom_name: string;
      }>;
    for (const r of rows) {
      if (r.session_id && !titles.has(r.session_id)) {
        titles.set(r.session_id, r.custom_name);
      }
      if (r.provider_session_id && !titles.has(r.provider_session_id)) {
        titles.set(r.provider_session_id, r.custom_name);
      }
    }
  }
  return titles;
}

export async function getUsageBreakdown(options: {
  range?: BreakdownRange;
  forceLimitsRefresh?: boolean;
  /** When set, only this user's rows inside allowedPaths are returned. */
  restrictToUserId?: number | null;
  allowedProjectPaths?: string[] | null;
}): Promise<UsageBreakdownResult> {
  const range = options.range ?? 'week';
  const now = new Date();
  const todayMsk = moscowDay(now.toISOString());

  let geminiUsage: GeminiUsageSnapshot | null = null;
  try {
    geminiUsage = await getGeminiUsage({ force: Boolean(options.forceLimitsRefresh) });
  } catch {
    geminiUsage = null;
  }

  // Ensure the SQL fetch covers the widest needed window (selected range OR active weekly pool).
  const lookbackDays = range === '30d' ? 31 : 10;
  const earliestIso = moscowDayStartIso(shiftMoscowDay(todayMsk, -lookbackDays));
  const allRows = queryAuditRowsSince(earliestIso);

  const sessionIds = allRows.map((r) => r.sessionId).filter((id): id is string => Boolean(id));
  const sessionTitles = loadSessionTitlesMap(sessionIds);

  let filterRow: ((row: AuditUsageRawRow) => boolean) | undefined;
  if (options.restrictToUserId != null) {
    const uid = options.restrictToUserId;
    const paths = options.allowedProjectPaths ?? [];
    filterRow = (row) => {
      if (row.userId !== uid) return false;
      if (!row.projectPath) return false;
      return paths.some((root) => row.projectPath === root || row.projectPath!.startsWith(`${root}/`));
    };
  }

  return buildUsageBreakdownFromRows({
    range,
    allRows,
    filterRow,
    sessionTitles,
    geminiUsage,
    now,
  });
}

/**
 * Fast SQL-backed replacement for the 2.5GB disk scan in `/api/usage/history`.
 * Covers every provider recorded in `audit_log` (Gemini, Claude, Grok, Codex)
 * and prices Gemini 4 / Claude / Grok through `token-pricing.ts`.
 */
export function getUsageHistoryFromAudit(daysBack = 30, now: Date = new Date()): UsageHistoryDay[] {
  const todayMsk = moscowDay(now.toISOString());
  const fromIso = moscowDayStartIso(shiftMoscowDay(todayMsk, -(daysBack - 1)));
  const rows = queryAuditRowsSince(fromIso);
  if (rows.length === 0) return [];

  const sessionTitles = loadSessionTitlesMap(
    rows.map((r) => r.sessionId).filter((id): id is string => Boolean(id)),
  );

  type Bucket = {
    day: string;
    sessionId: string;
    projectPath: string | null;
    tokens: number;
    output: number;
    costUsd: number;
    priced: boolean;
    lastActivity: string;
    modelTokens: Map<string, number>;
  };

  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    const sid = row.sessionId?.trim() || 'unknown';
    const key = `${sid}::${row.dayMsk}`;
    const tokens = rowTotalTokens(row);
    const { costUsd, priced } = computeAuditRowCostUsd(row);

    let b = buckets.get(key);
    if (!b) {
      b = {
        day: row.dayMsk,
        sessionId: sid,
        projectPath: row.projectPath,
        tokens: 0,
        output: 0,
        costUsd: 0,
        priced: false,
        lastActivity: row.ts,
        modelTokens: new Map(),
      };
      buckets.set(key, b);
    }
    b.tokens += tokens;
    b.output += Math.max(0, row.tokensOut || 0);
    if (priced) {
      b.costUsd += costUsd;
      b.priced = true;
    }
    if (row.ts > b.lastActivity) b.lastActivity = row.ts;
    if (!b.projectPath && row.projectPath) b.projectPath = row.projectPath;
    if (row.model) {
      b.modelTokens.set(row.model, (b.modelTokens.get(row.model) ?? 0) + tokens);
    }
  }

  const byDay = new Map<string, SessionUsage[]>();
  for (const b of buckets.values()) {
    const topModel = [...b.modelTokens.entries()].sort((a, b2) => b2[1] - a[1])[0]?.[0] ?? null;
    const item: SessionUsage = {
      day: b.day,
      project: projectDisplayName(b.projectPath),
      projectPath: b.projectPath,
      sessionId: b.sessionId,
      title: cleanSessionTitle(sessionTitles.get(b.sessionId), b.sessionId),
      tokens: b.tokens,
      output: b.output,
      model: topModel,
      lastActivity: b.lastActivity,
      costUsd: b.priced ? b.costUsd : null,
    };
    const list = byDay.get(b.day);
    if (list) list.push(item);
    else byDay.set(b.day, [item]);
  }

  return [...byDay.entries()]
    .map(([day, sessions]) => {
      const pricedSessions = sessions.filter((s) => s.costUsd !== null);
      return {
        day,
        tokens: sessions.reduce((sum, s) => sum + s.tokens, 0),
        costUsd: pricedSessions.length
          ? pricedSessions.reduce((sum, s) => sum + (s.costUsd ?? 0), 0)
          : null,
        sessions: sessions.sort((a, b) => b.tokens - a.tokens),
      };
    })
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

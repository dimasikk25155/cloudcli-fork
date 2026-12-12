import { execFile } from 'node:child_process';

import { resolveAgyCommandEnv } from '@/modules/providers/list/gemini/agy-proxy.js';
import { resolveGeminiCliPath } from '@/shared/utils.js';

export type GeminiLimitWindow = {
  /** Percent used, 0..100 (matches Claude and Codex utilization convention). */
  utilization: number;
  /** Percent remaining, 0..100 (original agy perspective, shown in details). */
  remainingPct: number;
  resetsAt: string | null;
};

export type GeminiLimitPool = {
  name: string;
  fiveHour: GeminiLimitWindow | null;
  sevenDay: GeminiLimitWindow | null;
};

export type GeminiUsageSnapshot = {
  /** Primary (Gemini Models) windows for symmetry with Claude's usage shape. */
  fiveHour: GeminiLimitWindow | null;
  sevenDay: GeminiLimitWindow | null;
  pools: {
    gemini: GeminiLimitPool | null;
    thirdParty: GeminiLimitPool | null;
  };
  fetchedAt: string;
};

export type AgyUsageReader = () => Promise<unknown>;

const AGY_USAGE_TIMEOUT_MS = 25_000;
const CACHE_TTL_MS = 60_000;
const ERROR_RETRY_MS = 15_000;
const STALE_FALLBACK_MAX_MS = 5 * 60_000;
const FORCE_REFRESH_MIN_GAP_MS = 5_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function parseBucketWindow(raw: unknown): GeminiLimitWindow | null {
  const bucket = asRecord(raw);
  if (!bucket) return null;
  const remaining = Number(bucket.remaining_fraction);
  if (!Number.isFinite(remaining)) return null;
  const clamped = Math.min(1, Math.max(0, remaining));
  const remainingPct = Math.round(clamped * 1000) / 10;
  const utilization = Math.round((1 - clamped) * 1000) / 10;
  return {
    utilization,
    remainingPct,
    resetsAt: parseIsoTimestamp(bucket.reset_time),
  };
}

function classifyPool(groupName: string, buckets: Record<string, unknown>[]): 'gemini' | 'thirdParty' | null {
  const ids = buckets.map((bucket) => (typeof bucket.id === 'string' ? bucket.id.toLowerCase() : ''));
  if (ids.some((id) => id.startsWith('gemini-'))) return 'gemini';
  if (ids.some((id) => id.startsWith('3p-'))) return 'thirdParty';
  if (/gemini/i.test(groupName)) return 'gemini';
  if (/claude|gpt|third/i.test(groupName)) return 'thirdParty';
  return null;
}

function parseGroupPool(rawGroup: unknown): { kind: 'gemini' | 'thirdParty'; pool: GeminiLimitPool } | null {
  const group = asRecord(rawGroup);
  if (!group || !Array.isArray(group.buckets)) return null;
  const name = typeof group.name === 'string' && group.name.trim() ? group.name.trim() : 'Antigravity';
  const buckets = group.buckets.map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== null);
  const kind = classifyPool(name, buckets);
  if (!kind) return null;

  let fiveHour: GeminiLimitWindow | null = null;
  let sevenDay: GeminiLimitWindow | null = null;

  for (const bucket of buckets) {
    const windowKind = typeof bucket.window === 'string' ? bucket.window.toLowerCase() : '';
    const id = typeof bucket.id === 'string' ? bucket.id.toLowerCase() : '';
    const parsed = parseBucketWindow(bucket);
    if (!parsed) continue;
    if (windowKind === '5h' || id.endsWith('-5h')) {
      fiveHour = parsed;
    } else if (windowKind === 'weekly' || windowKind === '7d' || id.endsWith('-weekly')) {
      sevenDay = parsed;
    }
  }

  if (!fiveHour && !sevenDay) return null;
  return { kind, pool: { name, fiveHour, sevenDay } };
}

/**
 * Parses the JSON returned by `agy usage --json` (official Antigravity CLI).
 * Never touches OAuth credentials directly; relies purely on unmodified CLI output.
 */
export function parseGeminiLimits(payload: unknown, now = Date.now): GeminiUsageSnapshot | null {
  const root = asRecord(payload);
  const command = asRecord(root?.command);
  const data = asRecord(command?.data);
  const rawGroups = Array.isArray(data?.groups) ? data.groups : null;
  if (!rawGroups) return null;

  let gemini: GeminiLimitPool | null = null;
  let thirdParty: GeminiLimitPool | null = null;

  for (const rawGroup of rawGroups) {
    const parsed = parseGroupPool(rawGroup);
    if (!parsed) continue;
    if (parsed.kind === 'gemini') gemini = parsed.pool;
    else if (parsed.kind === 'thirdParty') thirdParty = parsed.pool;
  }

  const primary = gemini ?? thirdParty;
  if (!primary) return null;

  return {
    fiveHour: primary.fiveHour,
    sevenDay: primary.sevenDay,
    pools: { gemini, thirdParty },
    fetchedAt: new Date(now()).toISOString(),
  };
}

export function extractJsonObject(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

async function runAgyUsageJson(): Promise<unknown> {
  const env = await resolveAgyCommandEnv(process.env);
  return new Promise((resolve, reject) => {
    execFile(
      resolveGeminiCliPath(),
      ['usage', '--json'],
      { timeout: AGY_USAGE_TIMEOUT_MS, maxBuffer: 1024 * 1024, env },
      (error, stdout) => {
        const parsed = extractJsonObject(stdout ?? '');
        if (parsed) {
          resolve(parsed);
          return;
        }
        reject(error ?? new Error('agy usage --json returned empty or invalid JSON'));
      },
    );
  });
}

/** Official read-only `agy usage --json` call. No prompt, session, or token export. */
export async function readGeminiLimits(readRaw: AgyUsageReader = runAgyUsageJson, now = Date.now): Promise<GeminiUsageSnapshot | null> {
  return parseGeminiLimits(await readRaw(), now);
}

export function createGeminiUsageReader(read = () => readGeminiLimits(), now = Date.now) {
  let lastAttemptAt: number | null = null;
  let lastSuccess: { at: number; value: GeminiUsageSnapshot } | null = null;
  let lastWasError = false;
  let pending: Promise<GeminiUsageSnapshot | null> | null = null;

  const currentValue = (): GeminiUsageSnapshot | null => {
    if (!lastSuccess) return null;
    return now() - lastSuccess.at <= STALE_FALLBACK_MAX_MS ? lastSuccess.value : null;
  };

  return async (options?: { force?: boolean }): Promise<GeminiUsageSnapshot | null> => {
    const attemptAge = lastAttemptAt === null ? Number.POSITIVE_INFINITY : now() - lastAttemptAt;
    const minAge = options?.force
      ? FORCE_REFRESH_MIN_GAP_MS
      : (lastWasError ? ERROR_RETRY_MS : CACHE_TTL_MS);

    if (lastAttemptAt !== null && attemptAge < minAge) {
      return currentValue();
    }
    if (pending) {
      return pending;
    }
    pending = read()
      .catch(() => null)
      .then((value) => {
        const ts = now();
        lastAttemptAt = ts;
        if (value) {
          lastSuccess = { at: ts, value };
          lastWasError = false;
          return value;
        }
        lastWasError = true;
        return currentValue();
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}

export const getGeminiUsage = createGeminiUsageReader();

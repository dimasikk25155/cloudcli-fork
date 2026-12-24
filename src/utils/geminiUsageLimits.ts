import { authenticatedFetch } from './api';

export type GeminiLimitWindow = {
  utilization: number;
  remainingPct: number;
  resetsAt: string | null;
};

export type GeminiLimitPool = {
  name: string;
  fiveHour: GeminiLimitWindow | null;
  sevenDay: GeminiLimitWindow | null;
};

export type GeminiUsageLimits = {
  fiveHour: GeminiLimitWindow | null;
  sevenDay: GeminiLimitWindow | null;
  pools?: {
    gemini: GeminiLimitPool | null;
    thirdParty: GeminiLimitPool | null;
  };
  fetchedAt: string;
};

let latest: GeminiUsageLimits | null = null;
let pending: Promise<GeminiUsageLimits | null> | null = null;
const listeners = new Set<() => void>();

export const getGeminiLimits = (): GeminiUsageLimits | null => latest;

export function subscribeGeminiLimits(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Antigravity splits quota into two pools: native Gemini models and third-party
 * models (Claude / GPT) hosted inside Antigravity.
 */
export function isAntigravityThirdPartyModel(model: string | null | undefined): boolean {
  const id = (model ?? '').trim().toLowerCase();
  if (!id) return false;
  return /^(claude-|gpt-|o\d|gemini-pro-orchestrator-opus-)/i.test(id);
}

export function selectGeminiLimitPool(
  usage: GeminiUsageLimits | null,
  model?: string | null,
): { active: GeminiLimitPool | null; secondary: GeminiLimitPool | null; isThirdParty: boolean } {
  const isThirdParty = isAntigravityThirdPartyModel(model);
  if (!usage) {
    return { active: null, secondary: null, isThirdParty };
  }
  const geminiPool: GeminiLimitPool | null = usage.pools?.gemini ?? (
    usage.fiveHour || usage.sevenDay
      ? { name: 'Gemini Models', fiveHour: usage.fiveHour, sevenDay: usage.sevenDay }
      : null
  );
  const thirdPartyPool: GeminiLimitPool | null = usage.pools?.thirdParty ?? null;

  if (isThirdParty && thirdPartyPool) {
    return { active: thirdPartyPool, secondary: geminiPool, isThirdParty: true };
  }
  return { active: geminiPool ?? thirdPartyPool, secondary: geminiPool ? thirdPartyPool : null, isThirdParty: false };
}

export function refreshGeminiLimits(options?: { force?: boolean }): Promise<GeminiUsageLimits | null> {
  if (pending && !options?.force) return pending;
  const url = options?.force ? '/api/usage/limits?provider=gemini&refresh=1' : '/api/usage/limits?provider=gemini';
  pending = (async () => {
    try {
      const response = await authenticatedFetch(url);
      if (response.ok) {
        const data = await response.json();
        latest = data?.gemini ?? null;
      }
    } catch {
      // Keep last known snapshot on transient network errors.
    }
    listeners.forEach((listener) => listener());
    return latest;
  })().finally(() => {
    pending = null;
  });
  return pending;
}

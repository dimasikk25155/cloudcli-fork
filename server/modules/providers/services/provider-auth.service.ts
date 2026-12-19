import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type { LLMProvider, ProviderAuthStatus } from '@/shared/types.js';

const AUTH_STATUS_CACHE_TTL_MS = 60_000;
const authStatusCache = new Map<string, { status: ProviderAuthStatus; expiresAt: number }>();
const pendingAuthChecks = new Map<string, Promise<ProviderAuthStatus>>();

export type ProviderAuthStatusOptions = {
  useCache?: boolean;
};

export const providerAuthService = {
  /**
   * Resolves a provider and returns its installation/authentication status.
   * When `useCache` is true (e.g. piggybacked on `/models`), serves a short
   * in-memory snapshot so periodic catalog refreshes do not spawn auth CLIs
   * on every tab focus. Direct status checks always refresh and update cache.
   */
  async getProviderAuthStatus(
    providerName: string,
    options: ProviderAuthStatusOptions = {},
  ): Promise<ProviderAuthStatus> {
    const now = Date.now();
    if (options.useCache) {
      const cached = authStatusCache.get(providerName);
      if (cached && cached.expiresAt > now) {
        return cached.status;
      }
      const inFlight = pendingAuthChecks.get(providerName);
      if (inFlight) {
        return inFlight;
      }
    }

    const provider = providerRegistry.resolveProvider(providerName);
    const request = provider.auth.getStatus().then((status) => {
      authStatusCache.set(providerName, {
        status,
        expiresAt: Date.now() + AUTH_STATUS_CACHE_TTL_MS,
      });
      return status;
    }).finally(() => {
      pendingAuthChecks.delete(providerName);
    });

    pendingAuthChecks.set(providerName, request);
    return request;
  },

  clearCache(providerName?: string): void {
    if (providerName) {
      authStatusCache.delete(providerName);
      return;
    }
    authStatusCache.clear();
  },

  /**
   * Returns whether a provider runtime appears installed.
   * Falls back to true if status lookup itself fails so callers preserve the
   * original runtime error instead of replacing it with a status-check failure.
   */
  async isProviderInstalled(providerName: LLMProvider): Promise<boolean> {
    try {
      const status = await this.getProviderAuthStatus(providerName, { useCache: true });
      return status.installed;
    } catch {
      return true;
    }
  },
};

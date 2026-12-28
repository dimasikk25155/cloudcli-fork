import { isTransientAuthCheckError } from '@/modules/providers/list/gemini/gemini-auth.provider.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { LLMProvider, ProviderAuthStatus } from '@/shared/types.js';

const AUTH_STATUS_CACHE_TTL_MS = 60_000;
const TRANSIENT_FALLBACK_CACHE_TTL_MS = 15_000;

export type ProviderAuthStatusOptions = {
  useCache?: boolean;
};

type ProviderAuthServiceDependencies = {
  resolveProvider?: (providerName: string) => Pick<IProvider, 'auth'>;
  now?: () => number;
};

export const createProviderAuthService = (dependencies: ProviderAuthServiceDependencies = {}) => {
  const resolveProvider = dependencies.resolveProvider ?? ((name: string) => providerRegistry.resolveProvider(name));
  const now = dependencies.now ?? (() => Date.now());
  const authStatusCache = new Map<string, { status: ProviderAuthStatus; expiresAt: number }>();
  const pendingAuthChecks = new Map<string, Promise<ProviderAuthStatus>>();

  return {
    /**
     * Resolves a provider and returns its installation/authentication status.
     * When `useCache` is true (e.g. piggybacked on `/models`), serves a short
     * in-memory snapshot so periodic catalog refreshes do not spawn auth CLIs
     * on every tab focus. Direct status checks always refresh and update cache.
     *
     * On a transient check failure (timeout/crash rather than a confirmed
     * sign-out), cached callers retain the last known status briefly instead of
     * poisoning the UI with a false `authenticated: false`.
     */
    async getProviderAuthStatus(
      providerName: string,
      options: ProviderAuthStatusOptions = {},
    ): Promise<ProviderAuthStatus> {
      const currentTime = now();
      const previous = authStatusCache.get(providerName);
      if (options.useCache) {
        if (previous && previous.expiresAt > currentTime) {
          return previous.status;
        }
        const inFlight = pendingAuthChecks.get(providerName);
        if (inFlight) {
          return inFlight;
        }
      }

      const provider = resolveProvider(providerName);
      const request = provider.auth.getStatus()
        .then((status) => {
          authStatusCache.set(providerName, {
            status,
            expiresAt: now() + AUTH_STATUS_CACHE_TTL_MS,
          });
          return status;
        })
        .catch((error: unknown) => {
          if (isTransientAuthCheckError(error)) {
            if (options.useCache && previous) {
              console.warn(`[ProviderAuth] Transient auth check failure for "${providerName}", retaining last known status:`, error.message);
              authStatusCache.set(providerName, {
                status: previous.status,
                expiresAt: now() + TRANSIENT_FALLBACK_CACHE_TTL_MS,
              });
              return previous.status;
            }
            if (!options.useCache) {
              console.warn(`[ProviderAuth] Transient auth check failure for "${providerName}":`, error.message);
              return {
                installed: error.installed,
                provider: providerName as LLMProvider,
                authenticated: false,
                email: null,
                method: null,
                error: error.message,
              };
            }
          }
          throw error;
        })
        .finally(() => {
          if (pendingAuthChecks.get(providerName) === request) {
            pendingAuthChecks.delete(providerName);
          }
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
};

export const providerAuthService = createProviderAuthService();

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';
import { SELECTABLE_PROVIDERS, canonicalGeminiModel, geminiEffortFromLegacyModel, isLocalModelId, isSelectableProvider } from '../../../utils/providerSelectionPolicy';
import {
  pickFallbackConnectedProvider,
  sanitizeCachedProviderAuthCatalog,
  shouldAutoFallbackProvider,
  type ProviderAuthCatalog,
  type ProviderAuthSummary,
} from '../utils/composerModelMenu';
import { readOpenCodeModelsVisible } from '../utils/openCodeModelMenu';
import { WORK_MODES } from '../types/types';
import type { PendingPermissionRequest, PermissionMode, WorkMode } from '../types/types';
import type {
  ProjectSession,
  LLMProvider,
  Project,
  ProviderModelOption,
  ProviderModelsCacheInfo,
  ProviderModelsDefinition,
} from '../../../types/app';
import {
  DEFAULT_EFFORT_VALUE,
  FALLBACK_PROVIDER_EFFORT_VALUES,
} from '../constants/providerEffort';
import { preferredStartingMode, skipPermissionsDefaultMode } from '../utils/permissionDefaults';
import { withAutoPlanMode } from '../utils/autoPlanMode';
import {
  IDLE_WORK_MODE,
  idlePermissionMode,
  isIdleComposerModes,
} from '../utils/composerModeReset';
import {
  WORK_MODE_DEFAULT_KEY,
  readDefaultWorkMode,
  readSessionWorkMode,
  workModeStorageKey,
} from '../utils/workModeStorage';
import {
  applyProviderModel,
  resolveModelEffort,
  resolveChatSelection,
  resolveChatEffort,
  resolveDraftProviderOnReset,
  NEW_CHAT_DEFAULTS_CHANGED,
  type ModelEffortChoice,
  type ProviderModelSetters,
} from '../utils/providerModelState';
import { COMPOSER_DRAFT_EVENT, type ComposerDraftDetail } from '../../../utils/composerDraft';

const FALLBACK_DEFAULT_MODEL: Record<LLMProvider, string> = {
  claude: 'opus[1m]',
  cursor: 'gpt-5.3-codex',
  codex: 'gpt-6-sol',
  opencode: 'anthropic/claude-sonnet-4-5',
  kimi: 'kimi-code/k3',
  gemini: 'gemini-4-neon',
  // 22.09.2026: real model ids with an effort chip, like Anthropic/OpenAI.
  // The old `grok-mode-*` presets still resolve server-side (hidden entries),
  // but a new chat must not start on one — see LEGACY_GROK_MODEL_IDS.
  grok: 'grok-4.7',
};

// Stored defaults (localStorage / account preferences) written while the
// picker offered mode presets. Mapped onto the real model the preset expands
// to, so the effort chip appears instead of a hidden preset with no chip.
// Sessions that already run on a preset are left alone: buildGrokArgs still
// expands them, and an existing chat never changes model under the user.
const LEGACY_GROK_MODEL_IDS: Record<string, string> = {
  'grok-mode-build': 'grok-4.7',
  'grok-mode-fast': 'grok-4.7',
  'grok-mode-auto': 'grok-4.7',
  'grok-mode-expert': 'grok-4.5',
  'grok-mode-heavy': 'grok-4.7',
};

const migrateStoredModel = (targetProvider: LLMProvider, model: string | null): string | null => {
  if (targetProvider === 'grok' && model && LEGACY_GROK_MODEL_IDS[model]) {
    return LEGACY_GROK_MODEL_IDS[model];
  }
  if (targetProvider === 'gemini') return canonicalGeminiModel(model);
  return model;
};

const PROVIDERS: readonly LLMProvider[] = SELECTABLE_PROVIDERS;

/**
 * Settings-owned "engine every new chat opens on". Cached in localStorage from
 * the account preferences (`/api/settings/provider-preferences`) so first
 * paint doesn't wait for the request; the server value refreshes the cache on
 * every load. Empty/absent means the historic behaviour: a new chat sticks to
 * whatever engine was used last (`selected-provider`).
 */
export const DEFAULT_CHAT_PROVIDER_KEY = 'default-chat-provider';

export const readDefaultChatProvider = (): LLMProvider | null => {
  const preferred = localStorage.getItem(DEFAULT_CHAT_PROVIDER_KEY);
  return isSelectableProvider(preferred) ? preferred as LLMProvider : null;
};

const readStoredProvider = (): LLMProvider => {
  // A page opened fresh (no session in the URL yet) is a "new chat", so the
  // Settings default wins over the last-used engine when it is set.
  const preferred = readDefaultChatProvider();
  if (preferred) {
    return preferred;
  }
  const storedProvider = localStorage.getItem('selected-provider');
  return isSelectableProvider(storedProvider)
    ? storedProvider as LLMProvider
    : 'gemini';
};

/**
 * Fallback permission-mode matrix used only until the backend capability
 * matrix (`GET /api/providers/capabilities`) has loaded. The backend is the
 * source of truth; this mirror exists so the composer renders sensibly on
 * first paint and when the capabilities request fails.
 */
const FALLBACK_PERMISSION_MODES: Record<LLMProvider, PermissionMode[]> = {
  claude: ['default', 'bypassPermissions', 'plan'],
  cursor: ['default', 'bypassPermissions', 'plan'],
  // Codex's read-only sandbox implements plan mode, including before API load.
  codex: ['default', 'bypassPermissions', 'plan'],
  opencode: ['default', 'bypassPermissions', 'plan'],
  // Headless `kimi -p` is always fully autonomous; there is no mode to pick.
  kimi: ['default'],
  // Headless agy cannot ask. `default` is `--mode accept-edits`.
  // See resolveAgyPermissionArgs in server/gemini-cli.js.
  gemini: ['default', 'bypassPermissions', 'plan'],
  // Grok maps `default` onto `--permission-mode auto` (the only non-bypass
  // mode that finishes headless) and keeps `plan` read-only.
  // See resolveGrokPermissionMode in server/grok-cli.js.
  grok: ['default', 'bypassPermissions', 'plan'],
};

type ProviderCapabilities = {
  provider: LLMProvider;
  permissionModes: string[];
  defaultPermissionMode: string;
  supportsImages: boolean;
  supportsAbort: boolean;
  supportsPermissionRequests: boolean;
  supportsTokenUsage: boolean;
  supportsEffort?: boolean;
  supportsWorkMode?: boolean;
};

type ProviderCapabilitiesApiResponse = {
  success?: boolean;
  data?: {
    providers?: ProviderCapabilities[];
  };
};

interface UseChatProviderStateArgs {
  selectedSession: ProjectSession | null;
  selectedProject: Project | null;
  newSessionTrigger?: number;
  /**
   * A chat inside a canvas tab: follows its session's engine without writing
   * the page-wide `selected-provider`, and ignores the composer draft event
   * (it belongs to the main chat).
   */
  isEmbedded?: boolean;
}

type ProviderModelsApiResponse = {
  success?: boolean;
  data?: {
    models?: ProviderModelsDefinition;
    cache?: ProviderModelsCacheInfo;
    auth?: ProviderAuthSummary;
  };
};

const PROVIDER_AUTH_CACHE_KEY = 'neo3-provider-auth-cache';

const readCachedProviderAuthCatalog = (): ProviderAuthCatalog => {
  try {
    const raw = localStorage.getItem(PROVIDER_AUTH_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: ProviderAuthCatalog = {};
    for (const provider of PROVIDERS) {
      const entry = parsed[provider];
      if (
        entry
        && typeof entry === 'object'
        && typeof (entry as ProviderAuthSummary).installed === 'boolean'
        && typeof (entry as ProviderAuthSummary).authenticated === 'boolean'
      ) {
        result[provider] = {
          installed: (entry as ProviderAuthSummary).installed,
          authenticated: (entry as ProviderAuthSummary).authenticated,
        };
      }
    }
    return sanitizeCachedProviderAuthCatalog(result, readDefaultChatProvider());
  } catch {
    return {};
  }
};

const persistProviderAuthCatalog = (catalog: ProviderAuthCatalog): void => {
  try {
    localStorage.setItem(PROVIDER_AUTH_CACHE_KEY, JSON.stringify(catalog));
  } catch {
    // Private browsing or full quota: keep auth snapshot in memory only.
  }
};

type ChangeActiveModelApiResponse = {
  success?: boolean;
  data?: {
    provider?: LLMProvider;
    sessionId?: string;
    supported?: boolean;
    changed?: boolean;
    model?: string | null;
  };
};

type ChangeActiveEffortApiResponse = {
  success?: boolean;
  data?: {
    provider?: LLMProvider;
    sessionId?: string;
    supported?: boolean;
    changed?: boolean;
    effort?: string | null;
  };
};

export function useChatProviderState({ selectedSession, selectedProject, newSessionTrigger = 0, isEmbedded = false }: UseChatProviderStateArgs) {
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('default');
  // Per chat, exactly like permissionMode: one conversation can run on
  // briefings while another is left to get on with it. New chats start from
  // the account default set in Settings (WORK_MODE_DEFAULT_KEY).
  const [workMode, setWorkMode] = useState<WorkMode>(readDefaultWorkMode);
  const [pendingPermissionRequests, setPendingPermissionRequests] = useState<PendingPermissionRequest[]>([]);
  const [storedProvider, setProviderRaw] = useState<LLMProvider>(readStoredProvider);
  const storedProviderRef = useRef<LLMProvider>(storedProvider);
  storedProviderRef.current = storedProvider;
  const defaultProviderRef = useRef<LLMProvider | null>(readDefaultChatProvider());
  const draftProviderPickedRef = useRef(false);
  const preserveNextDraftProviderRef = useRef(false);
  const setProvider = useCallback((next: LLMProvider) => {
    if (!selectedSessionIdRef.current) {
      draftProviderPickedRef.current = true;
    }
    setProviderRaw(next);
  }, []);
  const preserveNextDraftProvider = useCallback(() => {
    preserveNextDraftProviderRef.current = true;
    draftProviderPickedRef.current = true;
  }, []);
  const provider = selectedSession?.__provider
    ?? resolveChatSelection(storedProvider, '').provider;
  const [cursorModelState, setCursorModel] = useState<string>(() => {
    return localStorage.getItem('cursor-model') || FALLBACK_DEFAULT_MODEL.cursor;
  });
  const [claudeModelState, setClaudeModel] = useState<string>(() => {
    return localStorage.getItem('claude-model') || FALLBACK_DEFAULT_MODEL.claude;
  });
  const [codexModelState, setCodexModel] = useState<string>(() => {
    return localStorage.getItem('codex-model') || FALLBACK_DEFAULT_MODEL.codex;
  });
  // Explicit chat choices stay separate from model-bound new-chat defaults.
  const [providerEfforts, setProviderEfforts] = useState<Record<string, string>>({});
  const [newChatDefaults, setNewChatDefaults] = useState<Partial<Record<LLMProvider, ModelEffortChoice>>>(() => (
    Object.fromEntries(PROVIDERS.map(p => {
      const stored = localStorage.getItem(`${p}-model`);
      const storedEffort = localStorage.getItem(`${p}-effort`);
      const legacyEffort = p === 'gemini' ? geminiEffortFromLegacyModel(stored) : null;
      return [p, {
        model: migrateStoredModel(p, stored) || FALLBACK_DEFAULT_MODEL[p],
        effort: storedEffort && storedEffort !== DEFAULT_EFFORT_VALUE
          ? storedEffort
          : (legacyEffort || storedEffort || DEFAULT_EFFORT_VALUE),
      }];
    }))
  ));
  const effortKey = useCallback((targetProvider: LLMProvider, model: string, sessionId = selectedSession?.id) => (
    `model-effort:${JSON.stringify([sessionId || 'draft', targetProvider, model])}`
  ), [selectedSession?.id]);
  const draftModelPickedRef = useRef(false);
  const [opencodeModelState, setOpenCodeModel] = useState<string>(() => {
    return localStorage.getItem('opencode-model') || FALLBACK_DEFAULT_MODEL.opencode;
  });
  const [kimiModelState, setKimiModel] = useState<string>(() => {
    return localStorage.getItem('kimi-model') || FALLBACK_DEFAULT_MODEL.kimi;
  });
  const [geminiModelState, setGeminiModel] = useState<string>(() => {
    return migrateStoredModel('gemini', localStorage.getItem('gemini-model')) || FALLBACK_DEFAULT_MODEL.gemini;
  });
  const [grokModelState, setGrokModel] = useState<string>(() => {
    return migrateStoredModel('grok', localStorage.getItem('grok-model')) || FALLBACK_DEFAULT_MODEL.grok;
  });

  /**
   * Backend-owned capability matrix keyed by provider. Drives the permission
   * mode picker (and is the extension point for future per-provider UI
   * differences) so the frontend stays free of hardcoded provider branching.
   * Null until `/api/providers/capabilities` resolves; the static fallback
   * map covers that window.
   */
  const [providerCapabilities, setProviderCapabilities] = useState<
    Partial<Record<LLMProvider, ProviderCapabilities>> | null
  >(null);

  const [providerModelCatalog, setProviderModelCatalog] = useState<
    Partial<Record<LLMProvider, ProviderModelsDefinition>>
  >({});
  const [providerAuthCatalog, setProviderAuthCatalog] = useState<ProviderAuthCatalog>(
    readCachedProviderAuthCatalog,
  );
  const [hasLiveAuthCatalog, setHasLiveAuthCatalog] = useState(false);
  // Normalize synchronously: the visible chip and an immediate first send must agree.
  // Raw stored values remain available for historical-session hydration.
  const claudeModel = resolveChatSelection('claude', claudeModelState, providerModelCatalog.claude, selectedSession?.id).model;
  const cursorModel = resolveChatSelection('cursor', cursorModelState, providerModelCatalog.cursor, selectedSession?.id).model;
  const codexModel = resolveChatSelection('codex', codexModelState, providerModelCatalog.codex, selectedSession?.id).model;
  const opencodeModel = resolveChatSelection('opencode', opencodeModelState, providerModelCatalog.opencode, selectedSession?.id).model;
  const kimiModel = resolveChatSelection('kimi', kimiModelState, providerModelCatalog.kimi, selectedSession?.id).model;
  const geminiModel = resolveChatSelection('gemini', geminiModelState, providerModelCatalog.gemini, selectedSession?.id).model;
  const grokModel = resolveChatSelection('grok', grokModelState, providerModelCatalog.grok, selectedSession?.id).model;
  const [providerModelCacheCatalog, setProviderModelCacheCatalog] = useState<
    Partial<Record<LLMProvider, ProviderModelsCacheInfo>>
  >({});
  const [providerModelsLoading, setProviderModelsLoading] = useState(true);
  const [providerModelsRefreshing, setProviderModelsRefreshing] = useState(false);

  const providerModelsRequestIdRef = useRef(0);
  const providerModelsInFlightRef = useRef(false);

  // Local mirror of session-scoped model/effort writes, keyed by session id.
  // `selectedSession` comes from the sidebar's already-fetched project list,
  // which isn't refetched after a POST to active-model/active-effort — so
  // right after picking a model, switching away and back would read the
  // stale (pre-change) value off `selectedSession` and fall back to the
  // global default. This ref is the source of truth for "what did *this*
  // browser session just set", checked before `selectedSession.model/.effort`
  // in the hydration effect below. Survives session switches because this
  // hook isn't remounted when `selectedSession` changes (no key prop upstream).
  const sessionOverridesRef = useRef<Record<string, { model?: string; effort?: string }>>({});
  const effortWritesRef = useRef<Record<string, Promise<unknown>>>({});

  // Readable from inside promise callbacks that must not re-run per session
  // (the account-defaults fetch below), where `selectedSession` would be the
  // stale value captured when the request started.
  const selectedSessionIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedSessionIdRef.current = selectedSession?.id ?? null;
  }, [selectedSession?.id]);

  // Fire-and-forget: push the new default to the account so every other
  // device (phone, another Mac session) picks it up on its next load. Local
  // state/localStorage above already made the change feel instant on this
  // device; a failed sync just means other devices stay on the old value
  // until it succeeds again, never blocks or reverts this one.
  const syncProviderModelToServer = useCallback((targetProvider: LLMProvider, model: string) => {
    authenticatedFetch('/api/settings/provider-preferences/model', {
      method: 'PUT',
      body: JSON.stringify({ provider: targetProvider, model }),
    }).catch((error) => {
      console.warn('Failed to sync default model to account:', error);
    });
  }, []);

  const syncProviderEffortToServer = useCallback((targetProvider: LLMProvider, effort: string) => {
    authenticatedFetch('/api/settings/provider-preferences/effort', {
      method: 'PUT',
      body: JSON.stringify({ provider: targetProvider, effort }),
    }).catch((error) => {
      console.warn('Failed to sync default effort to account:', error);
    });
  }, []);

  const providerModelSetters = useMemo<ProviderModelSetters>(() => ({
    claude: setClaudeModel,
    cursor: setCursorModel,
    codex: setCodexModel,
    opencode: setOpenCodeModel,
    kimi: setKimiModel,
    gemini: setGeminiModel,
    grok: setGrokModel,
  }), []);

  /**
   * Points the composer's Model chip at a value for the CURRENT chat only —
   * React state, nothing else. What a brand-new chat starts with is a separate
   * setting (setStoredProviderModel, written from Settings), so experimenting
   * with a cheaper model inside one conversation no longer silently reprograms
   * every future one. The value is persisted against the session row by
   * selectProviderModel / commitSessionModelAndEffort.
   */
  const setActiveProviderModel = useCallback((targetProvider: LLMProvider, model: string) => {
    applyProviderModel(targetProvider, model, providerModelSetters);
  }, [providerModelSetters]);

  /**
   * Sets the default every NEW chat starts with (Settings-only writer).
   * A chat already open keeps whatever it was started with — only a
   * not-yet-created one follows the new default immediately.
   */
  const setStoredProviderModel = useCallback((targetProvider: LLMProvider, model: string) => {
    localStorage.setItem(`${targetProvider}-model`, model);
    syncProviderModelToServer(targetProvider, model);
    if (!selectedSession?.id) {
      setActiveProviderModel(targetProvider, model);
    }
  }, [selectedSession?.id, setActiveProviderModel, syncProviderModelToServer]);

  // Account-wide new-chat defaults, loaded once on mount and applied on top of
  // whatever localStorage had (server is the cross-device source of truth;
  // localStorage is just this browser's instant-paint cache).
  //
  // The stored values are ALWAYS refreshed, but they only touch the composer's
  // live state when no chat is open: a conversation already running on its own
  // model must not be yanked onto the account default by a request that
  // happens to resolve a second after the page loaded.
  useEffect(() => {
    let cancelled = false;
    authenticatedFetch('/api/settings/provider-preferences')
      .then((response) => (response.ok ? response.json() : null))
      .then((data: {
        models?: Record<string, string>;
        efforts?: Record<string, string>;
        workMode?: string | null;
        defaultProvider?: string | null;
      } | null) => {
        if (cancelled || !data) {
          return;
        }
        const hasOpenSession = Boolean(selectedSessionIdRef.current);
        // Cache the new-chat engine for readStoredProvider / the new-chat
        // button, and seed an untouched empty draft so existing users inherit
        // their account default immediately without needing an extra reload.
        if (data.defaultProvider && isSelectableProvider(data.defaultProvider)) {
          defaultProviderRef.current = data.defaultProvider as LLMProvider;
          localStorage.setItem(DEFAULT_CHAT_PROVIDER_KEY, data.defaultProvider);
          if (!hasOpenSession && !draftProviderPickedRef.current && !draftModelPickedRef.current) {
            setProviderRaw(data.defaultProvider as LLMProvider);
            if (!isEmbedded) {
              localStorage.setItem('selected-provider', data.defaultProvider);
            }
          }
        } else if (data.defaultProvider !== undefined) {
          defaultProviderRef.current = null;
          localStorage.removeItem(DEFAULT_CHAT_PROVIDER_KEY);
        }
        if (data.workMode && WORK_MODES.includes(data.workMode as WorkMode)) {
          localStorage.setItem(WORK_MODE_DEFAULT_KEY, data.workMode);
          // Same rule as the model above: an open chat keeps its own mode,
          // only a chat that has not started yet follows the fresh default.
          if (!hasOpenSession && !draftWorkModePickedRef.current) {
            setWorkMode(data.workMode as WorkMode);
          }
        }
        for (const targetProvider of PROVIDERS) {
          const model = migrateStoredModel(targetProvider, data.models?.[targetProvider] ?? null);
          if (model) {
            localStorage.setItem(`${targetProvider}-model`, model);
            if (!hasOpenSession && !draftModelPickedRef.current) {
              setActiveProviderModel(targetProvider, model);
            }
          }
          const effort = data.efforts?.[targetProvider];
          if (effort) {
            localStorage.setItem(`${targetProvider}-effort`, effort);
          }
        }
        setNewChatDefaults(Object.fromEntries(PROVIDERS.map(p => [p, {
          model: migrateStoredModel(p, data.models?.[p] ?? null) || FALLBACK_DEFAULT_MODEL[p],
          effort: data.efforts?.[p] || DEFAULT_EFFORT_VALUE,
        }])));
      })
      .catch((error) => {
        console.warn('Failed to load account provider preferences:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [setActiveProviderModel, isEmbedded]);

  useEffect(() => {
    const refresh = () => {
      setNewChatDefaults(Object.fromEntries(PROVIDERS.map(p => {
        const stored = localStorage.getItem(`${p}-model`);
        const storedEffort = localStorage.getItem(`${p}-effort`);
        const legacyEffort = p === 'gemini' ? geminiEffortFromLegacyModel(stored) : null;
        return [p, {
          model: migrateStoredModel(p, stored) || FALLBACK_DEFAULT_MODEL[p],
          effort: storedEffort && storedEffort !== DEFAULT_EFFORT_VALUE
            ? storedEffort
            : (legacyEffort || storedEffort || DEFAULT_EFFORT_VALUE),
        }];
      })));
      const preferred = readDefaultChatProvider();
      defaultProviderRef.current = preferred;
      if (!selectedSessionIdRef.current && !draftProviderPickedRef.current && !draftModelPickedRef.current && preferred) {
        setProviderRaw(preferred);
        if (!isEmbedded) {
          localStorage.setItem('selected-provider', preferred);
        }
      }
      if (!selectedSessionIdRef.current && !draftModelPickedRef.current) {
        for (const p of PROVIDERS) {
          const model = migrateStoredModel(p, localStorage.getItem(`${p}-model`));
          if (model) setActiveProviderModel(p, model);
        }
      }
    };
    window.addEventListener(NEW_CHAT_DEFAULTS_CHANGED, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(NEW_CHAT_DEFAULTS_CHANGED, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [setActiveProviderModel, isEmbedded]);

  const loadProviderModels = useCallback(async (options: { bypassCache?: boolean } = {}) => {
    if (providerModelsInFlightRef.current) return;
    providerModelsInFlightRef.current = true;
    const requestId = providerModelsRequestIdRef.current + 1;
    providerModelsRequestIdRef.current = requestId;
    const isHardRefresh = options.bypassCache === true;

    if (isHardRefresh) {
      setProviderModelsRefreshing(true);
    } else {
      setProviderModelsLoading(true);
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const results = await Promise.allSettled(
        PROVIDERS.map(async (p) => {
          const params = new URLSearchParams();
          if (options.bypassCache) {
            params.set('bypassCache', 'true');
          }

          const queryString = params.toString();
          const response = await authenticatedFetch(`/api/providers/${p}/models${queryString ? `?${queryString}` : ''}`, { signal: controller.signal });
          const body = (await response.json()) as ProviderModelsApiResponse;
          if (!response.ok || !body.success || !body.data?.models?.OPTIONS?.length || !body.data?.cache) {
            return null;
          }

          return body.data;
        }),
      );

      if (providerModelsRequestIdRef.current !== requestId) {
        return;
      }

      const nextCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>> = {};
      const nextCacheCatalog: Partial<Record<LLMProvider, ProviderModelsCacheInfo>> = {};
      const nextAuthCatalog: ProviderAuthCatalog = {};

      PROVIDERS.forEach((p, i) => {
        const result = results[i];
        const entry = result.status === 'fulfilled' ? result.value : null;
        if (!entry) {
          return;
        }

        nextCatalog[p] = entry.models;
        nextCacheCatalog[p] = entry.cache;
        if (entry.auth) {
          nextAuthCatalog[p] = entry.auth;
        }
      });

      setProviderModelCatalog(previous => ({ ...previous, ...nextCatalog }));
      setProviderModelCacheCatalog(previous => ({ ...previous, ...nextCacheCatalog }));
      if (Object.keys(nextAuthCatalog).length > 0) {
        setHasLiveAuthCatalog(true);
        setProviderAuthCatalog(previous => {
          const merged = { ...previous, ...nextAuthCatalog };
          persistProviderAuthCatalog(merged);
          return merged;
        });
      }
    } catch (error) {
      console.error('Error loading provider models:', error);
    } finally {
      window.clearTimeout(timeout);
      providerModelsInFlightRef.current = false;
      if (providerModelsRequestIdRef.current === requestId) {
        setProviderModelsLoading(false);
        setProviderModelsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadProviderModels();
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void loadProviderModels();
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadProviderModels]);

  useEffect(() => {
    let cancelled = false;

    const loadCapabilities = async () => {
      try {
        const response = await authenticatedFetch('/api/providers/capabilities');
        const body = (await response.json()) as ProviderCapabilitiesApiResponse;
        if (cancelled || !body.success || !Array.isArray(body.data?.providers)) {
          return;
        }

        const byProvider: Partial<Record<LLMProvider, ProviderCapabilities>> = {};
        for (const capabilities of body.data.providers) {
          byProvider[capabilities.provider] = capabilities;
        }
        setProviderCapabilities(byProvider);
      } catch (error) {
        console.error('Error loading provider capabilities:', error);
      }
    };

    void loadCapabilities();
    return () => {
      cancelled = true;
    };
  }, []);

  // The backend catalog lists what the ENGINE can do; the auto-plan mode is
  // added on top of it here because it is a client-side composition of two of
  // those modes (plan, then bypass) rather than a mode the engine knows.
  const getPermissionModesForProvider = useCallback((targetProvider: LLMProvider): PermissionMode[] => {
    const capabilityModes = providerCapabilities?.[targetProvider]?.permissionModes;
    if (capabilityModes && capabilityModes.length > 0) {
      return withAutoPlanMode(capabilityModes as PermissionMode[]);
    }
    return withAutoPlanMode(FALLBACK_PERMISSION_MODES[targetProvider] ?? ['default']);
  }, [providerCapabilities]);

  const getDefaultPermissionModeForProvider = useCallback((targetProvider: LLMProvider): PermissionMode => {
    const modes = getPermissionModesForProvider(targetProvider);
    // Global "skip permissions" switch, if on, decides the starting mode.
    const skipDefault = skipPermissionsDefaultMode(targetProvider, modes);
    if (skipDefault) {
      return skipDefault;
    }
    // Instance-wide preference: a new chat opens in bypass whenever the engine
    // has it, because the owner asked for work to run without being pinged
    // (11.08.2026). Deliberately NOT the Settings switch above — that one lives
    // in a single browser's localStorage, so phone and laptop disagreed. A mode
    // picked inside a chat still wins and is remembered per chat.
    const preferred = preferredStartingMode(modes);
    if (preferred) {
      return preferred;
    }
    const capabilityDefault = providerCapabilities?.[targetProvider]?.defaultPermissionMode as PermissionMode | undefined;
    if (capabilityDefault && modes.includes(capabilityDefault)) {
      return capabilityDefault;
    }
    return modes[0] ?? 'default';
  }, [getPermissionModesForProvider, providerCapabilities]);

  const getSupportsEffortForProvider = useCallback((targetProvider: LLMProvider): boolean => {
    const capabilitySupport = providerCapabilities?.[targetProvider]?.supportsEffort;
    if (typeof capabilitySupport === 'boolean') {
      return capabilitySupport;
    }
    return Boolean(FALLBACK_PROVIDER_EFFORT_VALUES[targetProvider]?.length);
  }, [providerCapabilities]);

  const getModelOption = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): ProviderModelOption | null => {
    const definition = providerModelCatalog[targetProvider];
    if (!definition) {
      return null;
    }

    return definition.OPTIONS.find((option) => option.value === model) ?? null;
  }, [providerModelCatalog]);

  const supportsWorkModeForProvider = useCallback((targetProvider: LLMProvider): boolean => {
    const capabilitySupport = providerCapabilities?.[targetProvider]?.supportsWorkMode;
    if (typeof capabilitySupport === 'boolean') {
      return capabilitySupport;
    }
    // Before the matrix lands (first paint) fall back to engines that actually
    // carry work modes. Grok's backend sets supportsWorkMode: true; without
    // this the chip is missing on the first frame of a new Grok chat.
    return targetProvider === 'claude' || targetProvider === 'codex' || targetProvider === 'grok';
  }, [providerCapabilities]);

  const getEffortOptionsForModel = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): NonNullable<ProviderModelOption['effort']>['values'] => {
    if (!getSupportsEffortForProvider(targetProvider)) {
      return [];
    }

    const option = getModelOption(targetProvider, model);
    if (option) {
      return option.effort?.values ?? [];
    }

    return [];
  }, [getModelOption, getSupportsEffortForProvider]);

  const providerModels = useMemo<Record<LLMProvider, string>>(() => ({
    claude: claudeModel,
    cursor: cursorModel,
    codex: codexModel,
    opencode: opencodeModel,
    kimi: kimiModel,
    gemini: geminiModel,
    grok: grokModel,
  }), [claudeModel, cursorModel, codexModel, opencodeModel, kimiModel, geminiModel, grokModel]);

  const setActiveProviderEffort = useCallback((targetProvider: LLMProvider, effort: string, model = providerModels[targetProvider], sessionId = selectedSession?.id) => {
    const key = effortKey(targetProvider, model, sessionId);
    setProviderEfforts(previous => ({ ...previous, [key]: effort }));
    if (sessionId) localStorage.setItem(key, effort);
  }, [effortKey, providerModels, selectedSession?.id]);

  const setStoredProviderEffort = useCallback((targetProvider: LLMProvider, effort: string) => {
    localStorage.setItem(`${targetProvider}-effort`, effort);
    syncProviderEffortToServer(targetProvider, effort);
    if (!selectedSession?.id) setActiveProviderEffort(targetProvider, effort);
  }, [selectedSession?.id, setActiveProviderEffort, syncProviderEffortToServer]);

  // Guards the "no session yet" branch below from clobbering a mode the user
  // just picked for an in-progress draft when getDefaultPermissionModeForProvider
  // changes identity a moment later (e.g. GET /api/providers/capabilities
  // resolving after mount, slower over a phone connection) — without this, a
  // mode picked right after opening a brand-new chat could silently snap
  // back to the default before the first send. Rearmed on every real
  // identity change (new draft, switched to a different chat, or switched
  // provider); a background re-render of the callbacks alone does not touch it.
  const draftPermissionModePickedRef = useRef(false);
  useEffect(() => {
    draftPermissionModePickedRef.current = false;
  }, [selectedSession?.id, provider]);

  useEffect(() => {
    const validModes = getPermissionModesForProvider(provider);

    if (selectedSession?.id) {
      // Every session's mode lives ONLY under its own key — no fallback to
      // any other chat's choice, so a mode picked in one conversation can
      // never leak into another that simply never set its own.
      const sessionSavedMode = localStorage.getItem(`permissionMode-${selectedSession.id}`) as PermissionMode | null;
      setPermissionMode(
        sessionSavedMode && validModes.includes(sessionSavedMode)
          ? sessionSavedMode
          : getDefaultPermissionModeForProvider(provider),
      );
      return;
    }

    if (draftPermissionModePickedRef.current) {
      // User already picked a mode for this in-progress, not-yet-sent draft
      // — leave it alone. It becomes this chat's own permanent record the
      // moment it gets a real id (see commitPermissionModeToSession, called
      // from ChatInterface's onSessionEstablished).
      return;
    }

    setPermissionMode(getDefaultPermissionModeForProvider(provider));
  }, [selectedSession?.id, provider, getDefaultPermissionModeForProvider, getPermissionModesForProvider]);

  // Same shape for the work mode, minus the provider dimension: it is stored
  // per chat and falls back to the account default, never to another chat's
  // choice. Not keyed on `provider` because the mode describes how the user
  // wants to be talked to, not what the engine can do.
  const draftWorkModePickedRef = useRef(false);
  useEffect(() => {
    draftWorkModePickedRef.current = false;
  }, [selectedSession?.id]);

  useEffect(() => {
    if (selectedSession?.id) {
      setWorkMode(readSessionWorkMode(selectedSession.id));
      return;
    }

    if (draftWorkModePickedRef.current) {
      return;
    }

    setWorkMode(readDefaultWorkMode());
  }, [selectedSession?.id]);

  // Every entry into a new draft chat (leaving an existing session, selecting a
  // project, or pressing "New chat") returns to the Settings default engine
  // unless an explicit cross-engine "в новом чате" switch is in flight.
  useEffect(() => {
    if (selectedSession?.id) return;
    const preserveCurrent = preserveNextDraftProviderRef.current;
    preserveNextDraftProviderRef.current = false;
    setProviderEfforts({});
    if (preserveCurrent) {
      return;
    }
    draftModelPickedRef.current = false;
    draftProviderPickedRef.current = false;
    const nextProvider = resolveDraftProviderOnReset({
      currentProvider: storedProviderRef.current,
      defaultProvider: readDefaultChatProvider() ?? defaultProviderRef.current,
      preserveCurrent: false,
    });
    if (nextProvider !== storedProviderRef.current) {
      setProviderRaw(nextProvider);
    }
    if (!isEmbedded && (readDefaultChatProvider() ?? defaultProviderRef.current)) {
      localStorage.setItem('selected-provider', nextProvider);
    }
  }, [selectedSession?.id, selectedProject?.projectId, newSessionTrigger, isEmbedded]);

  // Session intent overrides legacy provider preferences. Reset remains a
  // symbolic default and is stored per model so switching back restores it.
  useEffect(() => {
    const localOverride = selectedSession?.id ? sessionOverridesRef.current[selectedSession.id] : undefined;

    const sessionModel = localOverride?.model
      ?? (typeof selectedSession?.model === 'string' && selectedSession.model ? selectedSession.model : null);
    const sessionEffort = localOverride?.effort
      ?? (typeof selectedSession?.effort === 'string' && selectedSession.effort ? selectedSession.effort : null);

    const rawModel = sessionModel
      ?? localStorage.getItem(`${provider}-model`)
      ?? FALLBACK_DEFAULT_MODEL[provider];
    const nextModel = migrateStoredModel(provider, rawModel) || FALLBACK_DEFAULT_MODEL[provider];
    const key = effortKey(provider, nextModel);
    const legacyEffort = provider === 'gemini' ? geminiEffortFromLegacyModel(rawModel) : null;
    const nextEffort = localStorage.getItem(key) ?? sessionEffort ?? legacyEffort ?? DEFAULT_EFFORT_VALUE;
    if (!selectedSession?.id && draftModelPickedRef.current) return;

    applyProviderModel(provider, nextModel, providerModelSetters);

    if (!selectedSession?.id) return;
    setProviderEfforts((previous) => (
      previous[key] === nextEffort ? previous : { ...previous, [key]: nextEffort }
    ));
  }, [selectedSession?.id, selectedSession?.model, selectedSession?.effort, selectedProject?.projectId, newSessionTrigger, provider, providerModelSetters, effortKey]);

  useEffect(() => {
    if (!selectedSession?.__provider || selectedSession.__provider === storedProvider) {
      return;
    }

    setProviderRaw(selectedSession.__provider);
    if (!isEmbedded) {
      localStorage.setItem('selected-provider', selectedSession.__provider);
    }
  }, [storedProvider, selectedSession, isEmbedded]);

  // Permission prompts belong to a session, not to the transient provider
  // selection that is synchronized after navigation.
  useEffect(() => {
    setPendingPermissionRequests((previous) =>
      previous.filter((request) => !request.sessionId || request.sessionId === selectedSession?.id),
    );
  }, [selectedSession?.id]);

  useEffect(() => {
    if (provider !== 'cursor') {
      return;
    }

    authenticatedFetch('/api/cursor/config')
      .then((response) => response.json())
      .then((data) => {
        if (!data.success || !data.config?.model?.modelId) {
          return;
        }

        const modelId = data.config.model.modelId as string;
        if (!localStorage.getItem('cursor-model')) {
          setCursorModel(modelId);
        }
      })
      .catch((error) => {
        console.error('Error loading Cursor config:', error);
      });
  }, [provider]);

  const selectPermissionMode = useCallback((nextMode: PermissionMode) => {
    setPermissionMode(nextMode);

    if (selectedSession?.id) {
      localStorage.setItem(`permissionMode-${selectedSession.id}`, nextMode);
    } else {
      // No real session yet (composing a brand-new, unsent chat) — nothing
      // to key a per-chat record on yet. Just mark that this draft has its
      // own deliberate pick (see draftPermissionModePickedRef above); the
      // value itself lives only in `permissionMode` state until it gets
      // written to this chat's own key by commitPermissionModeToSession.
      draftPermissionModePickedRef.current = true;
    }
  }, [selectedSession?.id]);

  // Work mode and permission mode are separate axes, but two of the nine
  // combinations defeat themselves: an "autopilot" run that stops at every
  // permission prompt never finishes unattended, and a "confirm everything"
  // run that silently bypasses prompts contradicts its own point. So picking
  // a work mode also moves the permission chip — visibly, and only from the
  // opposite extreme, so a deliberate combination is never overwritten.
  const selectWorkMode = useCallback((nextMode: WorkMode) => {
    setWorkMode(nextMode);

    if (selectedSession?.id) {
      localStorage.setItem(workModeStorageKey(selectedSession.id), nextMode);
    } else {
      // Draft chat: the pick lives in state until commitWorkModeToSession
      // writes it against the real id (mirrors the permission-mode draft ref).
      draftWorkModePickedRef.current = true;
    }

    const modes = getPermissionModesForProvider(provider);
    if (nextMode === 'autopilot' && permissionMode === 'default' && modes.includes('bypassPermissions')) {
      selectPermissionMode('bypassPermissions');
      return;
    }
    if (nextMode === 'interrogate' && permissionMode === 'bypassPermissions' && modes.includes('default')) {
      selectPermissionMode('default');
    }
  }, [getPermissionModesForProvider, permissionMode, provider, selectedSession?.id, selectPermissionMode]);

  // Catalog briefs (empty-chat job buttons) put text in the composer AND
  // switch this chat to interrogate, so the first move is questions, not a draft.
  useEffect(() => {
    if (isEmbedded) return undefined;
    const onDraft = (event: Event) => {
      const mode = (event as CustomEvent<ComposerDraftDetail>).detail?.workMode;
      if (!mode || !WORK_MODES.includes(mode)) {
        return;
      }
      selectWorkMode(mode);
    };
    window.addEventListener(COMPOSER_DRAFT_EVENT, onDraft);
    return () => window.removeEventListener(COMPOSER_DRAFT_EVENT, onDraft);
  }, [selectWorkMode, isEmbedded]);

  // Called once, exactly when a brand-new chat's session id becomes real
  // (see ChatInterface's onSessionEstablished). Whatever mode is active
  // RIGHT NOW becomes this session's record for the first send — the only
  // way a mode picked before the first send survives the "no id" -> "real
  // id" jump. The send path then one-shot-resets it to ordinary + bypass.
  const commitPermissionModeToSession = useCallback((sessionId: string) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    localStorage.setItem(`permissionMode-${normalizedSessionId}`, permissionMode);
  }, [permissionMode]);

  /** Twin of commitPermissionModeToSession for the work mode. */
  const commitWorkModeToSession = useCallback((sessionId: string) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    localStorage.setItem(workModeStorageKey(normalizedSessionId), workMode);
  }, [workMode]);

  /**
   * One-shot modes: the message that just went out keeps the chip that was
   * on, and the composer snaps back to ordinary + bypass so the NEXT
   * message does not write another plan / re-ask the briefing questions /
   * re-invoke the autopilot skill. Pass the session id from the send path
   * — a brand-new chat has no selectedSession.id yet when this runs.
   */
  const resetComposerModesAfterSend = useCallback((sessionId?: string | null) => {
    const modes = getPermissionModesForProvider(provider);
    const idlePerm = idlePermissionMode(modes);
    if (isIdleComposerModes(workMode, permissionMode, modes)) {
      return;
    }

    setWorkMode(IDLE_WORK_MODE);
    setPermissionMode(idlePerm);

    const targetId = (typeof sessionId === 'string' && sessionId.trim()) || selectedSession?.id || '';
    if (targetId) {
      localStorage.setItem(workModeStorageKey(targetId), IDLE_WORK_MODE);
      localStorage.setItem(`permissionMode-${targetId}`, idlePerm);
      return;
    }

    draftWorkModePickedRef.current = true;
    draftPermissionModePickedRef.current = true;
  }, [getPermissionModesForProvider, permissionMode, provider, selectedSession?.id, workMode]);

  const cyclePermissionMode = useCallback(() => {
    const modes = getPermissionModesForProvider(provider);

    const currentIndex = modes.indexOf(permissionMode);
    const nextIndex = (currentIndex + 1) % modes.length;
    selectPermissionMode(modes[nextIndex]);
  }, [permissionMode, provider, getPermissionModesForProvider, selectPermissionMode]);

  const resolvePermissionModeForProvider = useCallback((
    targetProvider: LLMProvider,
    requestedMode: PermissionMode | string,
  ): PermissionMode => {
    const validModes = getPermissionModesForProvider(targetProvider);
    return validModes.includes(requestedMode as PermissionMode)
      ? requestedMode as PermissionMode
      : getDefaultPermissionModeForProvider(targetProvider);
  }, [getDefaultPermissionModeForProvider, getPermissionModesForProvider]);

  const selectProviderModel = useCallback(async (
    targetProvider: LLMProvider,
    model: string,
    sessionId?: string | null,
  ) => {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      // Brand-new chat with no id yet: the pick lives in state until
      // commitSessionModelAndEffort writes it against the real session id.
      draftModelPickedRef.current = true;
      setActiveProviderModel(targetProvider, model);
      return {
        scope: 'default' as const,
        changed: false,
        model,
      };
    }

    const key = effortKey(targetProvider, model, normalizedSessionId);
    const remembered = providerEfforts[key] ?? localStorage.getItem(key) ?? DEFAULT_EFFORT_VALUE;
    const nextEffort = resolveModelEffort(getModelOption(targetProvider, model), { model, effort: remembered });
    const queueKey = `${targetProvider}:${normalizedSessionId}`;
    const write = (effortWritesRef.current[queueKey] ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const response = await authenticatedFetch(
          `/api/providers/${targetProvider}/sessions/${encodeURIComponent(normalizedSessionId)}/active-model`,
          { method: 'POST', body: JSON.stringify({ model, effort: nextEffort }) },
        );
        const body = await response.json() as ChangeActiveModelApiResponse;
        if (!response.ok || !body.success || !body.data?.supported) {
          throw new Error('Unable to change the active model for this session.');
        }
        const resolvedModel = body.data.model || model;
        if (selectedSessionIdRef.current === normalizedSessionId) {
          setActiveProviderModel(targetProvider, resolvedModel);
        }
        setActiveProviderEffort(targetProvider, nextEffort, resolvedModel, normalizedSessionId);
        sessionOverridesRef.current[normalizedSessionId] = {
          model: resolvedModel,
          effort: nextEffort,
        };
        return {
          scope: 'session' as const,
          changed: body.data.changed === true,
          model: resolvedModel,
          effort: nextEffort,
        };
      });
    effortWritesRef.current[queueKey] = write;
    try {
      return await write;
    } finally {
      if (effortWritesRef.current[queueKey] === write) delete effortWritesRef.current[queueKey];
    }
  }, [effortKey, getModelOption, providerEfforts, setActiveProviderEffort, setActiveProviderModel]);

  const selectProviderEffort = useCallback(async (
    targetProvider: LLMProvider,
    effort: string,
    sessionId?: string | null,
  ) => {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      setActiveProviderEffort(targetProvider, effort);
      return {
        scope: 'default' as const,
        changed: false,
        effort,
      };
    }

    const model = providerModels[targetProvider];
    const intent = resolveModelEffort(getModelOption(targetProvider, model), { model, effort });
    // The next send and the controlled range follow intent immediately. Store
    // requests are ordered per session, so an older drag event cannot arrive
    // after reset and become the persisted value shown on another device.
    setActiveProviderEffort(targetProvider, intent, model, normalizedSessionId);
    sessionOverridesRef.current[normalizedSessionId] = {
      ...sessionOverridesRef.current[normalizedSessionId],
      effort: intent,
    };
    const queueKey = `${targetProvider}:${normalizedSessionId}`;
    const write = (effortWritesRef.current[queueKey] ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const activeModel = sessionOverridesRef.current[normalizedSessionId]?.model;
        if (activeModel && activeModel !== model) {
          // A queued model switch superseded this event from the old slider.
          return { scope: 'session' as const, changed: false, effort: intent };
        }
        const response = await authenticatedFetch(
          `/api/providers/${targetProvider}/sessions/${encodeURIComponent(normalizedSessionId)}/active-effort`,
          { method: 'POST', body: JSON.stringify({ effort: intent }) },
        );
        const body = await response.json() as ChangeActiveEffortApiResponse;
        if (!response.ok || !body.success || !body.data?.supported) {
          throw new Error('Unable to change the active effort for this session.');
        }
        return { scope: 'session' as const, changed: body.data.changed === true, effort: intent };
      });
    effortWritesRef.current[queueKey] = write;
    try {
      return await write;
    } finally {
      if (effortWritesRef.current[queueKey] === write) delete effortWritesRef.current[queueKey];
    }
  }, [getModelOption, providerModels, setActiveProviderEffort]);

  const currentProviderEffortOptions = useMemo(() => {
    return getEffortOptionsForModel(provider, providerModels[provider]);
  }, [getEffortOptionsForModel, provider, providerModels]);
  const currentProviderEffort = useMemo(() => {
    const model = providerModels[provider];
    const override = providerEfforts[effortKey(provider, model)];
    return resolveChatEffort(
      getModelOption(provider, model), selectedSession?.id,
      override === undefined ? undefined : { model, effort: override },
      newChatDefaults[provider],
    );
  }, [effortKey, getModelOption, provider, providerEfforts, providerModels, selectedSession?.id, newChatDefaults]);

  // Twin of commitPermissionModeToSession: a chat composed before it had an id
  // (model and level picked on the empty screen) records those choices against
  // the real session the moment it exists. Without this the picks would live
  // only in state and the chat would show the account default again when
  // reopened, since in-chat picks no longer touch that default.
  // Resolves once the choice is recorded (or failed — never rejects): the relay
  // waits for it so the continuation chat's first send already uses this model.
  // `choice` pins an explicit engine/model/effort (the relay's parent chat)
  // instead of whatever the composer shows at call time.
  const commitSessionModelAndEffort = useCallback(async (
    sessionId: string,
    choice?: { provider: LLMProvider; model: string; effort: string },
  ): Promise<void> => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }

    const targetProvider = choice?.provider ?? provider;
    const targetModel = choice?.model ?? providerModels[provider];
    const key = effortKey(targetProvider, targetModel, normalizedSessionId);
    localStorage.setItem(key, choice?.effort ?? currentProviderEffort);
    await selectProviderModel(targetProvider, targetModel, normalizedSessionId)
      .catch((error) => {
        console.warn('Failed to record the new session model:', error);
      });

  }, [currentProviderEffort, effortKey, provider, providerModels, selectProviderModel]);

  // If a fresh draft sits on a disconnected cloud provider (e.g. expired
  // Anthropic/OpenAI subscription left in localStorage), snap to the first
  // connected provider so users never land on a dead engine. Local models on
  // `claude` are exempt because they talk to Ollama without Anthropic OAuth.
  // Conversely, if a stale cache temporarily bounced an untouched draft away
  // from the Settings default engine, snap back once that engine confirms auth.
  useEffect(() => {
    if (selectedSession?.id || draftProviderPickedRef.current) return;
    const preferred = readDefaultChatProvider() ?? defaultProviderRef.current;
    if (
      preferred
      && preferred !== provider
      && !draftModelPickedRef.current
      && providerAuthCatalog[preferred]?.authenticated === true
    ) {
      setProviderRaw(preferred);
      if (!isEmbedded) {
        localStorage.setItem('selected-provider', preferred);
      }
      return;
    }
    if (
      !shouldAutoFallbackProvider({
        provider,
        defaultProvider: preferred,
        authCatalog: providerAuthCatalog,
        hasLiveAuthCatalog,
        isLocalModel: provider === 'claude' && isLocalModelId(providerModels.claude),
      })
    ) {
      return;
    }
    const fallback = pickFallbackConnectedProvider(providerAuthCatalog, readOpenCodeModelsVisible());
    if (fallback && fallback !== provider) {
      setProviderRaw(fallback);
      if (!isEmbedded) {
        localStorage.setItem('selected-provider', fallback);
      }
    }
  }, [selectedSession?.id, provider, providerAuthCatalog, hasLiveAuthCatalog, providerModels.claude, isEmbedded]);

  return {
    provider,
    setProvider,
    preserveNextDraftProvider,
    cursorModel,
    setCursorModel,
    claudeModel,
    setClaudeModel,
    codexModel,
    setCodexModel,
    currentProviderEffort,
    currentProviderEffortOptions,
    opencodeModel,
    setOpenCodeModel,
    kimiModel,
    setKimiModel,
    geminiModel,
    setGeminiModel,
    grokModel,
    setGrokModel,
    permissionMode,
    setPermissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    cyclePermissionMode,
    selectPermissionMode,
    commitPermissionModeToSession,
    commitSessionModelAndEffort,
    workMode,
    selectWorkMode,
    commitWorkModeToSession,
    resetComposerModesAfterSend,
    availablePermissionModes: getPermissionModesForProvider(provider),
    supportsWorkModeForProvider,
    providerModels,
    providerModelCatalog,
    providerAuthCatalog,
    providerModelCacheCatalog,
    providerModelsLoading,
    providerModelsRefreshing,
    hardRefreshProviderModels: () => loadProviderModels({ bypassCache: true }),
    selectProviderModel,
    selectProviderEffort,
    setStoredProviderModel,
    setStoredProviderEffort,
    resolvePermissionModeForProvider,
  };
}

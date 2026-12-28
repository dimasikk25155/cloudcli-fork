import type { LLMProvider, ProviderModelOption, ProviderModelsDefinition } from '../../../types/app';
import {
  GEMINI_MENU_FALLBACK,
  LOCAL_MODEL_GROUP_LABEL,
  SELECTABLE_PROVIDERS,
  isLocalModelId,
  selectableModels,
  stripLocalModelPrefix,
} from '../../../utils/providerSelectionPolicy';

import { COMPOSER_MODEL_GROUP_LABELS, listProviderInComposer } from './openCodeModelMenu';

export type ProviderAuthSummary = {
  installed: boolean;
  authenticated: boolean;
};

export type ProviderAuthCatalog = Partial<Record<LLMProvider, ProviderAuthSummary>>;

export function isCloudProviderAvailable(
  provider: LLMProvider,
  authCatalog?: ProviderAuthCatalog,
): boolean {
  return authCatalog?.[provider]?.authenticated !== false;
}

/**
 * Drops a stale `authenticated: false` entry for the user's Settings default
 * engine when hydrating from localStorage. A single past transient auth glitch
 * must not hide the default engine or bounce a fresh tab to Grok before the
 * server responds with live auth status.
 */
export function sanitizeCachedProviderAuthCatalog(
  cached: ProviderAuthCatalog,
  defaultProvider: LLMProvider | null | undefined,
): ProviderAuthCatalog {
  if (!defaultProvider) return cached;
  const entry = cached[defaultProvider];
  if (!entry || entry.authenticated !== false) return cached;
  const next: ProviderAuthCatalog = { ...cached };
  delete next[defaultProvider];
  return next;
}

/**
 * Decides whether a draft chat should auto-bounce off its current provider to
 * a connected fallback. Never bounces off the user's Settings default engine
 * based solely on a stale localStorage cache before the first live server auth
 * snapshot arrives.
 */
export function shouldAutoFallbackProvider(args: {
  provider: LLMProvider;
  defaultProvider: LLMProvider | null | undefined;
  authCatalog: ProviderAuthCatalog;
  hasLiveAuthCatalog: boolean;
  isLocalModel: boolean;
}): boolean {
  if (args.isLocalModel) return false;
  const status = args.authCatalog[args.provider];
  if (!status || status.authenticated) return false;
  if (!args.hasLiveAuthCatalog && args.defaultProvider === args.provider) {
    return false;
  }
  return true;
}

export function canUseLocalModels(_authCatalog?: ProviderAuthCatalog): boolean {
  // Local Ollama models talk directly to /api/chat (server/local-ollama-chat.ts)
  // without spawning Claude Code CLI, so they remain available regardless of
  // Claude CLI installation or Anthropic auth status.
  return true;
}

export function pickFallbackConnectedProvider(
  authCatalog: ProviderAuthCatalog,
  showOpenCode: boolean,
): LLMProvider | null {
  for (const candidate of SELECTABLE_PROVIDERS) {
    if (!listProviderInComposer(candidate, showOpenCode)) continue;
    if (authCatalog[candidate]?.authenticated === true) {
      return candidate;
    }
  }
  return null;
}

function visibleCloudModels(
  target: LLMProvider,
  catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>,
): ProviderModelOption[] {
  const listed = selectableModels(target, catalog[target]).filter((option) => !isLocalModelId(option.value));
  if (target === 'gemini' && listed.length === 0) {
    return [GEMINI_MENU_FALLBACK];
  }
  return listed;
}

function visibleLocalModels(
  catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>,
  authCatalog?: ProviderAuthCatalog,
): ProviderModelOption[] {
  if (!canUseLocalModels(authCatalog)) return [];
  return selectableModels('claude', catalog.claude)
    .filter((option) => isLocalModelId(option.value))
    .map((option) => ({
      ...option,
      label: stripLocalModelPrefix(option.label),
      group: LOCAL_MODEL_GROUP_LABEL,
    }));
}

export type BuildComposerModelMenuArgs = {
  provider: LLMProvider;
  currentModel: string;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerAuthCatalog?: ProviderAuthCatalog;
  hasRunningSession: boolean;
  isEmbedded: boolean;
  showOpenCodeModels: boolean;
  inNewChatLabel: string;
};

export function buildComposerModelMenu({
  provider,
  currentModel,
  providerModelCatalog,
  providerAuthCatalog,
  hasRunningSession,
  isEmbedded,
  showOpenCodeModels,
  inNewChatLabel,
}: BuildComposerModelMenuArgs): {
  options: ProviderModelOption[];
  providerByModel: Map<string, LLMProvider>;
} {
  const providerByModel = new Map<string, LLMProvider>();
  const options: ProviderModelOption[] = [];
  const isCurrentLocal = provider === 'claude' && isLocalModelId(currentModel);
  const localModels = visibleLocalModels(providerModelCatalog, providerAuthCatalog);

  const pushOption = (
    option: ProviderModelOption,
    targetProvider: LLMProvider,
    markNewChat: boolean,
  ) => {
    if (providerByModel.has(option.value)) return;
    providerByModel.set(option.value, targetProvider);
    options.push(
      markNewChat
        ? { ...option, label: `${option.label} · ${inNewChatLabel}` }
        : option,
    );
  };

  const pushLocalSection = (markNewChat: boolean) => {
    for (const option of localModels) {
      pushOption(option, 'claude', markNewChat);
    }
  };

  const pushCloudProvider = (target: LLMProvider, markNewChat: boolean) => {
    if (!listProviderInComposer(target, showOpenCodeModels)) return;
    if (!isCloudProviderAvailable(target, providerAuthCatalog)) return;
    const group = COMPOSER_MODEL_GROUP_LABELS[target];
    for (const option of visibleCloudModels(target, providerModelCatalog)) {
      pushOption({ ...option, group }, target, markNewChat);
    }
  };

  // 1. Current active engine / local section first.
  if (isCurrentLocal) {
    if (localModels.length > 0) {
      pushLocalSection(false);
    } else if (hasRunningSession && currentModel) {
      const existing = providerModelCatalog.claude?.OPTIONS.find((o) => o.value === currentModel);
      pushOption(
        {
          ...(existing ?? { value: currentModel, label: currentModel }),
          label: stripLocalModelPrefix(existing?.label ?? currentModel),
          group: LOCAL_MODEL_GROUP_LABEL,
        },
        'claude',
        false,
      );
    }
  } else if (listProviderInComposer(provider, showOpenCodeModels)) {
    if (isCloudProviderAvailable(provider, providerAuthCatalog)) {
      pushCloudProvider(provider, false);
    } else if (hasRunningSession && currentModel) {
      // Keep the current historical session's model visible on the chip without
      // advertising other models of a disconnected subscription.
      const existing = providerModelCatalog[provider]?.OPTIONS.find((o) => o.value === currentModel);
      pushOption(
        {
          ...(existing ?? { value: currentModel, label: currentModel }),
          group: COMPOSER_MODEL_GROUP_LABELS[provider],
        },
        provider,
        false,
      );
    }
  }

  // A chat on the canvas cannot open «в новом чате»: its own engine only.
  if (isEmbedded) {
    if (provider === 'claude' && !isCurrentLocal) {
      pushLocalSection(false);
    }
    return { options, providerByModel };
  }

  // 2. Other connected cloud providers.
  for (const candidate of SELECTABLE_PROVIDERS) {
    if (candidate === provider && !isCurrentLocal) continue;
    pushCloudProvider(candidate, hasRunningSession && candidate !== provider);
  }

  // 3. Dedicated Local (Ollama) section — independent of Anthropic subscription.
  if (!isCurrentLocal) {
    pushLocalSection(hasRunningSession && provider !== 'claude');
  }

  return { options, providerByModel };
}

export type EmptyStateModelGroup = {
  key: string;
  providerId: LLMProvider;
  name: string;
  isLocal?: boolean;
  models: ProviderModelOption[];
};

export function buildEmptyStateModelGroups(args: {
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerAuthCatalog?: ProviderAuthCatalog;
  showOpenCodeModels: boolean;
  providerModelsLoading: boolean;
}): EmptyStateModelGroup[] {
  const { providerModelCatalog, providerAuthCatalog, showOpenCodeModels, providerModelsLoading } = args;
  const groups: EmptyStateModelGroup[] = [];

  for (const providerId of SELECTABLE_PROVIDERS) {
    if (!listProviderInComposer(providerId, showOpenCodeModels)) continue;
    if (!isCloudProviderAvailable(providerId, providerAuthCatalog)) continue;
    const models = visibleCloudModels(providerId, providerModelCatalog);
    if (models.length === 0 && !providerModelsLoading) continue;
    groups.push({
      key: providerId,
      providerId,
      name: COMPOSER_MODEL_GROUP_LABELS[providerId] ?? providerId,
      models,
    });
  }

  const localModels = visibleLocalModels(providerModelCatalog, providerAuthCatalog);
  if (localModels.length > 0) {
    groups.push({
      key: 'local',
      providerId: 'claude',
      name: LOCAL_MODEL_GROUP_LABEL,
      isLocal: true,
      models: localModels,
    });
  }

  return groups;
}

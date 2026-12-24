import type { LLMProvider, ProviderModelOption, ProviderModelsDefinition } from '../types/app';

/** New choices only. Runtime provider types and historical sessions stay intact. */
export const SELECTABLE_PROVIDERS = ['gemini', 'claude', 'codex', 'grok', 'opencode'] as const;
export type SelectableProvider = typeof SELECTABLE_PROVIDERS[number];
/** Default Gemini 4 row. Effort-suffixed ids (`gemini-4-neon-<effort>`) collapse onto their stem. */
export const GEMINI_MODEL_ID = 'gemini-4-neon';

const GEMINI_SUFIX_FAMILY = /^(gemini-(?:4-(?:hydrogen|neon|carbon)|helium)|claude-(?:opus|sonnet)-\d+(?:-\d+)*)-(low|medium|high|xhigh)$/;

/** Old menu rows or raw CLI init events stored the level in the model id. The chip owns it now. */
export function canonicalGeminiModel(model: string | null | undefined): string | null {
  if (!model) return model ?? null;
  const match = GEMINI_SUFIX_FAMILY.exec(model);
  return match ? match[1] : model;
}

export function geminiEffortFromLegacyModel(model: string | null | undefined): string | null {
  if (!model) return null;
  return GEMINI_SUFIX_FAMILY.exec(model)?.[2] ?? null;
}

export const GEMINI_MENU_FALLBACK: ProviderModelOption = {
  value: GEMINI_MODEL_ID,
  label: 'Gemini 4 Neon',
  contextWindow: 1_000_000,
  effort: {
    default: 'high',
    values: [
      { value: 'low' },
      { value: 'medium' },
      { value: 'high' },
      { value: 'xhigh' },
    ],
  },
};

export const SELECTABLE_MODEL_FALLBACKS: Record<SelectableProvider, string> = {
  claude: 'opus[1m]',
  codex: 'gpt-6-sol',
  grok: 'grok-4.7',
  gemini: GEMINI_MODEL_ID,
  // Free OpenCode Zen model: answers even before the user connects a subscription.
  opencode: 'opencode/big-pickle',
};

export const isSelectableProvider = (provider: string | null | undefined): provider is SelectableProvider => (
  SELECTABLE_PROVIDERS.some(candidate => candidate === provider)
);

export const LOCAL_MODEL_IDS = ['local-qwen36-35b', 'local-ornith-9b', 'local-qwen35-9b'] as const;
export const LOCAL_MODEL_GROUP_LABEL = 'Local';

export function isLocalModelId(value: string | null | undefined): boolean {
  return typeof value === 'string' && (LOCAL_MODEL_IDS as readonly string[]).includes(value);
}

export function stripLocalModelPrefix(label: string): string {
  return label.replace(/^Local\s*·\s*/i, '');
}

const OPENCODE_MODEL_ID = /^[a-z0-9][\w.-]*\/[\w.:@/-]+$/i;

/** The backend selects confirmed family versions; UI also rejects unrelated rows. */
export function isSelectableModel(provider: LLMProvider, option: { value: string; hidden?: boolean }): boolean {
  if (option.hidden) return false;
  if (provider === 'claude') return ['opus[1m]', 'sonnet[1m]', 'fable', ...LOCAL_MODEL_IDS].includes(option.value);
  if (provider === 'codex') return /^gpt-\d+(?:\.\d+)*-(?:astra|sol)$/.test(option.value);
  if (provider === 'grok') return ['grok-4.7', 'grok-4.7-build-fast'].includes(option.value);
  if (provider === 'gemini') {
    // Effort-encoded Gemini 4 ids are not menu rows. Retired Gemini CLI ids
    // stay hidden if a stale catalog still lists them. Any other id the
    // server catalog returns (a later Antigravity family) is its own row.
    if (GEMINI_SUFIX_FAMILY.test(option.value)) return false;
    return !/^(?:gemini-2\.5-pro|gemini-3\.1-pro-preview|gemini-3\.5-flash|gemini-2\.5-flash|gemini-3\.1-flash-lite)$/.test(option.value);
  }
  // OpenCode lists only models of providers the user connected (`opencode models`), as provider/model ids.
  if (provider === 'opencode') return OPENCODE_MODEL_ID.test(option.value);
  return false;
}

export function selectableModels(provider: LLMProvider, definition?: ProviderModelsDefinition | null): ProviderModelOption[] {
  return (definition?.OPTIONS ?? []).filter(option => isSelectableModel(provider, option));
}

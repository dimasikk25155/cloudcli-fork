import assert from 'node:assert/strict';
import test from 'node:test';

import type { LLMProvider, ProviderModelsDefinition } from '../../../types/app';

import {
  buildComposerModelMenu,
  buildEmptyStateModelGroups,
  pickFallbackConnectedProvider,
  sanitizeCachedProviderAuthCatalog,
  shouldAutoFallbackProvider,
  type ProviderAuthCatalog,
} from './composerModelMenu.js';

const CATALOG: Partial<Record<LLMProvider, ProviderModelsDefinition>> = {
  gemini: {
    DEFAULT: 'gemini-4-neon',
    OPTIONS: [
      { value: 'gemini-4-neon', label: 'Gemini Neon' },
      { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    ],
  },
  claude: {
    DEFAULT: 'opus[1m]',
    OPTIONS: [
      { value: 'opus[1m]', label: 'Opus 5.5' },
      { value: 'sonnet[1m]', label: 'Sonnet 5' },
      { value: 'local-qwen36-35b', label: 'Local · Qwen3.6 35B без цензуры', hidden: true },
      { value: 'local-ornith-9b', label: 'Local · Ornith 9B' },
      { value: 'local-qwen35-9b', label: 'Local · Qwen3.5 9B' },
    ],
  },
  codex: {
    DEFAULT: 'gpt-6-sol',
    OPTIONS: [
      { value: 'gpt-6-astra', label: 'GPT-6 Astra' },
      { value: 'gpt-6-sol', label: 'GPT-6 Sol' },
    ],
  },
  grok: {
    DEFAULT: 'grok-4.7',
    OPTIONS: [
      { value: 'grok-4.7', label: 'Grok 4.7' },
      { value: 'grok-4.7-build-fast', label: 'Grok 4.7 Fast' },
    ],
  },
};

const ONLY_GEMINI_AND_GROK: ProviderAuthCatalog = {
  gemini: { installed: true, authenticated: true },
  claude: { installed: true, authenticated: false },
  codex: { installed: true, authenticated: false },
  grok: { installed: true, authenticated: true },
  opencode: { installed: true, authenticated: true },
};

test('disconnected Anthropic and OpenAI stay hidden while installed Ollama models get a Local group', () => {
  const { options, providerByModel } = buildComposerModelMenu({
    provider: 'gemini',
    currentModel: 'gemini-4-neon',
    providerModelCatalog: CATALOG,
    providerAuthCatalog: ONLY_GEMINI_AND_GROK,
    hasRunningSession: true,
    isEmbedded: false,
    showOpenCodeModels: false,
    inNewChatLabel: 'в новом чате',
  });

  assert.deepEqual(
    options.map((o) => [o.group, o.value, o.label]),
    [
      ['Antigravity', 'gemini-4-neon', 'Gemini Neon'],
      ['Antigravity', 'claude-opus-5-5', 'Claude Opus 5.5'],
      ['xAI', 'grok-4.7', 'Grok 4.7 · в новом чате'],
      ['xAI', 'grok-4.7-build-fast', 'Grok 4.7 Fast · в новом чате'],
      ['Local', 'local-ornith-9b', 'Ornith 9B · в новом чате'],
      ['Local', 'local-qwen35-9b', 'Qwen3.5 9B · в новом чате'],
    ],
  );
  assert.equal(providerByModel.get('local-qwen35-9b'), 'claude');
  assert.equal(providerByModel.get('grok-4.7'), 'grok');
  assert.equal(providerByModel.has('opus[1m]'), false);
  assert.equal(providerByModel.has('gpt-6-sol'), false);
  assert.equal(providerByModel.has('local-qwen36-35b'), false);
});

test('local chat puts Local first without new-chat suffix and keeps cloud engines below', () => {
  const { options } = buildComposerModelMenu({
    provider: 'claude',
    currentModel: 'local-qwen35-9b',
    providerModelCatalog: CATALOG,
    providerAuthCatalog: ONLY_GEMINI_AND_GROK,
    hasRunningSession: true,
    isEmbedded: false,
    showOpenCodeModels: false,
    inNewChatLabel: 'в новом чате',
  });

  assert.deepEqual(
    options.map((o) => [o.group, o.value, o.label]),
    [
      ['Local', 'local-ornith-9b', 'Ornith 9B'],
      ['Local', 'local-qwen35-9b', 'Qwen3.5 9B'],
      ['Antigravity', 'gemini-4-neon', 'Gemini Neon · в новом чате'],
      ['Antigravity', 'claude-opus-5-5', 'Claude Opus 5.5 · в новом чате'],
      ['xAI', 'grok-4.7', 'Grok 4.7 · в новом чате'],
      ['xAI', 'grok-4.7-build-fast', 'Grok 4.7 Fast · в новом чате'],
    ],
  );
});

test('historical session on a disconnected subscription keeps only its current model on the chip', () => {
  const { options } = buildComposerModelMenu({
    provider: 'claude',
    currentModel: 'opus[1m]',
    providerModelCatalog: CATALOG,
    providerAuthCatalog: ONLY_GEMINI_AND_GROK,
    hasRunningSession: true,
    isEmbedded: false,
    showOpenCodeModels: false,
    inNewChatLabel: 'в новом чате',
  });

  assert.equal(options[0]?.value, 'opus[1m]');
  assert.equal(options.some((o) => o.value === 'sonnet[1m]'), false);
  assert.equal(options.some((o) => o.group === 'Local' && o.value === 'local-qwen35-9b'), true);
});

test('Local group stays available even when Claude CLI is not installed', () => {
  const { options } = buildComposerModelMenu({
    provider: 'gemini',
    currentModel: 'gemini-4-neon',
    providerModelCatalog: CATALOG,
    providerAuthCatalog: {
      ...ONLY_GEMINI_AND_GROK,
      claude: { installed: false, authenticated: false },
    },
    hasRunningSession: false,
    isEmbedded: false,
    showOpenCodeModels: false,
    inNewChatLabel: 'в новом чате',
  });

  assert.equal(options.some((o) => o.group === 'Local' && o.value === 'local-qwen35-9b'), true);
});

test('empty-state model groups hide disconnected providers and split Local into its own group', () => {
  const groups = buildEmptyStateModelGroups({
    providerModelCatalog: CATALOG,
    providerAuthCatalog: ONLY_GEMINI_AND_GROK,
    showOpenCodeModels: false,
    providerModelsLoading: false,
  });

  assert.deepEqual(
    groups.map((g) => [g.key, g.name, g.models.map((m) => m.label)]),
    [
      ['gemini', 'Antigravity', ['Gemini Neon', 'Claude Opus 5.5']],
      ['grok', 'xAI', ['Grok 4.7', 'Grok 4.7 Fast']],
      ['local', 'Local', ['Ornith 9B', 'Qwen3.5 9B']],
    ],
  );
  assert.equal(pickFallbackConnectedProvider(ONLY_GEMINI_AND_GROK, false), 'gemini');
});

test('stale localStorage auth false for Settings default engine is dropped and never bounces drafts to Grok before live auth', () => {
  const poisoned: ProviderAuthCatalog = {
    gemini: { installed: true, authenticated: false },
    claude: { installed: true, authenticated: false },
    codex: { installed: true, authenticated: false },
    grok: { installed: true, authenticated: true },
  };

  const sanitized = sanitizeCachedProviderAuthCatalog(poisoned, 'gemini');
  assert.equal(sanitized.gemini, undefined);
  assert.equal(sanitized.claude?.authenticated, false);
  assert.equal(sanitized.grok?.authenticated, true);

  assert.equal(
    shouldAutoFallbackProvider({
      provider: 'gemini',
      defaultProvider: 'gemini',
      authCatalog: poisoned,
      hasLiveAuthCatalog: false,
      isLocalModel: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoFallbackProvider({
      provider: 'gemini',
      defaultProvider: 'gemini',
      authCatalog: poisoned,
      hasLiveAuthCatalog: true,
      isLocalModel: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoFallbackProvider({
      provider: 'claude',
      defaultProvider: 'gemini',
      authCatalog: poisoned,
      hasLiveAuthCatalog: false,
      isLocalModel: false,
    }),
    true,
  );
});

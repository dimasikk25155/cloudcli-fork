import { execFile } from 'node:child_process';

import { resolveAgyCommandEnv } from '@/modules/providers/list/gemini/agy-proxy.js';
import { buildOpusOrchestratorOptions } from '@/shared/gemini-orchestrator-presets.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import { getContextWindow } from '@/shared/token-pricing.js';
import type {
  ProviderChangeActiveModelInput,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderSessionActiveModelChange,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  resolveGeminiCliPath,
  writeProviderSessionActiveModelChange,
} from '@/shared/utils.js';

/**
 * Antigravity CLI (`agy` 1.5.28, 2026-12-10). `agy models` lists each family
 * as effort ids (`gemini-4-hydrogen-low|medium|high|xhigh`, and on a Pro
 * login also Neon, Carbon, Claude Sonnet/Opus). Ids that share a stem are
 * one model. A live `agy -p --model gemini-4-hydrogen --effort high` was
 * accepted and the init event echoed `model: gemini-4-hydrogen`, so the menu
 * is one row per family and the level rides on `--effort`.
 *
 * Other families, if a later `agy models` lists them, stay their own rows.
 * Two or more ids that share a stem and differ only by a known effort suffix
 * collapse into one row with a chip. A lone `something-high` is left alone.
 */
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'] as const;
type GeminiEffort = typeof EFFORT_ORDER[number];

export const GEMINI_MODEL_ID = 'gemini-4-neon';

export const GEMINI_EFFORT = {
  default: 'high' as const,
  values: EFFORT_ORDER.map((value) => ({ value })),
};

export const GEMINI_FALLBACK_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: GEMINI_MODEL_ID,
      label: 'Gemini 4 Neon',
      description: 'Antigravity · подписка Google, не тратит лимит Claude',
      contextWindow: getContextWindow(GEMINI_MODEL_ID),
      effort: GEMINI_EFFORT,
    },
  ],
  DEFAULT: GEMINI_MODEL_ID,
};

const AGY_MODELS_TIMEOUT_MS = 12_000;
const AGY_MODELS_CACHE_TTL_MS = 5 * 60_000;
const AGY_MODELS_RETRY_DELAY_MS = 1_500;
const EFFORT_SUFFIX = /^(.*)-(low|medium|high|xhigh)$/;

export type AgyModelRow = { id: string; label: string };

/** Lines of `agy models`: `id<TAB>label`. The "Fetching…" banner is not a model. */
export function parseAgyModelsListing(text: string): AgyModelRow[] {
  const rows: AgyModelRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^fetching\b/i.test(trimmed)) continue;
    const tab = trimmed.indexOf('\t');
    const id = (tab === -1 ? trimmed : trimmed.slice(0, tab)).trim();
    const label = tab === -1 ? '' : trimmed.slice(tab + 1).trim();
    if (!id || /\s/.test(id)) continue;
    rows.push({ id, label });
  }
  return rows;
}

function familyLabel(stem: string, members: { label: string; effort: string }[]): string {
  const raw = members.find((member) => member.effort === 'high')?.label || members[0]?.label || stem;
  const stripped = raw
    .replace(/\s*\((?:low|medium|high|xhigh)\)\s*$/i, '')
    .replace(/\s+(?:low|medium|high|xhigh)\s*$/i, '')
    .trim();
  if (stripped) return stripped;
  return stem === GEMINI_MODEL_ID ? 'Gemini 4 Neon' : stem;
}

/**
 * One menu row per family. Gemini 4's four effort ids become one option.
 * Any other id is its own row. Empty input keeps the static Gemini 4 row.
 */
export function buildGeminiCatalog(rows: AgyModelRow[]): ProviderModelsDefinition {
  if (rows.length === 0) return GEMINI_FALLBACK_MODELS;

  const byStem = new Map<string, { label: string; effort: GeminiEffort }[]>();
  for (const row of rows) {
    const match = EFFORT_SUFFIX.exec(row.id);
    if (!match) continue;
    const effort = match[2] as GeminiEffort;
    const list = byStem.get(match[1]) ?? [];
    list.push({ label: row.label, effort });
    byStem.set(match[1], list);
  }

  const options: ProviderModelOption[] = [];
  const emitted = new Set<string>();
  for (const row of rows) {
    const match = EFFORT_SUFFIX.exec(row.id);
    const stem = match?.[1];
    const group = stem ? byStem.get(stem) : undefined;
    if (stem && group && group.length >= 2) {
      if (emitted.has(stem)) continue;
      emitted.add(stem);
      const efforts = EFFORT_ORDER.filter((level) => group.some((member) => member.effort === level));
      options.push({
        value: stem,
        label: familyLabel(stem, group),
        description: stem === GEMINI_MODEL_ID
          ? 'Antigravity · подписка Google, не тратит лимит Claude'
          : (group[0]?.label || stem),
        contextWindow: getContextWindow(stem),
        effort: {
          default: efforts.includes('high') ? 'high' : efforts[efforts.length - 1],
          values: efforts.map((value) => ({ value })),
        },
      });
      continue;
    }
    options.push({
      value: row.id,
      label: row.label || row.id,
      contextWindow: getContextWindow(row.id),
      ...(row.label ? { description: row.label } : {}),
    });
  }

  const opusOrchestrators = buildOpusOrchestratorOptions(rows);
  if (opusOrchestrators.length > 0) {
    let insertAt = -1;
    for (let i = 0; i < options.length; i += 1) {
      if (options[i]?.value.startsWith('gemini-pro-orchestrator')) {
        insertAt = i + 1;
      }
    }
    if (insertAt >= 0) {
      options.splice(insertAt, 0, ...opusOrchestrators);
    } else {
      options.push(...opusOrchestrators);
    }
  }

  const defaultId = options.some((option) => option.value === GEMINI_MODEL_ID)
    ? GEMINI_MODEL_ID
    : options[0]?.value ?? GEMINI_MODEL_ID;
  return { OPTIONS: options, DEFAULT: defaultId };
}

async function readAgyModelsListingOnce(): Promise<string> {
  const env = await resolveAgyCommandEnv(process.env);
  return new Promise((resolve, reject) => {
    execFile(
      resolveGeminiCliPath(),
      ['models'],
      { timeout: AGY_MODELS_TIMEOUT_MS, maxBuffer: 1024 * 1024, env },
      (error, stdout, stderr) => {
        const text = `${stdout ?? ''}\n${stderr ?? ''}`;
        if (parseAgyModelsListing(text).length > 0) {
          resolve(text);
          return;
        }
        reject(error ?? new Error('agy models returned no model ids'));
      },
    );
  });
}

async function readAgyModelsListing(): Promise<string> {
  try {
    return await readAgyModelsListingOnce();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, AGY_MODELS_RETRY_DELAY_MS));
    return readAgyModelsListingOnce();
  }
}

export type AgyModelsReader = () => Promise<string>;

export class GeminiProviderModels implements IProviderModels {
  private cached: { value: ProviderModelsDefinition; expiresAt: number } | null = null;
  private readonly useCache: boolean;

  constructor(private readonly readModels: AgyModelsReader = readAgyModelsListing) {
    this.useCache = readModels === readAgyModelsListing;
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    const now = Date.now();
    if (this.useCache && this.cached && now < this.cached.expiresAt) {
      return this.cached.value;
    }
    try {
      const built = buildGeminiCatalog(parseAgyModelsListing(await this.readModels()));
      if (built.OPTIONS.length > 0) {
        if (this.useCache) {
          this.cached = { value: built, expiresAt: now + AGY_MODELS_CACHE_TTL_MS };
        }
        return built;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[Gemini] agy models failed, using the Gemini 4 fallback:', message);
      if (this.useCache && this.cached) {
        return this.cached.value;
      }
    }
    return GEMINI_FALLBACK_MODELS;
  }

  async getCurrentActiveModel(_sessionId?: string): Promise<ProviderCurrentActiveModel> {
    // Gemini sessions do not record a per-session model on disk, so the
    // provider default is the only honest answer.
    return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
  }

  async changeActiveModel(
    input: ProviderChangeActiveModelInput,
  ): Promise<ProviderSessionActiveModelChange> {
    return writeProviderSessionActiveModelChange('gemini', input);
  }
}

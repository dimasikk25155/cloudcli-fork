import { getContextWindow } from './token-pricing.js';
import type { ProviderModelOption } from './types.js';

/**
 * Virtual Antigravity Orchestrator presets backed by official `agy` CLI flags:
 *   --model gemini-pro-orchestrator --settings '{"orchestrator":{"planner":...,"executor":...}}'
 *
 * Keeps Claude quota focused on planning/review while delegating high-volume
 * file edits, searches, builds, and tests to Gemini Helium or Gemini Neon.
 */
export const OPUS_ORCHESTRATOR_HELIUM_ID = 'gemini-pro-orchestrator-opus-helium';
export const OPUS_ORCHESTRATOR_NEON_ID = 'gemini-pro-orchestrator-opus-neon';

export const OPUS_ORCHESTRATOR_IDS = [
  OPUS_ORCHESTRATOR_HELIUM_ID,
  OPUS_ORCHESTRATOR_NEON_ID,
] as const;

export type OpusOrchestratorPresetId = typeof OPUS_ORCHESTRATOR_IDS[number];

export const DEFAULT_OPUS_PLANNER_STEM = 'claude-opus-5-5';
export const DEFAULT_OPUS_PLANNER_EFFORT = 'medium';

const EFFORT_SUFFIX = /^(.*)-(low|medium|high|xhigh)$/;
const OPUS_STEM_RE = /^claude-opus-(\d+(?:-\d+)*)$/i;
const PLANNER_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'] as const;

export type OpusOrchestratorSettings = {
  orchestrator: {
    planner: string;
    executor: string;
  };
};

export function isOpusOrchestratorPreset(
  model: string | null | undefined,
): model is OpusOrchestratorPresetId {
  return model === OPUS_ORCHESTRATOR_HELIUM_ID || model === OPUS_ORCHESTRATOR_NEON_ID;
}

function stripEffortSuffix(id: string): { stem: string; effort: string | null } {
  const match = EFFORT_SUFFIX.exec(id.trim());
  if (!match) return { stem: id.trim(), effort: null };
  return { stem: match[1], effort: match[2] };
}

function parseVersionTuple(stem: string): number[] | null {
  const match = OPUS_STEM_RE.exec(stem);
  if (!match) return null;
  return match[1].split('-').map((part) => Number.parseInt(part, 10));
}

function compareVersionTuples(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/**
 * Picks the newest `claude-opus-*` family stem from a list of model IDs
 * (e.g. prefers `claude-opus-5-6` over `claude-opus-5-5` automatically).
 */
export function pickLatestOpusStem(modelIds: Iterable<string>): string | null {
  let bestStem: string | null = null;
  let bestVersion: number[] | null = null;

  for (const rawId of modelIds) {
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const { stem } = stripEffortSuffix(rawId);
    const version = parseVersionTuple(stem);
    if (!version) continue;
    if (!bestVersion || compareVersionTuples(version, bestVersion) > 0) {
      bestStem = stem.toLowerCase();
      bestVersion = version;
    }
  }
  return bestStem;
}

function formatOpusVersionLabel(stem: string): string {
  const version = parseVersionTuple(stem);
  return version ? `Opus ${version.join('.')}` : 'Opus';
}

function hasFamilyInRows(rows: ReadonlyArray<{ id: string }>, stem: string): boolean {
  return rows.some((row) => stripEffortSuffix(row.id).stem === stem);
}

/**
 * Builds virtual Opus Orchestrator catalog entries when the live `agy models`
 * listing confirms Orchestrator, Claude Opus, and the target Gemini executor.
 */
export function buildOpusOrchestratorOptions(
  rows: ReadonlyArray<{ id: string; label?: string }>,
): ProviderModelOption[] {
  const hasOrchestrator = rows.some((row) => row.id.startsWith('gemini-pro-orchestrator'));
  if (!hasOrchestrator) return [];

  const opusStem = pickLatestOpusStem(rows.map((row) => row.id));
  if (!opusStem) return [];

  const opusEfforts = new Set<string>();
  for (const row of rows) {
    const parsed = stripEffortSuffix(row.id);
    if (parsed.stem.toLowerCase() === opusStem && parsed.effort) {
      opusEfforts.add(parsed.effort);
    }
  }
  const orderedEfforts = PLANNER_EFFORT_ORDER.filter((level) => opusEfforts.has(level));
  const effortConfig = orderedEfforts.length >= 2
    ? {
        default: orderedEfforts.includes(DEFAULT_OPUS_PLANNER_EFFORT)
          ? DEFAULT_OPUS_PLANNER_EFFORT
          : orderedEfforts[0],
        values: orderedEfforts.map((value) => ({ value })),
      }
    : undefined;

  const opusLabel = formatOpusVersionLabel(opusStem);
  const options: ProviderModelOption[] = [];

  if (hasFamilyInRows(rows, 'gemini-helium')) {
    options.push({
      value: OPUS_ORCHESTRATOR_HELIUM_ID,
      label: 'Orchestrator (Opus → Helium)',
      description: `План и ревью — Claude ${opusLabel}, работа — Gemini Helium`,
      contextWindow: getContextWindow(OPUS_ORCHESTRATOR_HELIUM_ID),
      ...(effortConfig ? { effort: effortConfig } : {}),
    });
  }

  if (hasFamilyInRows(rows, 'gemini-4-neon')) {
    options.push({
      value: OPUS_ORCHESTRATOR_NEON_ID,
      label: 'Orchestrator (Opus → Neon)',
      description: `План и ревью — Claude ${opusLabel}, работа — Gemini Neon`,
      contextWindow: getContextWindow(OPUS_ORCHESTRATOR_NEON_ID),
      ...(effortConfig ? { effort: effortConfig } : {}),
    });
  }

  return options;
}

function resolveRoleModelId(
  stem: string,
  preferredEffort: string,
  catalogOptions?: ReadonlyArray<ProviderModelOption>,
): string {
  const option = catalogOptions?.find((entry) => entry.value.toLowerCase() === stem.toLowerCase());
  if (option) {
    const allowed = option.effort?.values.map((v) => v.value) ?? [];
    if (allowed.length === 0) {
      return option.value;
    }
    const chosen = allowed.includes(preferredEffort)
      ? preferredEffort
      : (option.effort?.default && allowed.includes(option.effort.default)
          ? option.effort.default
          : allowed[allowed.length - 1]);
    return `${option.value}-${chosen}`;
  }
  return preferredEffort ? `${stem}-${preferredEffort}` : stem;
}

/**
 * Resolves a virtual Opus Orchestrator preset into the concrete `agy` launch
 * model (`gemini-pro-orchestrator`) and `--settings` payload.
 *
 * Standalone `--effort` is intentionally omitted by callers because `agy`
 * ignores/rejects `--effort` on Orchestrator; the effort chip drives the
 * planner model suffix instead.
 */
export function resolveOpusOrchestratorLaunch(
  model: string | null | undefined,
  effort?: string | null,
  catalogOptions?: ReadonlyArray<ProviderModelOption>,
): { model: string; settings: OpusOrchestratorSettings } | null {
  if (!isOpusOrchestratorPreset(model)) {
    return null;
  }

  const requested = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
  const plannerEffort = PLANNER_EFFORT_ORDER.includes(requested as typeof PLANNER_EFFORT_ORDER[number])
    ? requested
    : DEFAULT_OPUS_PLANNER_EFFORT;

  const catalogOpusStem = catalogOptions ? pickLatestOpusStem(catalogOptions.map((o) => o.value)) : null;
  const plannerStem = catalogOpusStem || DEFAULT_OPUS_PLANNER_STEM;
  const planner = resolveRoleModelId(plannerStem, plannerEffort, catalogOptions);

  let executorStem = model === OPUS_ORCHESTRATOR_NEON_ID ? 'gemini-4-neon' : 'gemini-helium';
  if (
    executorStem === 'gemini-helium'
    && catalogOptions
    && catalogOptions.length > 0
    && !catalogOptions.some((o) => o.value === 'gemini-helium')
    && catalogOptions.some((o) => o.value === 'gemini-4-hydrogen')
  ) {
    executorStem = 'gemini-4-hydrogen';
  }
  const executor = resolveRoleModelId(executorStem, 'high', catalogOptions);

  return {
    model: 'gemini-pro-orchestrator',
    settings: {
      orchestrator: {
        planner,
        executor,
      },
    },
  };
}

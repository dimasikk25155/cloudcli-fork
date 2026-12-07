/**
 * Limits of teammates (non-admin users) on Dima's paid services.
 *
 * Models are open: a teammate picks any model the catalog offers. What is
 * limited is paid generation — Grok Imagine (Dima's grok.com subscription)
 * and Kie.ai. By default a teammate generates nothing; Dima opens it per user
 * or per project. The server decides per run, from
 * `~/.cloudcli/team-limits/config.json` (read on every run, no restart):
 *
 * {
 *   "default": { "generation": [] },
 *   "users": { "slavik": { "generation": ["grok", "kie"] } },
 *   "projects": {
 *     "/Users/dimasik/Antigravity Project/pavlodar": {
 *       "generation": ["grok"],
 *       "rules": "Клипы — только Grok Imagine, Kie запрещён, ≤10 % недельного лимита Grok в сутки."
 *     }
 *   }
 * }
 *
 * - `generation`: paid generators allowed — `grok` (Imagine tools of the Grok
 *   CLI; otherwise they are removed from the run) and `kie` (the team-kie MCP,
 *   which also needs the login in team-kie/config.json).
 * - `providers`: engines this user may start (absent = Claude, Codex, Grok).
 * - `claudeModels`: optional Claude families (opus, sonnet, haiku, fable);
 *   absent = every model. A forbidden one becomes Sonnet.
 * - `rules`: Dima's words, added to the agent's instruction.
 * Layers, each overriding the previous field by field: `default` → the user
 * (by login) → the project (by full path or folder name).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type TeamGenerator = 'grok' | 'kie';

export type TeamLimits = {
  providers: string[] | null;
  /** null = every Claude model. */
  claudeModels: string[] | null;
  /** Paid generators Dima opened for this user in this project. */
  generation: string[];
  rules: string | null;
};

type RawLimits = {
  providers?: unknown;
  claudeModels?: unknown;
  generation?: unknown;
  rules?: unknown;
};

/** Grok CLI built-in tools that spend Dima's Imagine quota. */
export const GROK_GENERATION_TOOLS = ['image_gen', 'image_edit', 'image_to_video', 'reference_to_video'];
/** The model a forbidden Claude choice falls back to. */
export const TEAM_FALLBACK_CLAUDE_MODEL = 'sonnet[1m]';

export function teamLimitsFile(): string {
  return process.env.NEO3_TEAM_LIMITS_FILE
    || path.join(os.homedir(), '.cloudcli', 'team-limits', 'config.json');
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim().toLowerCase());
}

function readConfig(file: string): { default?: RawLimits; users?: Record<string, RawLimits>; projects?: Record<string, RawLimits> } {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as never : {};
  } catch {
    return {};
  }
}

function projectEntry(projects: Record<string, RawLimits>, projectPath: string | null | undefined): RawLimits {
  if (!projectPath) return {};
  const full = path.resolve(projectPath);
  const name = path.basename(full).toLowerCase();
  const key = Object.keys(projects).find((entry) => path.resolve(entry) === full)
    ?? Object.keys(projects).find((entry) => !entry.includes('/') && entry.toLowerCase() === name);
  return key ? projects[key] ?? {} : {};
}

/** Limits of one teammate (login, case-insensitive) in one project. */
export function teamLimitsFor(
  username: string | null | undefined,
  file = teamLimitsFile(),
  projectPath: string | null = null,
): TeamLimits {
  const config = readConfig(file);
  const users = config.users && typeof config.users === 'object' ? config.users : {};
  const projects = config.projects && typeof config.projects === 'object' ? config.projects : {};
  const key = Object.keys(users).find((name) => name.toLowerCase() === String(username ?? '').toLowerCase());
  const layers: RawLimits[] = [projectEntry(projects, projectPath), key ? users[key] ?? {} : {}, config.default ?? {}];
  const pick = <K extends keyof RawLimits>(field: K) => layers.find((layer) => layer[field] !== undefined)?.[field];
  const rules = pick('rules');
  return {
    providers: stringList(pick('providers')),
    claudeModels: stringList(pick('claudeModels')),
    generation: stringList(pick('generation')) ?? [],
    rules: typeof rules === 'string' && rules.trim() ? rules.trim() : null,
  };
}

export function generationAllowed(generation: readonly string[] | null | undefined, generator: TeamGenerator): boolean {
  return Array.isArray(generation) && generation.includes(generator);
}

/** Claude model family of a model id/alias (`opus[1m]`, `claude-opus-5-5` → opus). */
export function claudeModelFamily(model: unknown): string | null {
  if (typeof model !== 'string' || !model.trim()) return null;
  const lower = model.toLowerCase();
  for (const family of ['opus', 'sonnet', 'haiku', 'fable']) {
    if (lower.includes(family)) return family;
  }
  return null;
}

/**
 * The Claude model a teammate's run may use. No family list = the request as
 * is. With a list: an allowed family passes, anything else (an empty request
 * = the CLI default Opus, other routes) becomes Sonnet unless Opus is listed.
 */
export function allowedClaudeModel(limits: TeamLimits, requested: unknown): unknown {
  if (!limits.claudeModels) {
    return requested;
  }
  const family = claudeModelFamily(requested);
  if (family) {
    return limits.claudeModels.includes(family) ? requested : TEAM_FALLBACK_CLAUDE_MODEL;
  }
  return limits.claudeModels.includes('opus') ? requested : TEAM_FALLBACK_CLAUDE_MODEL;
}

export function providerAllowed(limits: TeamLimits, provider: string): boolean {
  return !limits.providers || limits.providers.includes(provider.toLowerCase());
}

export function teamProviderMessage(limits: TeamLimits): string {
  const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', grok: 'Grok' };
  const list = (limits.providers ?? []).map((name) => names[name] ?? name).join(', ') || 'ни один';
  return `В этом доступе Дима разрешил только: ${list}. Создай новый чат на разрешённом движке.`;
}

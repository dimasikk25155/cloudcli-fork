/**
 * Spending limits of teammates (non-admin users) on Dima's subscriptions.
 *
 * Teammates run Claude, Codex and Grok on Dima's own accounts, so a careless
 * Opus session of a friend eats Dima's weekly limit. The server decides per
 * run, from `~/.cloudcli/team-limits/config.json` (read on every run, no
 * restart):
 *
 * {
 *   "default": { "claudeModels": ["sonnet", "haiku"] },
 *   "users": { "slavik": { "claudeModels": ["sonnet", "haiku", "opus"] } },
 *   "projects": {
 *     "/Users/dimasik/Antigravity Project/pavlodar": {
 *       "providers": ["grok"],
 *       "rules": "Только Grok по подписке Димы, платные API не использовать, ≤10 % недельного лимита Grok в сутки."
 *     }
 *   }
 * }
 *
 * - `providers`: engines this user may start (absent = Claude, Codex, Grok).
 * - `claudeModels`: Claude model families allowed (opus, sonnet, haiku, fable);
 *   a forbidden one becomes Sonnet, the chat still answers.
 * - `rules`: Dima's words, added to the agent's instruction for this user.
 * Layers, each overriding the previous field by field: `default` → the user
 * (by login) → the project (by full path or folder name). No file = the built-in
 * default: no Opus and no Fable for teammates.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type TeamLimits = {
  providers: string[] | null;
  claudeModels: string[];
  rules: string | null;
};

type RawLimits = {
  providers?: unknown;
  claudeModels?: unknown;
  rules?: unknown;
};

export const TEAM_DEFAULT_CLAUDE_MODELS = ['sonnet', 'haiku'];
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
    claudeModels: stringList(pick('claudeModels')) ?? TEAM_DEFAULT_CLAUDE_MODELS,
    rules: typeof rules === 'string' && rules.trim() ? rules.trim() : null,
  };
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
 * The Claude model a teammate's run may use: the requested one when its family
 * is allowed, otherwise Sonnet. An empty request (CLI default = Opus on Dima's
 * plan) also becomes Sonnet unless Opus is allowed.
 */
export function allowedClaudeModel(limits: TeamLimits, requested: unknown): string {
  const family = claudeModelFamily(requested);
  if (family && limits.claudeModels.includes(family)) {
    return String(requested);
  }
  if (!family && typeof requested === 'string' && requested.trim() && limits.claudeModels.includes('opus')) {
    return requested;
  }
  return TEAM_FALLBACK_CLAUDE_MODEL;
}

export function providerAllowed(limits: TeamLimits, provider: string): boolean {
  return !limits.providers || limits.providers.includes(provider.toLowerCase());
}

export function teamProviderMessage(limits: TeamLimits): string {
  const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', grok: 'Grok' };
  const list = (limits.providers ?? []).map((name) => names[name] ?? name).join(', ') || 'ни один';
  return `В этом доступе Дима разрешил только: ${list}. Создай новый чат на разрешённом движке.`;
}

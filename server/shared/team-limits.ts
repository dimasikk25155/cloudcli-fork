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
 * - `providers`: engines this user may start (absent = Claude, Codex, Grok, Gemini).
 * - `claudeModels`: optional Claude families (opus, sonnet, haiku, fable);
 *   absent = every model. A forbidden one becomes Sonnet.
 * - `rules`: Dima's words, added to the agent's instruction.
 * Layers, each overriding the previous field by field: `default` → the user
 * (by login) → the project (by full path or folder name).
 *
 * The admin switches (Settings → Users → project access) live in the same
 * file under `access`, keyed by login and full project path — the most
 * specific layer, set with clicks instead of editing the file:
 *
 *   "access": { "sergey-s": { "/Users/dimasik/Antigravity Project/sergey":
 *     { "deploy": true, "grok": false, "kie": false, "rules": "…" } } }
 *
 * `grok`/`kie` add or remove that generator, `deploy` overrides the
 * team-deploy user list for this project, `rules` are added to the rules
 * above. An absent field keeps what the other layers say.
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
  /** Deploy switch for this user in this project; null = not set (team-deploy list decides). */
  deploy: boolean | null;
};

/** One admin switch row: a teammate in one project. */
export type ProjectPermissions = {
  deploy: boolean;
  grok: boolean;
  kie: boolean;
  rules: string;
};

type RawAccess = {
  deploy?: unknown;
  grok?: unknown;
  kie?: unknown;
  rules?: unknown;
};

type TeamLimitsConfig = {
  default?: RawLimits;
  users?: Record<string, RawLimits>;
  projects?: Record<string, RawLimits>;
  access?: Record<string, Record<string, RawAccess>>;
};

/** Longest custom rules text the switches accept. */
export const MAX_ACCESS_RULES = 2000;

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

function readConfig(file: string): TeamLimitsConfig {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as never : {};
  } catch {
    return {};
  }
}

function realOrResolved(dir: string): string {
  const full = path.resolve(dir);
  try {
    return fs.realpathSync(full);
  } catch {
    return full;
  }
}

/** Same folder: equal paths, or equal once symlinks (T7, /var → /private/var) are resolved. */
function samePath(a: string, b: string): boolean {
  return path.resolve(a) === path.resolve(b) || realOrResolved(a) === realOrResolved(b);
}

function projectEntry(projects: Record<string, RawLimits>, projectPath: string | null | undefined): RawLimits {
  if (!projectPath) return {};
  const full = path.resolve(projectPath);
  const name = path.basename(full).toLowerCase();
  const key = Object.keys(projects).find((entry) => entry.includes('/') && samePath(entry, full))
    ?? Object.keys(projects).find((entry) => !entry.includes('/') && entry.toLowerCase() === name);
  return key ? projects[key] ?? {} : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function loginKey(record: Record<string, unknown>, username: string | null | undefined): string | undefined {
  const wanted = String(username ?? '').toLowerCase();
  return wanted ? Object.keys(record).find((name) => name.toLowerCase() === wanted) : undefined;
}

/** The admin switch row of `username` in `projectPath`, as stored (fields may be absent). */
function accessEntry(config: TeamLimitsConfig, username: string | null | undefined, projectPath: string | null | undefined): RawAccess {
  if (!projectPath || !isRecord(config.access)) return {};
  const key = loginKey(config.access, username);
  const byProject = key ? config.access[key] : null;
  if (!isRecord(byProject)) return {};
  const project = Object.keys(byProject).find((entry) => samePath(entry, projectPath));
  const entry = project ? byProject[project] : null;
  return isRecord(entry) ? entry as RawAccess : {};
}

function joinRules(...parts: Array<string | null>): string | null {
  const text = parts.filter((part): part is string => Boolean(part && part.trim())).map((part) => part.trim()).join(' ');
  return text || null;
}

/** Limits of one teammate (login, case-insensitive) in one project. */
export function teamLimitsFor(
  username: string | null | undefined,
  file = teamLimitsFile(),
  projectPath: string | null = null,
): TeamLimits {
  return limitsFromConfig(readConfig(file), username, projectPath);
}

function limitsFromConfig(config: TeamLimitsConfig, username: string | null | undefined, projectPath: string | null): TeamLimits {
  const users = isRecord(config.users) ? config.users : {};
  const projects = isRecord(config.projects) ? config.projects : {};
  const key = loginKey(users, username);
  const layers: RawLimits[] = [projectEntry(projects, projectPath), key ? users[key] ?? {} : {}, config.default ?? {}];
  const pick = <K extends keyof RawLimits>(field: K) => layers.find((layer) => layer[field] !== undefined)?.[field];
  const rules = pick('rules');
  const access = accessEntry(config, username, projectPath);
  const generation = new Set(stringList(pick('generation')) ?? []);
  for (const generator of ['grok', 'kie'] as const) {
    if (access[generator] === true) generation.add(generator);
    if (access[generator] === false) generation.delete(generator);
  }
  return {
    providers: stringList(pick('providers')),
    claudeModels: stringList(pick('claudeModels')),
    generation: [...generation],
    rules: joinRules(typeof rules === 'string' ? rules : null, typeof access.rules === 'string' ? access.rules : null),
    deploy: typeof access.deploy === 'boolean' ? access.deploy : null,
  };
}

/**
 * What the admin switches show for `username` in each of `projectPaths`:
 * the effective result of every layer. `deployers` is the team-deploy list
 * (used where the deploy switch was never touched). `baseRules` = rules from
 * the other layers, shown as a hint next to the custom text.
 */
export function effectivePermissions(
  username: string,
  projectPaths: readonly string[],
  deployers: ReadonlySet<string>,
  file = teamLimitsFile(),
): Record<string, ProjectPermissions & { baseRules: string | null }> {
  const config = readConfig(file);
  const deployerListed = [...deployers].some((name) => name.toLowerCase() === username.toLowerCase());
  const result: Record<string, ProjectPermissions & { baseRules: string | null }> = {};
  for (const projectPath of projectPaths) {
    const limits = limitsFromConfig(config, username, projectPath);
    const access = accessEntry(config, username, projectPath);
    const base = limitsFromConfig({ ...config, access: {} }, username, projectPath);
    result[projectPath] = {
      deploy: limits.deploy ?? deployerListed,
      grok: limits.generation.includes('grok'),
      kie: limits.generation.includes('kie'),
      rules: typeof access.rules === 'string' ? access.rules : '',
      baseRules: base.rules,
    };
  }
  return result;
}

/** Normalizes one switch row from a request; null = malformed. */
export function parseProjectPermissions(value: unknown): ProjectPermissions | null {
  if (!isRecord(value)) return null;
  const { deploy, grok, kie, rules } = value;
  if (typeof deploy !== 'boolean' || typeof grok !== 'boolean' || typeof kie !== 'boolean') return null;
  if (rules !== undefined && typeof rules !== 'string') return null;
  const text = typeof rules === 'string' ? rules.trim() : '';
  if (text.length > MAX_ACCESS_RULES) return null;
  return { deploy, grok, kie, rules: text };
}

/**
 * Stores switch rows of one login (`{projectPath: permissions}`), leaving
 * every other part of the file as it was. Atomic (temp file + rename); the
 * file before the first change of the day is kept as `config.json.bak-<YYYYMMDD>`.
 */
export function writeProjectPermissions(
  username: string,
  rows: Record<string, ProjectPermissions>,
  file = teamLimitsFile(),
  now = new Date(),
): void {
  let config: TeamLimitsConfig = {};
  let existed = false;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    existed = true;
    if (!isRecord(parsed)) throw new Error('team-limits config is not an object');
    config = parsed as TeamLimitsConfig;
  } catch (error) {
    // A broken file is not overwritten: Dima's hand edits stay recoverable.
    if (existed || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const access: Record<string, Record<string, RawAccess>> = isRecord(config.access) ? { ...config.access } as never : {};
  const key = loginKey(access, username) ?? username;
  const byProject: Record<string, RawAccess> = isRecord(access[key]) ? { ...access[key] } : {};
  for (const [projectPath, perms] of Object.entries(rows)) {
    const existing = Object.keys(byProject).find((entry) => samePath(entry, projectPath));
    if (existing && existing !== projectPath) delete byProject[existing];
    byProject[projectPath] = {
      deploy: perms.deploy,
      grok: perms.grok,
      kie: perms.kie,
      ...(perms.rules ? { rules: perms.rules } : {}),
    };
  }
  access[key] = byProject;
  const next = { ...config, access };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (existed) {
    const day = now.toISOString().slice(0, 10).replace(/-/g, '');
    const backup = `${file}.bak-${day}`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  }
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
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
  const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', gemini: 'Gemini' };
  const list = (limits.providers ?? []).map((name) => names[name] ?? name).join(', ') || 'ни один';
  return `В этом доступе Дима разрешил только: ${list}. Создай новый чат на разрешённом движке.`;
}

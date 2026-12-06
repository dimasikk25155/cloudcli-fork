/**
 * Project jail for non-admin users (Славик, team, …).
 *
 * Every engine process (Claude, Codex, Grok) and every terminal a non-admin
 * starts runs as Dima's macOS user, so without a fence the agent could read
 * `.secrets.env`, other projects or run commands anywhere on the Mac. The jail
 * is a macOS Seatbelt profile applied with `/usr/bin/sandbox-exec`: the home
 * folder and external disks are closed, the project folder is open, plus the
 * engine's own service folders it cannot run without. Whatever the agent
 * spawns inherits the fence — Bash, scripts, MCP servers alike.
 *
 * Seatbelt cannot be nested: inside the jail an engine's own sandbox
 * (Codex workspace-write, Claude `sandbox`) fails, so jailed runs switch those
 * off and rely on this one.
 *
 * Admins are never jailed. Linux installs have no sandbox-exec: there the
 * project grants still filter what a teammate sees, but the engine is not
 * fenced. `NEO3_USER_JAIL=off` switches the jail off (emergencies only).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import TOML from '@iarna/toml';

import { userDb } from '@/modules/database/index.js';
import { codexHome } from '@/shared/codex-paths.js';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** Engines whose processes are wrapped. Other engines are closed to non-admins. */
export const JAILED_PROVIDERS = new Set(['claude', 'codex', 'grok']);

export type UserJail = {
  /** Real path of the only folder the user's agent may touch. */
  root: string;
  /** Plan / read-only runs: the project is readable, not writable. */
  readOnly?: boolean;
  /** Extra files the run may read (attached images in the upload store). */
  readFiles?: string[];
  /** Whose jail: keys the teammate's own Codex folder (`jailCodexHome`). */
  userId?: number;
};

/** Is this user id an active admin? Role comes from the database only. */
function isAdminId(userId: unknown): boolean {
  const id = Number(userId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  return userDb.getUserById(id)?.role === 'admin';
}

/** Off switch for emergencies (`NEO3_USER_JAIL=off`); default is on. */
function jailDisabledByEnv(): boolean {
  return String(process.env.NEO3_USER_JAIL ?? '').toLowerCase() === 'off';
}

export function jailSupported(): boolean {
  return process.platform === 'darwin' && fs.existsSync(SANDBOX_EXEC);
}

/** Neo3's own install folder (the nearest package.json above this file). */
function findAppRoot(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const APP_ROOT = findAppRoot();

/**
 * Parts of Neo3 the jailed engine must read: the bundled Codex binary
 * (node_modules), the threads MCP server (dist-server) and the neo3-guards
 * mod (claude-plugins) and the secret-guard hook (scripts/hooks). Never the
 * whole folder — it holds `.env`.
 */
const APP_READ_DIRS = ['node_modules', 'dist-server', 'claude-plugins', 'scripts/hooks'];

function realDir(dir: string): string | null {
  try {
    const resolved = fs.realpathSync(dir);
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Jail for a run started by `userId` in `projectPath`.
 * - admin (or jail switched off / unsupported platform) → `null`, no fence;
 * - non-admin with a real project folder → the jail;
 * - non-admin without a project folder → `'deny'`, the run must not start.
 */
export function userJailFor(userId: unknown, projectPath: string | null | undefined): UserJail | 'deny' | null {
  if (isAdminId(userId) || jailDisabledByEnv()) return null;
  if (!jailSupported()) {
    // Linux client installs have no sandbox-exec; access to projects is still
    // filtered, but the engine itself is not fenced there.
    return null;
  }
  const root = projectPath ? realDir(projectPath) : null;
  if (!root || root === '/' || root === realDir(os.homedir())) return 'deny';
  return { root, userId: Number(userId) || 0 };
}

/** Text shown to a non-admin whose run cannot be fenced. */
export const JAIL_DENIED_MESSAGE =
  'Запуск отклонён: у этого чата нет папки проекта, а работать вне своей папки нельзя. '
  + 'Открой чат внутри своего проекта.';

/** Text for engines that cannot be fenced (Cursor, Kimi, OpenCode, Gemini…). */
export const JAIL_PROVIDER_MESSAGE =
  'Этот движок недоступен в командном доступе: используй Claude, Codex или Grok.';

/**
 * Instruction appended to the agent's system prompt, so it stops and tells the
 * person instead of trying to work around the fence.
 */
export function jailInstruction(jail: UserJail): string {
  return [
    'Ты работаешь в командном доступе Neo3. Человек в этом чате — хозяин этого проекта: задачи ставит он, решения принимает он, отчитываешься ему.',
    'Работай самостоятельно и доводи задачу до результата: сам читай код, запускай команды, ставь зависимости внутри папки проекта, проверяй сделанное.'
      + ' Не перекладывай работу на других людей: не предлагай «передать запрос Диме», «спросить у Димы» или «попросить администратора» — Дима в этом проекте не участвует.',
    'Общие инструкции, которые говорят про Диму, его компьютеры и сервисы (Windows и её Загрузки, Safari, VPS, вольт Obsidian, мост, его боты), к этому чату не относятся: этих ресурсов здесь нет, не упоминай их.',
    `Разрешена только папка проекта ${jail.root}` + (jail.readOnly ? ' (только чтение)' : '') + '.'
      + ' Всё за её пределами (родительские папки, другие проекты, домашняя папка, ключи, системные настройки, общие настройки и навыки агентов) заблокировано системой — это не ошибка, обходить блокировку нельзя.',
    'Если задача упирается в то, чего нет внутри папки (ключ API, доступ к серверу, аккаунт, оплата), сделай всё, что возможно внутри проекта, а человеку в чате коротко и конкретно скажи, что нужно от него самого (например: «вставь ключ в .env проекта»), и продолжай работу.',
  ].join('\n');
}

/** Claude stores a project's transcripts under ~/.claude/projects/<cwd with non-alphanumerics → '-'>. */
function claudeProjectsKey(dir: string): string {
  return dir.replace(/[^a-zA-Z0-9]/g, '-');
}

function sbString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function sbRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * Files of Dima's agent setup a jailed run may read but never write
 * (relative to home): global instructions and settings of every engine.
 */
export const JAIL_PROTECTED_FILES = [
  '.claude/CLAUDE.md', '.claude/settings.json', '.claude/settings.local.json',
  '.claude/keybindings.json', '.claude/config.json',
  '.grok/AGENTS.md', '.grok/config.toml',
];

/**
 * Folders of Dima's agent setup a jailed run may read but never write:
 * hooks, skills, plugins, agents, commands, scripts of the engines, and
 * ~/.local/bin + ~/.local/share (his CLI tools and the engine binaries).
 */
export const JAIL_PROTECTED_DIRS = [
  '.claude/agents', '.claude/commands', '.claude/hooks', '.claude/skills', '.claude/skills-backup',
  '.claude/plugins', '.claude/local-plugins', '.claude/scripts', '.claude/statusline',
  '.claude/workflows', '.claude/dev-mods', '.claude/output-styles', '.claude/rules',
  '.grok/bin', '.grok/bundled', '.grok/vendor', '.grok/installed-plugins',
  '.local/bin', '.local/share', '.local/lib',
];

/**
 * Seatbelt profile for one jail. Later rules win, so the order is:
 * close home + disks → reopen what engines need → close their private
 * history again → open the project.
 */
export function buildJailProfile(jail: UserJail, home = os.homedir(), appRoot = APP_ROOT): string {
  const h = (rel: string) => sbString(path.join(home, rel));
  const rw = '(allow file-read* file-write*';
  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    // Home and external disks: nothing readable or writable by default.
    `(deny file-read* file-write* (subpath ${sbString(home)}) (subpath "/Volumes"))`,
    ...(codexHome(home) !== path.join(home, '.codex')
      ? [`(deny file-read* file-write* (subpath ${sbString(codexHome(home))}))`] : []),
    // stat() along the path is fine (realpath, cwd); listing or reading is not.
    '(allow file-read-metadata)',
    // Engines and their toolchains.
    // Not ~/.claude.json (MCP keys) and not ~/.codex (Dima's Codex chats):
    // Claude runs without it, Codex gets the teammate's own folder below.
    `${rw} (subpath ${h('.claude')}) (subpath ${h('.grok')})`,
    `  (literal ${sbString(path.join(codexHome(home), 'auth.json'))}) (subpath ${sbString(jailCodexHome(jail, home))})`,
    `  (subpath ${h('.local')}) (subpath ${h('.npm')}) (subpath ${h('.cache')})`,
    `  (subpath ${h('Library/Caches')}) (subpath ${h('Library/Keychains')}))`,
    `(allow file-read* (literal ${h('.gitconfig')}) (literal ${h('.npmrc')})`,
    `  (literal ${h('.zshrc')}) (literal ${h('.zprofile')}) (literal ${h('.zshenv')}) (literal ${h('.profile')})`,
    `  (subpath ${h('Library/Preferences')}))`,
    ...(appRoot
      ? [`(allow file-read* ${APP_READ_DIRS.map((dir) => `(subpath ${sbString(path.join(appRoot, dir))})`).join(' ')})`]
      : []),
    // Dima's own history inside the engine folders stays closed.
    `(deny file-read* file-write* (subpath ${h('.claude/projects')}) (subpath ${h('.claude/backups')})`,
    `  (subpath ${h('.claude/paste-cache')}) (subpath ${h('.claude/plans')}) (subpath ${h('.claude/night-shift')})`,
    `  (literal ${h('.claude/token-usage-log.md')}))`,
    `(deny file-read* (literal ${h('.claude/history.jsonl')}) (subpath ${h('.claude/file-history')}))`,
    `(deny file-read* file-write* (subpath ${h('.grok/sessions')}) (subpath ${h('.grok/memory-v2')})`,
    `  (subpath ${h('.grok/logs')}) (subpath ${h('.grok/memtrace')}))`,
    // Dima's own agent setup is readable (engines load it) but never writable:
    // a teammate's agent must not plant a hook, skill, setting or script that
    // later runs as Dima. Engines keep writing their caches, todos and chats.
    `(deny file-write* ${JAIL_PROTECTED_FILES.map((rel) => `(literal ${h(rel)})`).join(' ')}`,
    `  ${JAIL_PROTECTED_DIRS.map((rel) => `(subpath ${h(rel)})`).join(' ')})`,
    // …except this project's own chats (Claude: cwd with non-alphanumerics →
    // '-'; Grok: url-encoded cwd), subfolders included.
    `${rw} (regex #"^${sbRegexLiteral(path.join(home, '.claude/projects', claudeProjectsKey(jail.root)))}")`,
    `  (regex #"^${sbRegexLiteral(path.join(home, '.grok/sessions', encodeURIComponent(jail.root)))}"))`,
    // Dima's Telegram MCP answers anyone on loopback without a password:
    // teammates reach it only through the gatekeeper (team-telegram).
    '(deny network-outbound (remote tcp "localhost:8765"))',
    // The project itself.
    jail.readOnly
      ? `(allow file-read* (subpath ${sbString(jail.root)}))`
      : `${rw} (subpath ${sbString(jail.root)}))`,
  ];
  const readFiles = (jail.readFiles ?? []).filter((file) => path.isAbsolute(file));
  if (readFiles.length > 0) {
    lines.push(`(allow file-read* ${readFiles.map((file) => `(literal ${sbString(file)})`).join(' ')})`);
  }
  return lines.join('\n');
}

/**
 * The teammate's own Codex folder (CODEX_HOME): their chats, memories and
 * logs stay apart from Dima's ~/.codex. Sign-in is shared through a link to
 * ~/.codex/auth.json (Codex rewrites that file in place, so a token refresh
 * reaches both).
 */
export function jailCodexHome(jail: UserJail, home = os.homedir()): string {
  return path.join(home, '.cloudcli', 'jail', 'users', String(jail.userId ?? 0), 'codex');
}

/**
 * Creates the teammate's Codex folder for this run: the shared sign-in link
 * and a config with Dima's model settings, the threads MCP server and trust
 * for this project only — none of his other MCP servers, hooks or projects.
 */
export function prepareCodexHome(jail: UserJail, home = os.homedir(), telegramUrl?: string, kieUrl?: string): string {
  const dir = jailCodexHome(jail, home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const authLink = path.join(dir, 'auth.json');
  const sourceAuth = path.join(codexHome(home), 'auth.json');
  let refreshLink = !fs.existsSync(authLink);
  try {
    if (fs.lstatSync(authLink).isSymbolicLink()) {
      refreshLink = path.resolve(dir, fs.readlinkSync(authLink)) !== path.resolve(sourceAuth);
    }
  } catch { /* A missing link is created below; a regular user auth file stays intact. */ }
  if (refreshLink) {
    try { fs.unlinkSync(authLink); } catch { /* no dangling link */ }
    fs.symlinkSync(sourceAuth, authLink);
  }
  let source: Record<string, unknown> = {};
  try {
    source = TOML.parse(fs.readFileSync(path.join(codexHome(home), 'config.toml'), 'utf8')) as Record<string, unknown>;
  } catch { /* no config of Dima's: defaults */ }
  const config: Record<string, unknown> = {};
  for (const key of CODEX_CONFIG_KEYS) {
    if (source[key] !== undefined) config[key] = source[key];
  }
  const threads = (source.mcp_servers as Record<string, unknown> | undefined)?.['neo3-threads'];
  const mcpServers: Record<string, unknown> = {};
  if (threads) mcpServers['neo3-threads'] = threads;
  // Dima's Telegram through the gatekeeper; the run's key travels in env.
  if (telegramUrl) mcpServers.telegram = { url: telegramUrl, bearer_token_env_var: 'NEO3_TEAM_TELEGRAM_TOKEN' };
  // Kie.ai gatekeeper for allowed teammates: the same run token opens it.
  if (kieUrl) mcpServers.kie = { url: kieUrl, bearer_token_env_var: 'NEO3_TEAM_TELEGRAM_TOKEN' };
  if (Object.keys(mcpServers).length > 0) config.mcp_servers = mcpServers;
  config.projects = { [jail.root]: { trust_level: 'trusted' } };
  const file = path.join(dir, 'config.toml');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, TOML.stringify(config as TOML.JsonMap), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return dir;
}

/** Plain model settings copied from Dima's Codex config; nothing that runs programs. */
const CODEX_CONFIG_KEYS = [
  'model',
  'model_reasoning_effort',
  'service_tier',
  'project_doc_fallback_filenames',
  'project_doc_max_bytes',
];

/**
 * Env of a jailed Claude run: no claude.ai connectors (Dima's Gmail,
 * Calendar, Drive ride on the shared subscription).
 */
export const JAIL_CLAUDE_ENV = { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } as const;

/**
 * Grok keeps one project's chats in `~/.grok/sessions/<url-encoded real cwd>/`.
 * Creating that directory asks for write-mode on `~/.grok/sessions` itself.
 * The jail denies that (it would expose every other project's chats), so the
 * first jailed run dies with FS_PERMISSION_DENIED and leaves an empty session
 * folder. Once the directory exists, later runs only write inside it and succeed.
 * Make the directory here, outside the jail, before spawn. Do not chmod the
 * parent: that is the operation the jail is there to forbid.
 */
export function prepareGrokSessionDir(jail: UserJail, grokHome = path.join(os.homedir(), '.grok')): string {
  const dir = path.join(grokHome, 'sessions', encodeURIComponent(jail.root));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** argv that starts `command args…` inside the jail. */
export function jailCommand(jail: UserJail, command: string, args: string[]): { command: string; args: string[] } {
  return { command: SANDBOX_EXEC, args: ['-p', buildJailProfile(jail), command, ...args] };
}

/**
 * Codex is started by its SDK from a binary path, so the jail is a tiny
 * wrapper script: profile and real binary travel in the child env.
 */
export function codexJailWrapperPath(): string {
  const dir = path.join(os.homedir(), '.cloudcli', 'jail');
  const file = path.join(dir, 'codex-jailed.sh');
  const body = '#!/bin/sh\n'
    + '# Written by Neo3 (server/shared/user-jail.ts): runs Codex inside the project jail.\n'
    + 'profile="$NEO3_JAIL_PROFILE"; real="$NEO3_JAIL_REAL"\n'
    // The SDK starts Codex in the server's folder, which the jail closes.
    + 'cd "$NEO3_JAIL_ROOT" || exit 1\n'
    + 'unset NEO3_JAIL_PROFILE NEO3_JAIL_REAL NEO3_JAIL_ROOT\n'
    + `exec ${SANDBOX_EXEC} -p "$profile" "$real" "$@"\n`;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let current = '';
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* first run */ }
  if (current !== body) {
    fs.writeFileSync(file, body, { mode: 0o700 });
  }
  return file;
}

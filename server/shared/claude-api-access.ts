/**
 * «Claude без подписки» — Claude Code по ключу API вместо входа подпиской.
 *
 * Два способа: OpenRouter (его Anthropic-совместимый адрес, ключ OpenRouter)
 * и прямой ключ Anthropic API. Включается в «Настройки → Агенты → Claude →
 * Аккаунт» (модуль `server/modules/claude-api-access/`).
 *
 * Где что лежит:
 *   - выбор (способ, модели, вкл/выкл) — `~/.cloudcli/claude-api-access.json`,
 *     без ключа;
 *   - сам ключ — строка `NEO3_CLAUDE_API_KEY` в файле секретов
 *     (`NEO3_SECRETS_FILE`), как у остальных ключей. В лог, клиенту и в
 *     ответы API значение не попадает.
 *
 * Этот файл — только чтение и сборка env, синхронно: его зовут на каждом
 * старте прогона Claude (`server/claude-sdk.js`), в статусе входа и в
 * 5-часовом страже (прогон по ключу не тратит подписку). Ничего не пишет.
 *
 * OpenRouter (https://openrouter.ai/docs/guides/guides/claude-code-integration):
 * адрес `https://openrouter.ai/api` (не `/api/v1` — Claude Code сам дописывает
 * `/v1/messages`), ключ — в `ANTHROPIC_AUTH_TOKEN`, а `ANTHROPIC_API_KEY`
 * обязан быть ПУСТЫМ: иначе Claude Code идёт с ним прямо в Anthropic.
 */

import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ClaudeApiProvider = 'openrouter' | 'anthropic';

export const CLAUDE_API_PROVIDERS: readonly ClaudeApiProvider[] = ['openrouter', 'anthropic'];

export type ClaudeApiFamily = 'opus' | 'sonnet' | 'haiku' | 'fable';

export const CLAUDE_API_FAMILIES: readonly ClaudeApiFamily[] = ['opus', 'sonnet', 'haiku', 'fable'];

export type ClaudeApiModels = Record<ClaudeApiFamily, string>;

/** Имя строки с ключом в файле секретов. Одно на оба способа. */
export const CLAUDE_API_KEY_NAME = 'NEO3_CLAUDE_API_KEY';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api';

/**
 * Модели OpenRouter по умолчанию — версии, сверенные с
 * https://openrouter.ai/api/v1/models 29.11.2026. Версия, а не `~…-latest`:
 * псевдоним даёт предупреждение `unrecognized_model` в Claude Code.
 */
export const DEFAULT_OPENROUTER_MODELS: ClaudeApiModels = {
  opus: 'anthropic/claude-opus-5.5',
  sonnet: 'anthropic/claude-sonnet-5.5',
  haiku: 'anthropic/claude-haiku-5.5',
  fable: 'anthropic/claude-fable-5.2',
};

/** Что лежит в файле выбора. Ключа здесь нет никогда. */
export type ClaudeApiAccessConfig = {
  enabled: boolean;
  provider: ClaudeApiProvider;
  models: ClaudeApiModels;
  updatedAt: string | null;
};

/** Включённый доступ с ключом — то, что нужно прогону. */
export type ClaudeApiAccess = {
  provider: ClaudeApiProvider;
  models: ClaudeApiModels;
  key: string;
};

export type ClaudeApiAccessPaths = {
  configFile?: string;
  secretsFile?: string;
};

/** Модель OpenRouter: `vendor/name`, `~vendor/name`, `@preset/name`, без `[1m]` (его ставит Neo3). */
export const OPENROUTER_MODEL_PATTERN = /^[~@]?[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function resolveClaudeApiConfigFile(): string {
  return process.env.NEO3_CLAUDE_API_ACCESS_FILE
    || path.join(os.homedir(), '.cloudcli', 'claude-api-access.json');
}

export function resolveClaudeApiSecretsFile(): string {
  return process.env.NEO3_SECRETS_FILE || path.join(os.homedir(), 'Antigravity Project', '.secrets.env');
}

export function isClaudeApiProvider(value: unknown): value is ClaudeApiProvider {
  return typeof value === 'string' && (CLAUDE_API_PROVIDERS as readonly string[]).includes(value);
}

function readModels(raw: unknown): ClaudeApiModels {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const models = { ...DEFAULT_OPENROUTER_MODELS };
  for (const family of CLAUDE_API_FAMILIES) {
    const value = typeof record[family] === 'string' ? (record[family] as string).trim() : '';
    if (value && OPENROUTER_MODEL_PATTERN.test(value)) models[family] = value;
  }
  return models;
}

/** Файл выбора как есть; нет файла или он битый — «выключено». */
export function readClaudeApiAccessConfig(configFile = resolveClaudeApiConfigFile()): ClaudeApiAccessConfig {
  try {
    const parsed = JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>;
    return {
      enabled: parsed.enabled === true && isClaudeApiProvider(parsed.provider),
      provider: isClaudeApiProvider(parsed.provider) ? parsed.provider : 'openrouter',
      models: readModels(parsed.models),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    };
  } catch {
    return { enabled: false, provider: 'openrouter', models: { ...DEFAULT_OPENROUTER_MODELS }, updatedAt: null };
  }
}

const SECRET_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/** Значение строки dotenv так же, как его пишет secrets-stash. */
function decodeSecretValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\\"$`n])/g, (_m, ch: string) => (ch === 'n' ? '\n' : ch));
  }
  return value.replace(/\s+#.*$/, '');
}

/** Значение строки `name` из файла секретов (последняя побеждает); нет файла или строки — null. */
export function readSecretFromFile(name: string, secretsFile = resolveClaudeApiSecretsFile()): string | null {
  let content: string;
  try {
    content = readFileSync(secretsFile, 'utf8');
  } catch {
    return null;
  }
  let found: string | null = null;
  for (const line of content.split('\n')) {
    if (/^\s*#/.test(line)) continue;
    const match = line.match(SECRET_LINE);
    if (match && match[1] === name) {
      found = decodeSecretValue(match[2]).trim() || null;
    }
  }
  return found;
}

/** Ключ из файла секретов; нет файла или строки — null. */
export function readClaudeApiKey(secretsFile = resolveClaudeApiSecretsFile()): string | null {
  return readSecretFromFile(CLAUDE_API_KEY_NAME, secretsFile);
}

/** Доступ по ключу для этого прогона, или null — тогда работает обычная подписка. */
export function readClaudeApiAccess(paths: ClaudeApiAccessPaths = {}): ClaudeApiAccess | null {
  const config = readClaudeApiAccessConfig(paths.configFile);
  if (!config.enabled) return null;
  const key = readClaudeApiKey(paths.secretsFile);
  if (!key) return null;
  return { provider: config.provider, models: config.models, key };
}

/** Какое семейство Claude просит Neo3: `opus[1m]` → opus, `claude-sonnet-5-5` → sonnet. */
export function claudeFamilyOf(model: string): ClaudeApiFamily | null {
  const lower = model.toLowerCase();
  for (const family of CLAUDE_API_FAMILIES) {
    if (lower === family || lower.startsWith(`${family}[`) || lower.includes(`-${family}-`) || lower.endsWith(`-${family}`)) {
      return family;
    }
  }
  return null;
}

/**
 * Модель, которую получит CLI. Anthropic — как есть (это его собственные id
 * и псевдонимы). OpenRouter — модель из выбора; `[1m]` дописывается, когда
 * Neo3 просил окно 1M: без него Claude Code считает окно 200K и сжимает
 * контекст раньше времени. Неизвестный id уходит как есть — пусть его оценит
 * сам OpenRouter, а не догадка здесь.
 */
export function resolveClaudeApiModel(model: string, access: Pick<ClaudeApiAccess, 'provider' | 'models'>): string {
  if (access.provider !== 'openrouter') return model;
  const family = claudeFamilyOf(model);
  if (!family) return model;
  const wantsLongContext = /\[1m\]$/i.test(model) || family === 'fable';
  return wantsLongContext ? `${access.models[family]}[1m]` : access.models[family];
}

/** Переменные, которые иначе пересилили бы ключ: вход подпиской и чужой адрес. */
const COMPETING_AUTH_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_MODEL',
];

/** env процесса Claude с ключом вместо подписки. Исходный объект не меняется. */
export function applyClaudeApiEnv(
  env: Record<string, string | undefined>,
  access: ClaudeApiAccess,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env };
  for (const name of COMPETING_AUTH_ENV) delete next[name];

  if (access.provider === 'anthropic') {
    next.ANTHROPIC_API_KEY = access.key;
    return next;
  }

  next.ANTHROPIC_BASE_URL = OPENROUTER_BASE_URL;
  next.ANTHROPIC_AUTH_TOKEN = access.key;
  // Обязательно пустая строка, а не отсутствие: см. шапку файла.
  next.ANTHROPIC_API_KEY = '';
  // Псевдонимы, которыми CLI зовёт модели сам (подагенты, фоновые запросы).
  next.ANTHROPIC_DEFAULT_OPUS_MODEL = `${access.models.opus}[1m]`;
  next.ANTHROPIC_DEFAULT_SONNET_MODEL = `${access.models.sonnet}[1m]`;
  next.ANTHROPIC_DEFAULT_HAIKU_MODEL = access.models.haiku;
  next.ANTHROPIC_DEFAULT_FABLE_MODEL = `${access.models.fable}[1m]`;
  return next;
}

/** Подпись для статуса входа: «OpenRouter · ключ API». */
export function claudeApiAccessLabel(provider: ClaudeApiProvider): string {
  return provider === 'openrouter' ? 'OpenRouter · ключ API' : 'Anthropic · ключ API';
}

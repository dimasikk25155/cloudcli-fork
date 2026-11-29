/**
 * «Claude без подписки»: сохранить / выключить доступ по ключу API.
 *
 * Читающая половина (что видит прогон) — `server/shared/claude-api-access.ts`.
 * Здесь запись: ключ — в файл секретов через secrets-stash (атомарно,
 * `onExisting: 'replace'`), выбор — в свой JSON (атомарно, 0600, без ключа).
 *
 * Ключ перед сохранением проверяется у самого провайдера: явный отказ
 * (401/403) не сохраняется, сетевой сбой — сохраняется с пометкой
 * «не проверен» (сервер может быть временно без выхода в сеть).
 */

import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  CLAUDE_API_FAMILIES,
  CLAUDE_API_KEY_NAME,
  DEFAULT_OPENROUTER_MODELS,
  OPENROUTER_MODEL_PATTERN,
  isClaudeApiProvider,
  readClaudeApiAccessConfig,
  readClaudeApiKey,
  resolveClaudeApiConfigFile,
  resolveClaudeApiSecretsFile,
  type ClaudeApiAccessConfig,
  type ClaudeApiModels,
  type ClaudeApiProvider,
} from '@/shared/claude-api-access.js';
import { stashSecret } from '@/modules/secrets-stash/index.js';

export class ClaudeApiAccessError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    // Только фиксированные тексты: ничего из ключа сюда не попадает.
    super(message);
    this.name = 'ClaudeApiAccessError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type KeyCheck = 'ok' | 'rejected' | 'unverified';

/**
 * Пробный вызов основной модели (Sonnet) через OpenRouter — 1 токен.
 * Ключ может быть верным, а модель — недоступной: 29.11 ключ OpenRouter
 * Димы получил на моделях Anthropic 403 «violation of provider Terms Of
 * Service», хотя DeepSeek тем же ключом отвечал. Лучше узнать это в
 * настройках, чем первым сообщением в чате.
 */
export type ModelCheck = {
  state: 'ok' | 'refused' | 'not_found' | 'no_credits' | 'unverified';
  model: string;
};

export type ClaudeApiAccessStatus = {
  enabled: boolean;
  provider: ClaudeApiProvider;
  models: ClaudeApiModels;
  defaults: ClaudeApiModels;
  keySaved: boolean;
  updatedAt: string | null;
};

export type SaveInput = {
  provider?: unknown;
  key?: unknown;
  models?: unknown;
};

export type ClaudeApiAccessDeps = {
  configFile?: string;
  secretsFile?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

const MAX_KEY_LENGTH = 512;
const CHECK_TIMEOUT_MS = 15_000;

function status(deps: ClaudeApiAccessDeps): ClaudeApiAccessStatus {
  const config = readClaudeApiAccessConfig(deps.configFile ?? resolveClaudeApiConfigFile());
  return {
    enabled: config.enabled,
    provider: config.provider,
    models: config.models,
    defaults: { ...DEFAULT_OPENROUTER_MODELS },
    keySaved: readClaudeApiKey(deps.secretsFile ?? resolveClaudeApiSecretsFile()) !== null,
    updatedAt: config.updatedAt,
  };
}

function validateKey(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new ClaudeApiAccessError('Ключ — строка', 400, 'BAD_KEY');
  const key = raw.trim();
  if (!key) return null;
  if (key.length > MAX_KEY_LENGTH || /\s/.test(key) || key.includes('\0')) {
    throw new ClaudeApiAccessError('Ключ выглядит неверно: без пробелов и переносов строк', 400, 'BAD_KEY');
  }
  return key;
}

function validateModels(raw: unknown, current: ClaudeApiModels): ClaudeApiModels {
  if (raw === undefined || raw === null) return current;
  if (typeof raw !== 'object') throw new ClaudeApiAccessError('Модели — объект', 400, 'BAD_MODEL');
  const record = raw as Record<string, unknown>;
  const models = { ...current };
  for (const family of CLAUDE_API_FAMILIES) {
    if (record[family] === undefined) continue;
    const value = typeof record[family] === 'string' ? (record[family] as string).trim() : '';
    if (!value) {
      models[family] = DEFAULT_OPENROUTER_MODELS[family];
      continue;
    }
    if (!OPENROUTER_MODEL_PATTERN.test(value) || value.length > 120) {
      throw new ClaudeApiAccessError(
        `Модель «${family}»: нужен id OpenRouter вида anthropic/claude-sonnet-5.5`,
        400,
        'BAD_MODEL',
      );
    }
    models[family] = value;
  }
  return models;
}

/** Ключ у провайдера: 200 — принят, 401/403 — нет, остальное — не проверен. */
export async function checkKeyWithProvider(
  provider: ClaudeApiProvider,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KeyCheck> {
  const request: { url: string; headers: Record<string, string> } = provider === 'openrouter'
    ? { url: 'https://openrouter.ai/api/v1/key', headers: { Authorization: `Bearer ${key}` } }
    : {
      url: 'https://api.anthropic.com/v1/models?limit=1',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    };
  try {
    const response = await fetchImpl(request.url, {
      headers: request.headers,
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (response.ok) return 'ok';
    if (response.status === 401 || response.status === 403) return 'rejected';
    return 'unverified';
  } catch {
    return 'unverified';
  }
}

export async function checkModelWithOpenRouter(
  key: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelCheck> {
  try {
    const response = await fetchImpl('https://openrouter.ai/api/v1/messages', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }),
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS * 2),
    });
    if (response.ok) return { state: 'ok', model };
    if (response.status === 402) return { state: 'no_credits', model };
    if (response.status === 403) return { state: 'refused', model };
    if (response.status === 404 || response.status === 400) return { state: 'not_found', model };
    return { state: 'unverified', model };
  } catch {
    return { state: 'unverified', model };
  }
}

async function writeConfigAtomically(file: string, config: ClaudeApiAccessConfig): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function createClaudeApiAccessService(deps: ClaudeApiAccessDeps = {}) {
  const configFile = () => deps.configFile ?? resolveClaudeApiConfigFile();
  const secretsFile = () => deps.secretsFile ?? resolveClaudeApiSecretsFile();
  const now = deps.now ?? (() => new Date());

  return {
    getStatus(): ClaudeApiAccessStatus {
      return status({ configFile: configFile(), secretsFile: secretsFile() });
    },

    /** Включить доступ по ключу (или сменить способ/модели/ключ). */
    async save(input: SaveInput): Promise<ClaudeApiAccessStatus & { keyCheck: KeyCheck | null; modelCheck: ModelCheck | null }> {
      if (!isClaudeApiProvider(input.provider)) {
        throw new ClaudeApiAccessError('Способ — openrouter или anthropic', 400, 'BAD_PROVIDER');
      }
      const provider = input.provider;
      const key = validateKey(input.key);
      const current = readClaudeApiAccessConfig(configFile());
      const models = validateModels(input.models, current.models);

      const savedKey = readClaudeApiKey(secretsFile());
      if (!key && !savedKey) {
        throw new ClaudeApiAccessError('Вставь ключ API', 400, 'KEY_REQUIRED');
      }
      if (!key && savedKey && provider !== current.provider) {
        // Ключ OpenRouter не подходит к Anthropic и наоборот.
        throw new ClaudeApiAccessError('Сменил способ — вставь ключ этого способа', 400, 'KEY_REQUIRED');
      }

      let keyCheck: KeyCheck | null = null;
      if (key) {
        keyCheck = await checkKeyWithProvider(provider, key, deps.fetchImpl ?? fetch);
        if (keyCheck === 'rejected') {
          throw new ClaudeApiAccessError(
            provider === 'openrouter' ? 'OpenRouter не принял ключ' : 'Anthropic не принял ключ',
            400,
            'KEY_REJECTED',
          );
        }
        try {
          await stashSecret({ name: CLAUDE_API_KEY_NAME, value: key }, { file: secretsFile(), onExisting: 'replace' });
        } catch {
          throw new ClaudeApiAccessError('Не удалось записать ключ в файл секретов', 500, 'SECRETS_WRITE');
        }
      }

      try {
        await writeConfigAtomically(configFile(), {
          enabled: true,
          provider,
          models,
          updatedAt: now().toISOString(),
        });
      } catch {
        throw new ClaudeApiAccessError('Не удалось сохранить настройку', 500, 'CONFIG_WRITE');
      }
      // Сохранено в любом случае: модель меняется тут же, без нового ключа.
      const modelCheck = provider === 'openrouter'
        ? await checkModelWithOpenRouter(key ?? savedKey ?? '', models.sonnet, deps.fetchImpl ?? fetch)
        : null;
      return { ...this.getStatus(), keyCheck, modelCheck };
    },

    /** Вернуться к подписке. Ключ остаётся в файле секретов — включить снова можно без него. */
    async disable(): Promise<ClaudeApiAccessStatus> {
      const current = readClaudeApiAccessConfig(configFile());
      try {
        await writeConfigAtomically(configFile(), { ...current, enabled: false, updatedAt: now().toISOString() });
      } catch {
        throw new ClaudeApiAccessError('Не удалось сохранить настройку', 500, 'CONFIG_WRITE');
      }
      return this.getStatus();
    },
  };
}

export type ClaudeApiAccessService = ReturnType<typeof createClaudeApiAccessService>;

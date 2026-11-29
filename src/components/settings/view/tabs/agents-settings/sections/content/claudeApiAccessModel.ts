/**
 * «Claude без подписки» — чистая логика блока в «Агенты → Claude → Аккаунт».
 * Сервер: `server/modules/claude-api-access/`, чтение — `server/shared/claude-api-access.ts`.
 */

export type ClaudeApiProvider = 'openrouter' | 'anthropic';
export type ClaudeApiFamily = 'opus' | 'sonnet' | 'haiku' | 'fable';
export type ClaudeApiModels = Record<ClaudeApiFamily, string>;

export type ClaudeApiAccessStatus = {
  enabled: boolean;
  provider: ClaudeApiProvider;
  models: ClaudeApiModels;
  defaults: ClaudeApiModels;
  keySaved: boolean;
  updatedAt: string | null;
};

export type ModelCheckState = 'ok' | 'refused' | 'not_found' | 'no_credits' | 'unverified';

export type SaveResult = ClaudeApiAccessStatus & {
  keyCheck: 'ok' | 'rejected' | 'unverified' | null;
  modelCheck: { state: ModelCheckState; model: string } | null;
};

export type ClaudeApiForm = {
  provider: ClaudeApiProvider;
  key: string;
  models: ClaudeApiModels;
};

/** Поля моделей в том порядке, в каком их видит человек. */
export const MODEL_FIELDS: Array<{ family: ClaudeApiFamily; label: string; hint: string }> = [
  { family: 'sonnet', label: 'Sonnet', hint: 'основная — её зовут почти все чаты' },
  { family: 'opus', label: 'Opus', hint: 'для чатов на Opus' },
  { family: 'fable', label: 'Fable', hint: 'для чатов на Fable' },
  { family: 'haiku', label: 'Haiku', hint: 'быстрая, для фоновых мелочей' },
];

export const OPENROUTER_MODEL_PATTERN = /^[~@]?[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function formFromStatus(status: ClaudeApiAccessStatus): ClaudeApiForm {
  return { provider: status.provider, key: '', models: { ...status.models } };
}

/** Ошибка формы до отправки, или null. */
export function validateForm(form: ClaudeApiForm, status: ClaudeApiAccessStatus): string | null {
  const key = form.key.trim();
  const switchedProvider = form.provider !== status.provider;
  if (!key && (!status.keySaved || switchedProvider)) {
    return form.provider === 'openrouter' ? 'Вставь ключ OpenRouter (sk-or-…)' : 'Вставь ключ Anthropic API (sk-ant-…)';
  }
  if (/\s/.test(key)) return 'В ключе не должно быть пробелов';
  if (form.provider === 'openrouter') {
    for (const field of MODEL_FIELDS) {
      const value = form.models[field.family].trim();
      if (value && !OPENROUTER_MODEL_PATTERN.test(value)) {
        return `${field.label}: нужен id OpenRouter вида anthropic/claude-sonnet-5.5`;
      }
    }
  }
  return null;
}

/** Тело PUT: пустой ключ не шлётся (остаётся сохранённый). */
export function buildSavePayload(form: ClaudeApiForm): Record<string, unknown> {
  const payload: Record<string, unknown> = { provider: form.provider };
  const key = form.key.trim();
  if (key) payload.key = key;
  if (form.provider === 'openrouter') {
    payload.models = Object.fromEntries(
      MODEL_FIELDS.map(({ family }) => [family, form.models[family].trim()]),
    );
  }
  return payload;
}

export function providerName(provider: ClaudeApiProvider): string {
  return provider === 'openrouter' ? 'OpenRouter' : 'Anthropic API';
}

/** Строка состояния над формой. */
export function describeStatus(status: ClaudeApiAccessStatus): string {
  if (!status.enabled) {
    return status.keySaved
      ? 'Выключено — чаты Claude идут по подписке. Ключ сохранён, включить можно без него.'
      : 'Выключено — чаты Claude идут по подписке (вход claude /login).';
  }
  return `Включено: чаты Claude идут через ${providerName(status.provider)} по ключу, подписка не нужна.`;
}

/** Что сказать после сохранения: тон и текст. */
export function describeSaveResult(result: SaveResult): { tone: 'ok' | 'warn'; text: string } {
  const base = `Сохранено. Новые сообщения Claude идут через ${providerName(result.provider)}.`;
  const check = result.modelCheck;
  if (check?.state === 'refused') {
    return {
      tone: 'warn',
      text: `${base} Но модель ${check.model} OpenRouter не пустил (403: провайдер модели отказал этому аккаунту). Впиши в «Sonnet» другую модель — например, deepseek/deepseek-v4-flash — и сохрани ещё раз.`,
    };
  }
  if (check?.state === 'not_found') {
    return { tone: 'warn', text: `${base} Но модели ${check.model} в OpenRouter нет — проверь id на openrouter.ai/models.` };
  }
  if (check?.state === 'no_credits') {
    return { tone: 'warn', text: `${base} Но на счёте OpenRouter нет денег — пополни баланс, иначе ответов не будет.` };
  }
  if (result.keyCheck === 'unverified' || check?.state === 'unverified') {
    return { tone: 'warn', text: `${base} Проверить ключ не удалось (нет связи) — если чат не ответит, проверь ключ.` };
  }
  return { tone: 'ok', text: base };
}

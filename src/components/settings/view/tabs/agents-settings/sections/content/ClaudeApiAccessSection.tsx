import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';

import { authenticatedFetch } from '../../../../../../../utils/api';
import { Button, Input } from '../../../../../../../shared/view/ui';

import {
  MODEL_FIELDS,
  buildSavePayload,
  describeSaveResult,
  describeStatus,
  formFromStatus,
  providerName,
  validateForm,
  type ClaudeApiAccessStatus,
  type ClaudeApiForm,
  type ClaudeApiProvider,
  type SaveResult,
} from './claudeApiAccessModel';

type Props = {
  /** Перечитать статус входа Claude после сохранения/выключения. */
  onChanged?: () => void;
};

type Notice = { tone: 'ok' | 'warn' | 'error'; text: string } | null;

const PROVIDERS: Array<{ id: ClaudeApiProvider; title: string; hint: string }> = [
  { id: 'openrouter', title: 'OpenRouter', hint: 'один ключ — модели Claude и любые другие (DeepSeek, GPT, Qwen…)' },
  { id: 'anthropic', title: 'Anthropic API', hint: 'ключ с console.anthropic.com, оплата по токенам' },
];

/**
 * «Claude без подписки»: Claude Code в Neo3 по ключу API вместо входа
 * подпиской. Только админ: GET отвечает 403 остальным — тогда блока нет.
 * Ключ уходит на сервер один раз и обратно не приходит никогда.
 */
export default function ClaudeApiAccessSection({ onChanged }: Props) {
  const [status, setStatus] = useState<ClaudeApiAccessStatus | null>(null);
  const [form, setForm] = useState<ClaudeApiForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const apply = useCallback((next: ClaudeApiAccessStatus) => {
    setStatus(next);
    setForm(formFromStatus(next));
  }, []);

  useEffect(() => {
    let alive = true;
    authenticatedFetch('/api/claude-api-access')
      .then(async (response) => {
        if (!alive || !response.ok) return;
        apply(await response.json() as ClaudeApiAccessStatus);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [apply]);

  if (!status || !form) return null;

  const save = async () => {
    const problem = validateForm(form, status);
    if (problem) {
      setNotice({ tone: 'error', text: problem });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const response = await authenticatedFetch('/api/claude-api-access', {
        method: 'PUT',
        body: JSON.stringify(buildSavePayload(form)),
      });
      const body = await response.json().catch(() => ({})) as SaveResult & { error?: string };
      if (!response.ok) {
        setNotice({ tone: 'error', text: body.error || 'Не удалось сохранить' });
        return;
      }
      apply(body);
      setNotice(describeSaveResult(body));
      onChanged?.();
    } catch {
      setNotice({ tone: 'error', text: 'Нет связи с сервером' });
    } finally {
      setBusy(false);
      // Значение ключа не держим в памяти страницы дольше нужного.
      setForm((current) => (current ? { ...current, key: '' } : current));
    }
  };

  const disable = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const response = await authenticatedFetch('/api/claude-api-access', { method: 'DELETE' });
      const body = await response.json().catch(() => ({})) as ClaudeApiAccessStatus & { error?: string };
      if (!response.ok) {
        setNotice({ tone: 'error', text: body.error || 'Не удалось выключить' });
        return;
      }
      apply(body);
      setNotice({ tone: 'ok', text: 'Выключено. Новые сообщения Claude идут по подписке.' });
      onChanged?.();
    } catch {
      setNotice({ tone: 'error', text: 'Нет связи с сервером' });
    } finally {
      setBusy(false);
    }
  };

  const keyPlaceholder = status.keySaved && form.provider === status.provider
    ? 'Ключ сохранён — оставь пустым, чтобы не менять'
    : form.provider === 'openrouter' ? 'sk-or-v1-…' : 'sk-ant-api03-…';

  const noticeClass = notice?.tone === 'ok'
    ? 'text-green-700 dark:text-green-400'
    : notice?.tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-red-600 dark:text-red-400';

  return (
    <div className="rounded-lg border border-border bg-card p-4" data-claude-api-access="">
      <div className="mb-3 flex items-start gap-3">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <div className="font-medium text-foreground">Без подписки — по ключу API</div>
          <div className="text-sm text-muted-foreground">{describeStatus(status)}</div>
        </div>
      </div>

      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Способ">
          {PROVIDERS.map((provider) => {
            const active = form.provider === provider.id;
            return (
              <button
                key={provider.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={busy}
                onClick={() => setForm({ ...form, provider: provider.id })}
                className={`rounded-md border p-3 text-left transition-colors ${active ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/50'}`}
              >
                <div className="text-sm font-medium text-foreground">{provider.title}</div>
                <div className="text-xs text-muted-foreground">{provider.hint}</div>
              </button>
            );
          })}
        </div>

        <label className="block space-y-1">
          <span className="text-sm font-medium text-foreground">Ключ {providerName(form.provider)}</span>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={form.key}
            placeholder={keyPlaceholder}
            disabled={busy}
            onChange={(event) => setForm({ ...form, key: event.target.value })}
          />
          <span className="block text-xs text-muted-foreground">
            Хранится в файле секретов сервера, сюда обратно не показывается.
          </span>
        </label>

        {form.provider === 'openrouter' && (
          <div className="space-y-2">
            <div className="text-sm font-medium text-foreground">Модели OpenRouter</div>
            <div className="text-xs text-muted-foreground">
              Какую модель брать вместо каждой модели Claude. Пустое поле — по умолчанию. Id — с openrouter.ai/models.
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {MODEL_FIELDS.map((field) => (
                <label key={field.family} className="block space-y-1">
                  <span className="text-xs text-muted-foreground">{field.label} — {field.hint}</span>
                  <Input
                    value={form.models[field.family]}
                    placeholder={status.defaults[field.family]}
                    spellCheck={false}
                    disabled={busy}
                    onChange={(event) => setForm({ ...form, models: { ...form.models, [field.family]: event.target.value } })}
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void save()} disabled={busy}>
            {busy ? 'Проверяю…' : status.enabled ? 'Сохранить' : 'Включить'}
          </Button>
          {status.enabled && (
            <Button size="sm" variant="outline" onClick={() => void disable()} disabled={busy}>
              Вернуться к подписке
            </Button>
          )}
        </div>

        {notice && <div className={`text-sm ${noticeClass}`} role="status">{notice.text}</div>}
      </div>
    </div>
  );
}

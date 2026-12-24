import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, WifiOff, X } from 'lucide-react';

import { useActionRecord } from '../../hooks/useActionQueue';
import { actionKeys } from '../../utils/reliableActionQueue';

export type RenameSessionModalProps = {
  sessionId: string | null;
  initialTitle: string;
  onClose: () => void;
  onSubmit: (sessionId: string, nextTitle: string) => Promise<void>;
};

export default function RenameSessionModal({
  sessionId,
  initialTitle,
  onClose,
  onSubmit,
}: RenameSessionModalProps) {
  const [value, setValue] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeSessionRef = useRef<string | null>(sessionId);
  activeSessionRef.current = sessionId;

  const actionRecord = useActionRecord(sessionId ? actionKeys.sessionRename(sessionId) : null);
  const isWaitingNetwork = actionRecord?.phase === 'waiting_network';
  const isBusy = saving || actionRecord?.phase === 'sending' || isWaitingNetwork;

  useEffect(() => {
    setValue(initialTitle);
    setError(null);
    setSaving(false);
    if (sessionId) {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 10);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [sessionId, initialTitle]);

  useEffect(() => {
    if (!sessionId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sessionId, onClose]);

  if (!sessionId || typeof document === 'undefined') return null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Название не может быть пустым');
      return;
    }
    const targetId = sessionId;
    setSaving(true);
    setError(null);
    try {
      await onSubmit(targetId, trimmed);
      if (activeSessionRef.current === targetId) {
        onClose();
      }
    } catch (err) {
      if (activeSessionRef.current === targetId) {
        setError(err instanceof Error ? err.message : 'Не удалось переименовать сессию');
        setSaving(false);
      }
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-background/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Переименовать сессию"
        onSubmit={handleSubmit}
        className="glass-surface glass-dense w-full max-w-md rounded-ui-lg border border-border p-4 shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-foreground">Переименовать сессию</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="inline-flex h-7 w-7 items-center justify-center rounded-ui text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={isBusy}
          placeholder="Новое название чата"
          maxLength={200}
          className="w-full rounded-ui border border-border bg-input/90 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40 disabled:opacity-60"
        />

        {isBusy && (
          <div
            role="status"
            aria-live="polite"
            className={
              isWaitingNetwork
                ? 'mt-2.5 flex items-start gap-2 rounded-ui border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-foreground'
                : 'mt-2.5 flex items-start gap-2 rounded-ui border border-primary/35 bg-primary/10 px-2.5 py-2 text-xs text-foreground'
            }
          >
            {isWaitingNetwork ? (
              <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
            ) : (
              <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-primary" aria-hidden />
            )}
            <span className="leading-snug">
              {isWaitingNetwork
                ? 'Нет сети — запрос в очереди. Как только интернет вернётся, сессия переименуется сама. Можно свернуть окно.'
                : 'Запрос отправлен, пожалуйста, ожидайте… Повторно нажимать не нужно.'}
            </span>
          </div>
        )}

        {error && <p className="mt-2 text-xs text-destructive">{error}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-ui border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {isBusy ? 'Ждать в фоне' : 'Отмена'}
          </button>
          <button
            type="submit"
            disabled={isBusy || !value.trim()}
            className="inline-flex items-center gap-1.5 rounded-ui border border-primary/45 bg-accent px-3.5 py-1.5 text-xs font-semibold text-primary hover:border-primary disabled:cursor-wait disabled:opacity-60"
          >
            {isBusy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
            <span>{isBusy ? 'Ожидайте…' : 'Сохранить'}</span>
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

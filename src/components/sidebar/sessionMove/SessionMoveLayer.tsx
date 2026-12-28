import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderPlus } from 'lucide-react';

import { cn } from '../../../lib/utils';

import { useSessionMoveControl } from './SessionMoveContext';
import { NEW_PROJECT_ZONE_ATTR, newProjectPath } from './sessionMoveModel';
import type { MoveToast, NewProjectPrompt } from './useSessionMoveController';

/**
 * Зона «＋ В новый проект» поверх шапки панели — только пока несут чат.
 * Отпустили над ней — открывается окно с названием.
 */
export function SessionMoveNewProjectZone() {
  const { enabled, dragging } = useSessionMoveControl();
  if (!enabled || !dragging) return null;
  return (
    <div
      {...{ [NEW_PROJECT_ZONE_ATTR]: '' }}
      className="session-move-new-zone absolute inset-x-2 top-[calc(env(safe-area-inset-top,0px)+0.5rem)] z-40 flex h-14 items-center justify-center gap-2 rounded-xl border-2 border-dashed border-primary/60 bg-background/95 text-sm font-medium text-primary shadow-lg"
    >
      <FolderPlus className="h-4 w-4" aria-hidden />
      Сюда — в новый проект
    </div>
  );
}

type LayerProps = {
  toast: MoveToast | null;
  onDismissToast: () => void;
  prompt: NewProjectPrompt | null;
  busy: boolean;
  onCancel: () => void;
  onCreate: (name: string) => void;
};

/** Окно «Новый проект» и сообщение об итоге — порталом в body (панель сдвигается transform'ом). */
export function SessionMoveLayer({ toast, onDismissToast, prompt, busy, onCancel, onCreate }: LayerProps) {
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!prompt) return;
    setName('');
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [prompt]);

  if (typeof document === 'undefined') return null;
  const fromPath = prompt ? prompt.fromProject.fullPath || prompt.fromProject.path || '' : '';
  const preview = prompt && name.trim() ? newProjectPath(fromPath, name) : null;

  return createPortal(
    <>
      {prompt && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
          <button type="button" aria-label="Отмена" className="glass-scrim absolute inset-0" onClick={onCancel} />
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="session-move-title"
            className="glass-sheet glass-dense relative w-full max-w-sm rounded-2xl p-5 shadow-2xl"
            onSubmit={(event) => {
              event.preventDefault();
              onCreate(name);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onCancel();
            }}
          >
            <h2 id="session-move-title" className="text-base font-semibold text-foreground">Новый проект</h2>
            <p className="mt-1 text-xs text-muted-foreground">Создам папку и сразу перенесу туда чат.</p>
            <input
              ref={inputRef}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Название, например «Личное»"
              maxLength={80}
              className="mt-4 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary"
            />
            <p className="mt-2 min-h-4 truncate text-[11px] text-muted-foreground" title={preview ?? undefined}>
              {preview ? `Папка: ${preview}` : ' '}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={onCancel} className="h-9 rounded-lg px-3 text-sm text-muted-foreground hover:bg-accent">
                Отмена
              </button>
              <button
                type="submit"
                disabled={busy || !name.trim()}
                className="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
              >
                {busy ? 'Переношу…' : 'Создать и перенести'}
              </button>
            </div>
          </form>
        </div>
      )}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] z-[95] flex justify-center px-4"
        >
          <button
            type="button"
            onClick={onDismissToast}
            className={cn(
              'toast-drop-in pointer-events-auto max-w-md rounded-xl px-4 py-2.5 text-sm shadow-xl',
              toast.tone === 'ok'
                ? 'bg-foreground text-background'
                : 'bg-destructive text-destructive-foreground',
            )}
          >
            {toast.text}
          </button>
        </div>
      )}
    </>,
    document.body,
  );
}

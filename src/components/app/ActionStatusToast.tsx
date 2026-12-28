import React from 'react';
import { AlertCircle, CheckCircle2, Loader2, WifiOff, X } from 'lucide-react';

import { useActionQueueNetworkWakeup, useActionQueueSnapshot } from '../../hooks/useActionQueue';
import { cn } from '../../lib/utils';
import {
  type ActionToastViewState,
  reliableActionQueue,
  selectActionToastView,
} from '../../utils/reliableActionQueue';

export type ActionStatusToastViewProps = {
  view: ActionToastViewState | null;
  onDismiss: (key: string) => void;
};

export function ActionStatusToastView({ view, onDismiss }: ActionStatusToastViewProps) {
  if (!view) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-action-status-toast={view.tone}
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] z-[96] flex justify-center px-3"
    >
      <div
        className={cn(
          'toast-drop-in glass-surface glass-dense pointer-events-auto flex max-w-md items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl transition-all duration-150',
          view.tone === 'sending' && 'border-primary/40 text-foreground',
          view.tone === 'waiting' && 'border-warning/50 text-foreground',
          view.tone === 'done' && 'border-success/45 text-foreground',
          view.tone === 'error' && 'border-destructive/50 text-foreground',
        )}
      >
        {view.tone === 'sending' && (
          <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-primary" />
        )}
        {view.tone === 'waiting' && (
          <WifiOff aria-hidden="true" className="h-4 w-4 shrink-0 text-warning" />
        )}
        {view.tone === 'done' && (
          <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-success" />
        )}
        {view.tone === 'error' && (
          <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-destructive" />
        )}

        <div className="min-w-0 flex-1">
          <div className="font-medium leading-snug">{view.title}</div>
          {'detail' in view && view.detail && (
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{view.detail}</div>
          )}
        </div>

        {'dismissKey' in view && (
          <button
            type="button"
            onClick={() => onDismiss(view.dismissKey)}
            aria-label="Скрыть уведомление"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Floating status pill for queued UI actions (pin/unpin, rename, star).
 * Mounted once in AppContent; wakes queued retries on online/WS reconnect.
 */
export function ActionStatusToast() {
  useActionQueueNetworkWakeup();
  const snapshot = useActionQueueSnapshot();
  const view = selectActionToastView(snapshot.records);

  return (
    <ActionStatusToastView
      view={view}
      onDismiss={(key) => reliableActionQueue.dismiss(key)}
    />
  );
}

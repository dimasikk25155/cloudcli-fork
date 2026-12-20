import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom';
import { ArrowUpRight, EyeOff, Lightbulb, X } from 'lucide-react';

import { isIdeaReady, type ImprovementIdea } from '../../../shared/improvement-ideas';
import { useAuth } from '../../contexts/AuthContext';
import { useModEnabled } from '../../hooks/useModEnabled';
import { Button } from '../../shared/view/ui';
import { useAttentionItem } from '../attention/useAttention';

import { IdeaTriageList, type IdeaCardAction } from './IdeaTriageList';
import {
  decideIdea,
  fetchSessionIdeas,
  implementIdeasBatch,
  notifyIdeasChanged,
  skipIdeasBatch,
} from './ideasApi';
import { sessionIdeasGate, type SessionIdeasReviewState } from './sessionIdeasGate';

const OVERLAY_CLASS = 'glass-scrim fixed inset-0 z-[75] flex items-center justify-center p-4';

function useIdeasTriageState(
  sessionId: string,
  initialIdeas: ImprovementIdea[],
  onImplemented: (sessionId: string) => void,
) {
  const [ideas, setIdeas] = useState<ImprovementIdea[]>(initialIdeas);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setIdeas(initialIdeas);
    setSelectedIds(new Set());
    setPending(null);
    setError('');
  }, [sessionId, initialIdeas]);

  const toggleSelect = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleAction = useCallback(async (id: number, action: IdeaCardAction) => {
    setPending(id);
    setError('');
    try {
      const updated = await decideIdea(id, action);
      setIdeas((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      if (action === 'skip' || action === 'implement') {
        setSelectedIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
      notifyIdeasChanged(sessionId);
      if (action === 'implement') {
        onImplemented(sessionId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Действие не выполнено');
    } finally {
      setPending(null);
    }
  }, [onImplemented, sessionId]);

  const handleBatch = useCallback(async (ids: number[], kind: 'implement' | 'skip') => {
    if (!ids.length) return;
    setPending(kind === 'implement' ? -1 : -2);
    setError('');
    try {
      const updated = kind === 'implement'
        ? await implementIdeasBatch(sessionId, ids)
        : await skipIdeasBatch(sessionId, ids);
      setIdeas((prev) => prev.map((item) => updated.find((row) => row.id === item.id) ?? item));
      setSelectedIds(new Set());
      notifyIdeasChanged(sessionId);
      if (kind === 'implement') {
        onImplemented(sessionId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Действие не выполнено');
    } finally {
      setPending(null);
    }
  }, [onImplemented, sessionId]);

  return {
    ideas,
    selectedIds,
    pending,
    error,
    toggleSelect,
    clearSelection,
    handleAction,
    handleBatch,
  };
}

type SessionIdeasReviewDialogProps = {
  review: SessionIdeasReviewState;
  onClose: () => void;
  onProceed: () => void;
  onOpenSession: (sessionId: string) => void;
};

function SessionIdeasReviewDialog({
  review,
  onClose,
  onProceed,
  onOpenSession,
}: SessionIdeasReviewDialogProps) {
  const attention = useAttentionItem(review.sessionId);
  const isProcessing = attention?.state === 'working';

  const handleImplemented = useCallback((sessionId: string) => {
    onClose();
    onOpenSession(sessionId);
  }, [onClose, onOpenSession]);

  const {
    ideas,
    selectedIds,
    pending,
    error,
    toggleSelect,
    clearSelection,
    handleAction,
    handleBatch,
  } = useIdeasTriageState(review.sessionId, review.ideas, handleImplemented);

  const readyCount = ideas.filter(isIdeaReady).length;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pending === null) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, pending]);

  const proceedLabel = review.actionKind === 'archive'
    ? (readyCount > 0 ? 'Пропустить и архивировать' : 'Архивировать чат')
    : (readyCount > 0 ? 'Пропустить и скрыть' : 'Скрыть с доски');

  const subtitle = review.actionKind === 'archive'
    ? 'Перед архивацией проверь идеи этого чата — лишнее можно скипнуть, полезное запустить прямо сейчас.'
    : 'Перед скрытием проверь идеи этого чата — лишнее можно скипнуть, полезное доделать в этой сессии.';

  return ReactDOM.createPortal(
    <div
      className={OVERLAY_CLASS}
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-ideas-review-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && pending === null) onClose();
      }}
    >
      <div className="flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <Lightbulb className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 id="session-ideas-review-title" className="flex items-center gap-2 text-base font-semibold text-foreground">
              <span>Идеи этого чата</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                {readyCount}
              </span>
            </h3>
            <p className="mt-0.5 truncate text-xs font-medium text-foreground/80">
              {review.sessionTitle || 'Чат'}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{subtitle}</p>
          </div>
          <button
            type="button"
            disabled={pending !== null}
            onClick={onClose}
            aria-label="Закрыть"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-3 text-sm">
          <IdeaTriageList
            ideas={ideas}
            isProcessing={isProcessing}
            pending={pending}
            error={error}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onClearSelection={clearSelection}
            onImplementBatch={(ids) => { void handleBatch(ids, 'implement'); }}
            onSkipBatch={(ids) => { void handleBatch(ids, 'skip'); }}
            onAction={(id, action) => { void handleAction(id, action); }}
            showStarted={false}
            emptyReadyText="Все идеи разобраны — можно спокойно закрыть чат."
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-5 py-3">
          <Button
            variant="ghost"
            size="sm"
            disabled={pending !== null}
            onClick={() => {
              onClose();
              onOpenSession(review.sessionId);
            }}
          >
            <ArrowUpRight className="mr-1.5 h-4 w-4" />
            Открыть чат
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" disabled={pending !== null} onClick={onClose}>
              Отмена
            </Button>
            <Button variant="outline" size="sm" disabled={pending !== null} onClick={onProceed}>
              <EyeOff className="mr-1.5 h-4 w-4" />
              {proceedLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const subscribeGate = (listener: () => void) => sessionIdeasGate.subscribe(listener);
const getGateSnapshot = () => sessionIdeasGate.getSnapshot();

/**
 * Mounted once in AppContent. Keeps the gate synced with user role + mod toggle
 * and opens the review dialog whenever a session close/archive has pending ideas.
 */
export function SessionIdeasReviewHost({ onOpenSession }: { onOpenSession: (sessionId: string) => void }) {
  const { user } = useAuth();
  const on = useModEnabled('modImprovementIdeas');
  const enabled = user?.role === 'admin' && on;

  useEffect(() => {
    sessionIdeasGate.setEnabled(enabled);
    return () => { sessionIdeasGate.setEnabled(false); };
  }, [enabled]);

  const review = useSyncExternalStore(subscribeGate, getGateSnapshot, getGateSnapshot);
  const close = useCallback(() => sessionIdeasGate.close(), []);
  const proceed = useCallback(() => sessionIdeasGate.proceedAndClose(), []);

  if (!enabled || !review) return null;

  return (
    <SessionIdeasReviewDialog
      key={review.sessionId}
      review={review}
      onClose={close}
      onProceed={proceed}
      onOpenSession={onOpenSession}
    />
  );
}

export type SessionDeleteIdeasSectionProps = {
  sessionId: string;
  disabled?: boolean;
  onHasIdeasChange?: (hasIdeas: boolean) => void;
  onImplemented: (sessionId: string) => void;
};

/**
 * Embedded inside the Sidebar «Убрать чат» (Archive / Delete) confirmation modal.
 * Loads unreviewed ideas for the target session and lets Dima triage or launch
 * them right before archiving/deleting.
 */
export function SessionDeleteIdeasSection({
  sessionId,
  disabled = false,
  onHasIdeasChange,
  onImplemented,
}: SessionDeleteIdeasSectionProps) {
  const { user } = useAuth();
  const on = useModEnabled('modImprovementIdeas');
  const active = !disabled && user?.role === 'admin' && on && Boolean(sessionId);
  const [loadedIdeas, setLoadedIdeas] = useState<ImprovementIdea[] | null>(null);
  const attention = useAttentionItem(sessionId);
  const isProcessing = attention?.state === 'working';

  useEffect(() => {
    if (!active) {
      setLoadedIdeas(null);
      onHasIdeasChange?.(false);
      return;
    }
    let alive = true;
    setLoadedIdeas(null);
    onHasIdeasChange?.(false);
    void fetchSessionIdeas(sessionId)
      .then((fetched) => {
        if (!alive) return;
        const hasReady = fetched.some(isIdeaReady);
        if (hasReady) {
          setLoadedIdeas(fetched);
          onHasIdeasChange?.(true);
        } else {
          setLoadedIdeas(null);
          onHasIdeasChange?.(false);
        }
      })
      .catch(() => {
        if (!alive) return;
        setLoadedIdeas(null);
        onHasIdeasChange?.(false);
      });
    return () => { alive = false; };
  }, [active, onHasIdeasChange, sessionId]);

  if (!loadedIdeas) return null;

  return (
    <SessionDeleteIdeasLoaded
      sessionId={sessionId}
      initialIdeas={loadedIdeas}
      isProcessing={isProcessing}
      onImplemented={onImplemented}
    />
  );
}

function SessionDeleteIdeasLoaded({
  sessionId,
  initialIdeas,
  isProcessing,
  onImplemented,
}: {
  sessionId: string;
  initialIdeas: ImprovementIdea[];
  isProcessing: boolean;
  onImplemented: (sessionId: string) => void;
}) {
  const {
    ideas,
    selectedIds,
    pending,
    error,
    toggleSelect,
    clearSelection,
    handleAction,
    handleBatch,
  } = useIdeasTriageState(sessionId, initialIdeas, onImplemented);

  const readyCount = ideas.filter(isIdeaReady).length;

  return (
    <div className="border-t border-border bg-muted/15 px-5 py-3 text-sm">
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        <Lightbulb aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
        <span>Неразобранные идеи этого чата</span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
          {readyCount}
        </span>
      </div>
      <div className="mt-1 max-h-[38dvh] overflow-y-auto overscroll-contain pr-1">
        <IdeaTriageList
          ideas={ideas}
          isProcessing={isProcessing}
          pending={pending}
          error={error}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onClearSelection={clearSelection}
          onImplementBatch={(ids) => { void handleBatch(ids, 'implement'); }}
          onSkipBatch={(ids) => { void handleBatch(ids, 'skip'); }}
          onAction={(id, action) => { void handleAction(id, action); }}
          showStarted={false}
          emptyReadyText="Все идеи разобраны — можно архивировать или удалить чат."
        />
      </div>
    </div>
  );
}

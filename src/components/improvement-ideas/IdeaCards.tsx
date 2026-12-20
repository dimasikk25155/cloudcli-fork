import React, { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { ChevronDown, Lightbulb } from 'lucide-react';

import { isIdeaReady, type ImprovementIdea } from '../../../shared/improvement-ideas';
import { useAuth } from '../../contexts/AuthContext';
import { useModEnabled } from '../../hooks/useModEnabled';
import { useWebSocket } from '../../contexts/WebSocketContext';

import { IdeaTriageList, type IdeaCardAction } from './IdeaTriageList';
import {
  decideIdea,
  fetchSessionIdeas,
  implementIdeasBatch,
  notifyIdeasChanged,
  skipIdeasBatch,
  subscribeIdeasChanged,
} from './ideasApi';

export type IdeaCardsViewProps = {
  ideas: ImprovementIdea[];
  sessionId: string;
  storageKey?: string;
  isProcessing: boolean;
  pending: number | null;
  error: string;
  selectedIds?: ReadonlySet<number>;
  onToggleSelect?: (id: number) => void;
  onClearSelection?: () => void;
  onImplementAll: (ids: number[]) => void;
  onSkipAll?: (ids: number[]) => void;
  onAction: (id: number, action: IdeaCardAction) => void;
};

export function IdeaCardsView({
  ideas,
  sessionId,
  storageKey,
  isProcessing,
  pending,
  error,
  selectedIds: externalSelectedIds,
  onToggleSelect: externalToggleSelect,
  onClearSelection: externalClearSelection,
  onAction,
  onImplementAll,
  onSkipAll,
}: IdeaCardsViewProps) {
  const [expanded, setExpanded] = useState(() => {
    try { return Boolean(storageKey && window.localStorage.getItem(storageKey) === 'open'); }
    catch { return false; }
  });
  const [localSelectedIds, setLocalSelectedIds] = useState<Set<number>>(() => new Set());
  const selectedIds = externalSelectedIds ?? localSelectedIds;

  const handleToggleSelect = useCallback((id: number) => {
    if (externalToggleSelect) { externalToggleSelect(id); return; }
    setLocalSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [externalToggleSelect]);

  const handleClearSelection = useCallback(() => {
    if (externalClearSelection) { externalClearSelection(); return; }
    setLocalSelectedIds(new Set());
  }, [externalClearSelection]);

  // The API also supplies project ideas; this tray belongs strictly to the current chat.
  const currentIdeas = ideas.filter((idea) => idea.sessionId === sessionId);
  const ready = currentIdeas.filter(isIdeaReady);
  if (!currentIdeas.length && !error) return null;

  return (
    <div className="mx-auto mb-2 w-full max-w-[54.25rem] text-sm">
      <details className="glass-surface group rounded-2xl" open={expanded} onToggle={(event) => {
          const open = event.currentTarget.open;
          setExpanded(open);
          try { if (storageKey) window.localStorage.setItem(storageKey, open ? 'open' : 'closed'); }
          catch { /* Disclosure still works when browser storage is unavailable. */ }
        }}
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-2xl px-3 py-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <Lightbulb aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span className="font-medium text-foreground">Идеи этого чата</span>
          <span className="tabular-nums">{ready.length}</span>
          {ready.length === 0 && currentIdeas.length > 0 && (
            <span className="text-xs text-muted-foreground">· разобраны</span>
          )}
          {error && <span className="ml-auto text-xs text-destructive">Ошибка</span>}
          <ChevronDown aria-hidden="true" className="ml-auto h-4 w-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="max-h-[34dvh] overflow-y-auto overscroll-contain border-t border-border px-3 pb-2">
          <p className="pt-2 text-xs leading-relaxed text-muted-foreground">
            Скипай лишнее крестиком или отметь нужные галочкой — оставшиеся запустятся одной задачей.
          </p>
          <IdeaTriageList
            ideas={currentIdeas}
            isProcessing={isProcessing}
            pending={pending}
            error={error}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onClearSelection={handleClearSelection}
            onImplementBatch={onImplementAll}
            onSkipBatch={(ids) => {
              if (onSkipAll) onSkipAll(ids);
              else if (ids.length > 0) ids.forEach((id) => onAction(id, 'skip'));
            }}
            onAction={onAction}
          />
        </div>
      </details>
    </div>
  );
}

type RequestScope = object;
type IdeaRequestState = {
  scope: RequestScope; ideas: ImprovementIdea[]; loadError: string; actionError: string;
  pending: number | null; revision: number;
};
type IdeaRequestEvent = { scope: RequestScope } & (
  | { type: 'reset' }
  | { type: 'loaded'; ideas: ImprovementIdea[] }
  | { type: 'loadFailed' | 'actionFailed'; error: string }
  | { type: 'actionStarted'; id: number }
  | { type: 'batchSucceeded'; ideas: ImprovementIdea[] }
  | { type: 'actionSucceeded'; idea: ImprovementIdea }
  | { type: 'actionFinished' }
);
// Pure request-state seam is kept next to its sole consumer.
// eslint-disable-next-line react-refresh/only-export-components
export function ideaRequestReducer(state: IdeaRequestState, event: IdeaRequestEvent): IdeaRequestState {
  if (event.type === 'reset') return { scope: event.scope, ideas: [], loadError: '', actionError: '', pending: null, revision: 0 };
  if (event.scope !== state.scope) return state;
  switch (event.type) {
    case 'loaded': return { ...state, ideas: event.ideas, loadError: '' };
    case 'loadFailed': return { ...state, loadError: event.error };
    case 'actionStarted': return { ...state, pending: event.id, actionError: '' };
    case 'actionSucceeded': return { ...state, ideas: state.ideas.map((idea) => idea.id === event.idea.id ? event.idea : idea), revision: state.revision + 1 };
    case 'batchSucceeded': return { ...state, ideas: state.ideas.map((idea) => event.ideas.find((updated) => updated.id === idea.id) ?? idea), revision: state.revision + 1 };
    case 'actionFailed': return { ...state, actionError: event.error };
    case 'actionFinished': return { ...state, pending: null };
  }
}

export function IdeaCards({ sessionId, isProcessing }: { sessionId: string | null | undefined; isProcessing: boolean }) {
  const { user } = useAuth();
  const on = useModEnabled('modImprovementIdeas');
  const { subscribe } = useWebSocket();
  const active = user?.role === 'admin' && on && Boolean(sessionId);
  const scope = useMemo(() => ({ active, sessionId }), [active, sessionId]);
  const [state, dispatch] = useReducer(ideaRequestReducer, { scope, ideas: [], loadError: '', actionError: '', pending: null, revision: 0 });
  // Reset during render so an old request cannot affect even the first render of a new chat.
  if (state.scope !== scope) dispatch({ type: 'reset', scope });
  const { ideas, pending, revision, loadError, actionError } = state;

  useEffect(() => {
    if (!active || !sessionId) return;
    let alive = true;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const fetched = await fetchSessionIdeas(sessionId);
        if (alive) dispatch({ type: 'loaded', scope, ideas: fetched });
      } catch (cause) {
        if (alive) dispatch({ type: 'loadFailed', scope, error: cause instanceof Error ? cause.message : 'Не удалось загрузить идеи' });
      } finally {
        loading = false;
      }
    };
    void refresh();
    const unsubscribe = subscribe((event) => {
      if (event.kind === 'complete' || event.kind === 'websocket_reconnected') void refresh();
    });
    const unsubscribeLocal = subscribeIdeasChanged((changedSessionId) => {
      if (changedSessionId === sessionId) void refresh();
    });
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => { alive = false; unsubscribe(); unsubscribeLocal(); window.clearInterval(timer); };
  }, [active, sessionId, subscribe, revision, scope]);

  const actSingle = useCallback(async (id: number, action: IdeaCardAction) => {
    if (!sessionId) return;
    dispatch({ type: 'actionStarted', scope, id });
    try {
      const idea = await decideIdea(id, action);
      dispatch({ type: 'actionSucceeded', scope, idea });
      notifyIdeasChanged(sessionId);
    } catch (cause) {
      dispatch({ type: 'actionFailed', scope, error: cause instanceof Error ? cause.message : 'Действие не выполнено' });
    } finally {
      dispatch({ type: 'actionFinished', scope });
    }
  }, [scope, sessionId]);

  const actBatch = useCallback(async (ids: number[], kind: 'implement' | 'skip') => {
    if (!sessionId || !ids.length) return;
    dispatch({ type: 'actionStarted', scope, id: kind === 'implement' ? -1 : -2 });
    try {
      const updated = kind === 'implement'
        ? await implementIdeasBatch(sessionId, ids)
        : await skipIdeasBatch(sessionId, ids);
      dispatch({ type: 'batchSucceeded', scope, ideas: updated });
      notifyIdeasChanged(sessionId);
    } catch (cause) {
      dispatch({ type: 'actionFailed', scope, error: cause instanceof Error ? cause.message : 'Действие не выполнено' });
    } finally {
      dispatch({ type: 'actionFinished', scope });
    }
  }, [scope, sessionId]);

  return active && sessionId ? (
    <IdeaCardsView
      key={`${user?.id}:${sessionId}`}
      sessionId={sessionId}
      storageKey={`neo3:chat-ideas:${user?.id}:${sessionId}`}
      ideas={ideas}
      isProcessing={isProcessing}
      pending={pending}
      error={[loadError, actionError].filter(Boolean).join(' · ')}
      onImplementAll={(ids) => { void actBatch(ids, 'implement'); }}
      onSkipAll={(ids) => { void actBatch(ids, 'skip'); }}
      onAction={(id, action) => { void actSingle(id, action); }}
    />
  ) : null;
}

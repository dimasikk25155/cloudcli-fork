import React, { useEffect, useMemo, useState } from 'react';
import { Activity, Bell, ChevronsDownUp, ChevronsUpDown, Loader2, Pin, X } from 'lucide-react';

import { useActionPending } from '../../hooks/useActionQueue';
import { cn } from '../../lib/utils';
import { actionKeys, reliableActionQueue } from '../../utils/reliableActionQueue';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

import {
  PulseBillingSection,
  PulseBotsSection,
  PulseDeadlinesSection,
  PulseGoalsSection,
  PulseSpoilerSection,
} from './PulseWidgets';
import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  type BoardStatusFilter,
} from './homeBoardModel';
import { usePulseSpoilers } from './pulseSpoilers';

const PINNED_PREVIEW_LIMIT = 8;

function MobilePulseUnpinButton({
  sessionId,
  onTogglePin,
}: {
  sessionId: string;
  onTogglePin: (sessionId: string) => void;
}) {
  const sidebarKey = actionKeys.sidebarPin(sessionId);
  const boardKey = actionKeys.boardPinSession(sessionId);
  const sidebarPending = useActionPending(sidebarKey);
  const boardPending = useActionPending(boardKey);
  const pending = sidebarPending || boardPending;
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        if (pending) {
          if (sidebarPending) reliableActionQueue.nudge(sidebarKey);
          if (boardPending) reliableActionQueue.nudge(boardKey);
          return;
        }
        onTogglePin(sessionId);
      }}
      aria-label={pending ? 'Запрос отправлен, пожалуйста, ожидайте' : 'Открепить сессию'}
      title={pending ? 'Запрос отправлен, пожалуйста, ожидайте…' : 'Открепить'}
      className={cn(
        'inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui text-muted-foreground hover:bg-muted hover:text-foreground',
        pending && 'cursor-wait text-primary',
      )}
    >
      {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
    </button>
  );
}

export type MobilePulseSheetProps = {
  open: boolean;
  rows: RecentChatRow[];
  pinnedSessionIds: string[];
  pinnedRows?: RecentChatRow[];
  activeFilter: BoardStatusFilter;
  onClose: () => void;
  onFilterClick: (filter: BoardStatusFilter) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onOpenSessionId?: (sessionId: string) => void;
  onTogglePinSession: (sessionId: string) => void;
};

export default function MobilePulseSheet({
  open,
  rows,
  pinnedSessionIds,
  pinnedRows: pinnedRowsProp,
  activeFilter,
  onClose,
  onFilterClick,
  onOpenSession,
  onOpenSessionId,
  onTogglePinSession,
}: MobilePulseSheetProps) {
  const [showAllPinned, setShowAllPinned] = useState(false);
  const spoilers = usePulseSpoilers();
  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const waitingRows = useMemo(() => rows.filter((r) => r.state === 'waiting'), [rows]);
  const resolvedPinnedRows = useMemo(() => {
    if (pinnedRowsProp) return pinnedRowsProp;
    if (pinnedSessionIds.length === 0) return [];
    const byId = new Map(rows.map((r) => [r.sessionId, r]));
    return pinnedSessionIds
      .map((id) => byId.get(id))
      .filter((r): r is RecentChatRow => Boolean(r));
  }, [pinnedRowsProp, pinnedSessionIds, rows]);
  const visiblePinnedRows = showAllPinned
    ? resolvedPinnedRows
    : resolvedPinnedRows.slice(0, PINNED_PREVIEW_LIMIT);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const applyFilter = (next: BoardStatusFilter) => {
    onFilterClick(next);
    onClose();
  };

  return (
    <div
      data-mobile-pulse-sheet
      role="dialog"
      aria-modal="true"
      aria-label="Пульс"
      className="fixed inset-0 z-[70] flex flex-col justify-end"
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className="glass-scrim absolute inset-0 bg-background/60 backdrop-blur-[2px]"
      />
      <div className="glass-surface glass-dense relative flex max-h-[82vh] w-full flex-col overflow-hidden rounded-t-2xl border border-b-0 border-border shadow-2xl">
        <div className="mx-auto mb-1 mt-2 h-1 w-10 flex-shrink-0 rounded-full bg-border" />

        {/* Header */}
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-border px-4 pb-2.5 pt-1">
          <Activity className="h-4 w-4 text-primary" />
          <span className="text-sm font-bold text-foreground">Пульс</span>
          <span className="rounded border border-primary/25 bg-primary/15 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-primary">
            LIVE
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => spoilers.setAll(spoilers.allCollapsed)}
              aria-label={spoilers.allCollapsed ? 'Развернуть все блоки' : 'Свернуть все блоки'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-ui border border-border bg-background/60 text-muted-foreground hover:text-foreground"
            >
              {spoilers.allCollapsed ? (
                <ChevronsUpDown className="h-4 w-4" />
              ) : (
                <ChevronsDownUp className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть Пульс"
              className="inline-flex h-8 w-8 items-center justify-center rounded-ui border border-border bg-background/60 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] pt-3">
          {/* Status filter counters */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => applyFilter(activeFilter === 'working' ? 'all' : 'working')}
              className={cn(
                'rounded-ui border px-3 py-2 text-left transition-colors',
                activeFilter === 'working'
                  ? 'border-primary/45 bg-accent'
                  : 'border-border bg-background/50',
              )}
            >
              <div className="font-mono text-base font-bold leading-none text-primary">{counts.working}</div>
              <div className="mt-1 text-[11px] text-muted-foreground">работают</div>
            </button>
            <button
              type="button"
              onClick={() => applyFilter(activeFilter === 'waiting' ? 'all' : 'waiting')}
              className={cn(
                'rounded-ui border px-3 py-2 text-left transition-colors',
                activeFilter === 'waiting'
                  ? 'border-warning/50 bg-warning/15'
                  : 'border-border bg-background/50',
              )}
            >
              <div className="font-mono text-base font-bold leading-none text-warning">{counts.waiting}</div>
              <div className="mt-1 text-[11px] text-muted-foreground">ждут</div>
            </button>
            <button
              type="button"
              onClick={() => applyFilter(activeFilter === 'done' ? 'all' : 'done')}
              className={cn(
                'rounded-ui border px-3 py-2 text-left transition-colors',
                activeFilter === 'done'
                  ? 'border-primary/40 bg-accent'
                  : 'border-border bg-background/50',
              )}
            >
              <div className="font-mono text-base font-bold leading-none text-success">
                {counts.done + counts.failed}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">готово</div>
            </button>
          </div>

          {/* 1. Pinned sessions */}
          <PulseSpoilerSection
            id="pinned"
            title="Закреплённые сессии"
            icon={<Pin className={cn('h-3.5 w-3.5', resolvedPinnedRows.length > 0 ? 'text-primary' : 'text-muted-foreground')} />}
            open={spoilers.open.pinned}
            onToggle={() => spoilers.toggle('pinned')}
            tone={resolvedPinnedRows.length > 0 ? 'accent' : 'default'}
            badge={(
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none',
                  resolvedPinnedRows.length > 0 ? 'bg-primary/15 text-primary' : 'text-muted-foreground',
                )}
              >
                {resolvedPinnedRows.length}
              </span>
            )}
          >
            {resolvedPinnedRows.length === 0 ? (
              <div className="px-3 py-2 text-xs leading-snug text-muted-foreground">
                Нажми булавку в списке чатов или удерживай сессию на рабочем столе → «Закрепить сессию».
              </div>
            ) : (
              <div>
                <div className="divide-y divide-border/50">
                  {visiblePinnedRows.map((row) => (
                    <div
                      key={row.sessionId}
                      className="flex items-center gap-2 px-2.5 py-2"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onOpenSession(row);
                          onClose();
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <AttentionStatusDot item={row.item} />
                        <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
                          {row.title || 'Новая сессия'}
                        </span>
                        <span className="flex-shrink-0 text-[10.5px] text-muted-foreground">{row.projectName}</span>
                      </button>
                      <MobilePulseUnpinButton sessionId={row.sessionId} onTogglePin={onTogglePinSession} />
                    </div>
                  ))}
                </div>
                {resolvedPinnedRows.length > PINNED_PREVIEW_LIMIT && (
                  <button
                    type="button"
                    onClick={() => setShowAllPinned((prev) => !prev)}
                    className="flex w-full items-center justify-between border-t border-border/60 bg-background/40 px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                  >
                    <span>{showAllPinned ? 'Свернуть' : 'Показать все закреплённые'}</span>
                    <span className="font-mono">{resolvedPinnedRows.length}</span>
                  </button>
                )}
              </div>
            )}
          </PulseSpoilerSection>

          {/* 2. Goals */}
          <PulseGoalsSection
            open={spoilers.open.goals}
            onToggle={() => spoilers.toggle('goals')}
            onOpenChat={(sessionId) => {
              onClose();
              onOpenSessionId?.(sessionId);
            }}
          />

          {/* 2. Waiting sessions */}
          <PulseSpoilerSection
            id="waiting"
            title="Ждут ответа"
            icon={<Bell className={cn('h-3.5 w-3.5', waitingRows.length > 0 ? 'text-warning' : 'text-muted-foreground')} />}
            open={spoilers.open.waiting}
            onToggle={() => spoilers.toggle('waiting')}
            tone={waitingRows.length > 0 ? 'warning' : 'default'}
            badge={(
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none',
                  waitingRows.length > 0 ? 'bg-warning/15 text-warning' : 'text-muted-foreground',
                )}
              >
                {waitingRows.length}
              </span>
            )}
          >
            {waitingRows.length === 0 ? (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                Никто не ждёт — всё ровно.
              </div>
            ) : (
              <div className="divide-y divide-border/50">
                {waitingRows.map((row) => {
                  const preview = extractSessionPreview(row.item);
                  return (
                    <button
                      key={row.sessionId}
                      type="button"
                      onClick={() => {
                        onOpenSession(row);
                        onClose();
                      }}
                      className="block w-full bg-warning/[0.04] px-3 py-2.5 text-left transition-colors active:bg-warning/15"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-warning">
                        <span className="truncate">{row.projectName}</span>
                        <span className="flex-shrink-0 font-mono">{formatCompactAge(row.activityAt)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-[13px] font-semibold text-foreground">
                        {row.title || 'Новая сессия'}
                      </div>
                      {preview && (
                        <div className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                          {preview.text}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </PulseSpoilerSection>

          {/* 2.5. Billing & invoices */}
          <PulseBillingSection
            enabled={open}
            open={spoilers.open.billing}
            onToggle={() => spoilers.toggle('billing')}
          />

          {/* 3. Deadlines */}
          <PulseDeadlinesSection
            enabled={open}
            open={spoilers.open.deadlines}
            onToggle={() => spoilers.toggle('deadlines')}
            onNavigate={onClose}
          />

          {/* 6. Bots */}
          <PulseBotsSection
            enabled={open}
            open={spoilers.open.bots}
            onToggle={() => spoilers.toggle('bots')}
            onNavigate={onClose}
          />
        </div>
      </div>
    </div>
  );
}

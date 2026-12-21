import React, { useEffect, useMemo } from 'react';
import { Activity, X } from 'lucide-react';

import { cn } from '../../lib/utils';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

import { PulseBotsSection, PulseDeadlinesSection } from './PulseWidgets';
import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  type BoardStatusFilter,
} from './homeBoardModel';

export type MobilePulseSheetProps = {
  open: boolean;
  rows: RecentChatRow[];
  pinnedSessionIds: string[];
  activeFilter: BoardStatusFilter;
  onClose: () => void;
  onFilterClick: (filter: BoardStatusFilter) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onTogglePinSession: (sessionId: string) => void;
};

export default function MobilePulseSheet({
  open,
  rows,
  pinnedSessionIds,
  activeFilter,
  onClose,
  onFilterClick,
  onOpenSession,
  onTogglePinSession,
}: MobilePulseSheetProps) {
  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const waitingRows = useMemo(() => rows.filter((r) => r.state === 'waiting'), [rows]);
  const pinnedRows = useMemo(() => {
    const pinnedSet = new Set(pinnedSessionIds);
    return rows.filter((r) => pinnedSet.has(r.sessionId));
  }, [rows, pinnedSessionIds]);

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
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть Пульс"
            className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-ui border border-border bg-background/60 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] pt-3">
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

          {/* Waiting sessions */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              <span>Ждут ответа</span>
              <span className="font-mono text-warning">{waitingRows.length}</span>
            </div>
            {waitingRows.length === 0 ? (
              <div className="rounded-ui border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                Никто не ждёт — всё ровно.
              </div>
            ) : (
              <div className="space-y-1.5">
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
                      className="block w-full rounded-ui border border-warning/30 bg-warning/[0.06] px-3 py-2.5 text-left transition-colors active:bg-warning/15"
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
          </div>

          {/* Pinned sessions */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              <span>Закреплённые сессии</span>
              <span className="font-mono">{pinnedRows.length}</span>
            </div>
            {pinnedRows.length === 0 ? (
              <div className="rounded-ui border border-dashed border-border px-3 py-2 text-xs leading-snug text-muted-foreground">
                Удерживай сессию на рабочем столе или нажми «⋯» → «Закрепить сессию».
              </div>
            ) : (
              <div className="space-y-1.5">
                {pinnedRows.map((row) => (
                  <div
                    key={row.sessionId}
                    className="flex items-center gap-2 rounded-ui border border-border bg-background/50 px-2.5 py-2"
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
                    <button
                      type="button"
                      onClick={() => onTogglePinSession(row.sessionId)}
                      aria-label="Открепить сессию"
                      className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <PulseDeadlinesSection enabled={open} onNavigate={onClose} />

          <PulseBotsSection enabled={open} onNavigate={onClose} />
        </div>
      </div>
    </div>
  );
}

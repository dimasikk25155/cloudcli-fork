import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Activity, Bell, ChevronsDownUp, ChevronsUpDown, Loader2, Pin, X } from 'lucide-react';

import { useActionPending } from '../../hooks/useActionQueue';
import { cn } from '../../lib/utils';
import { actionKeys, reliableActionQueue } from '../../utils/reliableActionQueue';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

import BoardContextMenu, { type BoardContextMenuTarget } from './BoardContextMenu';
import {
  PulseBillingSection,
  PulseBotsSection,
  PulseDeadlinesSection,
  PulseGoalsSection,
  PulseSpoilerSection,
} from './PulseWidgets';
import RenameSessionModal from './RenameSessionModal';
import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  type BoardStatusFilter,
} from './homeBoardModel';
import { clampPulseWidth, PULSE_MAX_WIDTH, PULSE_MIN_WIDTH } from './homeBoardStore';
import { usePulseSpoilers } from './pulseSpoilers';

export type PulsePanelProps = {
  width: number;
  rows: RecentChatRow[];
  pinnedSessionIds: string[];
  pinnedRows?: RecentChatRow[];
  activeFilter: BoardStatusFilter;
  widgetsEnabled?: boolean;
  onWidthChange: (width: number) => void;
  onFilterClick: (filter: BoardStatusFilter) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onOpenSessionId?: (sessionId: string) => void;
  onTogglePinSession: (sessionId: string) => void;
  onHideSession?: (row: RecentChatRow) => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onArchiveSession?: (row: RecentChatRow) => void | Promise<void>;
};

const noop = () => undefined;
const noopAsync = async () => undefined;
const PINNED_PREVIEW_LIMIT = 8;

function PulseUnpinButton({ sessionId, onTogglePin }: { sessionId: string; onTogglePin: (sessionId: string) => void }) {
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
      title={pending ? 'Запрос отправлен, пожалуйста, ожидайте…' : 'Открепить'}
      aria-label={pending ? 'Запрос отправлен, пожалуйста, ожидайте' : 'Открепить сессию'}
      className={cn(
        'inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus:opacity-100',
        pending ? 'cursor-wait text-primary opacity-100' : 'opacity-0 group-hover:opacity-100',
      )}
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
    </button>
  );
}

export default function PulsePanel({
  width,
  rows,
  pinnedSessionIds,
  pinnedRows: pinnedRowsProp,
  activeFilter,
  widgetsEnabled = true,
  onWidthChange,
  onFilterClick,
  onOpenSession,
  onOpenSessionId,
  onTogglePinSession,
  onHideSession,
  onRenameSession,
  onArchiveSession,
}: PulsePanelProps) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragWidthRef = useRef<number | null>(null);
  const [contextMenu, setContextMenu] = useState<BoardContextMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; title: string } | null>(null);
  const [showAllPinned, setShowAllPinned] = useState(false);
  const spoilers = usePulseSpoilers();

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const waitingRows = useMemo(() => rows.filter((r) => r.state === 'waiting'), [rows]);
  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);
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

  const handleResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragWidthRef.current = width;
    setDragWidth(width);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [width]);

  const handleResizeMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (dragWidthRef.current === null) return;
    const next = clampPulseWidth(window.innerWidth - event.clientX);
    dragWidthRef.current = next;
    setDragWidth(next);
  }, []);

  const handleResizeEnd = useCallback(() => {
    const final = dragWidthRef.current;
    dragWidthRef.current = null;
    setDragWidth(null);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    if (final !== null && final !== width) {
      onWidthChange(final);
    }
  }, [onWidthChange, width]);

  const openSessionContextMenu = (event: React.MouseEvent, row: RecentChatRow) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      kind: 'session',
      x: event.clientX,
      y: event.clientY,
      row,
      pinned: pinnedSet.has(row.sessionId),
    });
  };

  const shownWidth = dragWidth ?? width;

  return (
    <>
      <aside
        data-pulse-panel="pinned"
        style={{ width: shownWidth }}
        aria-label="Панель Пульс"
        className="glass-sheet relative z-20 flex h-full min-h-0 flex-shrink-0 flex-col border-y-0 border-l border-r-0 border-border"
      >
        {/* Left resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Ширина панели Пульс"
          aria-valuemin={PULSE_MIN_WIDTH}
          aria-valuemax={PULSE_MAX_WIDTH}
          aria-valuenow={shownWidth}
          tabIndex={0}
          title="Потяни мышкой, чтобы изменить ширину"
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') onWidthChange(clampPulseWidth(width + 16));
            else if (event.key === 'ArrowRight') onWidthChange(clampPulseWidth(width - 16));
            else return;
            event.preventDefault();
          }}
          className="group absolute inset-y-0 -left-1 z-10 flex w-2 cursor-col-resize items-center justify-center"
        >
          <span className="h-9 w-0.5 rounded-full bg-transparent transition-all group-hover:h-20 group-hover:bg-primary" />
        </div>

        {/* Panel header */}
        <div className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3">
          <Activity className="h-4 w-4 text-primary" />
          <span className="text-[13px] font-bold text-foreground">Пульс</span>
          <span className="rounded border border-primary/25 bg-primary/15 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-primary">
            LIVE
          </span>
          <button
            type="button"
            onClick={() => spoilers.setAll(spoilers.allCollapsed)}
            title={spoilers.allCollapsed ? 'Развернуть все блоки' : 'Свернуть все блоки'}
            aria-label={spoilers.allCollapsed ? 'Развернуть все блоки' : 'Свернуть все блоки'}
            data-pulse-toggle-all
            className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background/60 text-muted-foreground transition-colors hover:text-foreground"
          >
            {spoilers.allCollapsed ? (
              <ChevronsUpDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronsDownUp className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {/* Panel body */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3">
          {/* Status strip */}
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => onFilterClick(activeFilter === 'working' ? 'all' : 'working')}
              className={cn(
                'rounded-md border px-2.5 py-2 text-left transition-colors',
                activeFilter === 'working'
                  ? 'border-primary/45 bg-accent'
                  : 'border-border bg-background/50 hover:bg-muted/50',
              )}
            >
              <div className="font-mono text-base font-bold leading-none text-primary">{counts.working}</div>
              <div className="mt-1 text-[10.5px] text-muted-foreground">работают</div>
            </button>
            <button
              type="button"
              onClick={() => onFilterClick(activeFilter === 'waiting' ? 'all' : 'waiting')}
              className={cn(
                'rounded-md border px-2.5 py-2 text-left transition-colors',
                activeFilter === 'waiting'
                  ? 'border-warning/50 bg-warning/15'
                  : 'border-border bg-background/50 hover:bg-muted/50',
              )}
            >
              <div className="font-mono text-base font-bold leading-none text-warning">{counts.waiting}</div>
              <div className="mt-1 text-[10.5px] text-muted-foreground">ждут</div>
            </button>
            <button
              type="button"
              onClick={() => onFilterClick(activeFilter === 'done' ? 'all' : 'done')}
              className={cn(
                'rounded-md border px-2.5 py-2 text-left transition-colors',
                activeFilter === 'done'
                  ? 'border-primary/40 bg-accent'
                  : 'border-border bg-background/50 hover:bg-muted/50',
              )}
            >
              <div className="font-mono text-base font-bold leading-none text-success">
                {counts.done + counts.failed}
              </div>
              <div className="mt-1 text-[10.5px] text-muted-foreground">готово</div>
            </button>
          </div>

          {/* 1. Pinned sessions (top priority) */}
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
              <div className="px-2.5 py-2 text-[11.2px] leading-snug text-muted-foreground">
                Нажми булавку в списке чатов или кликни правой кнопкой по сессии на рабочем столе → «Закрепить сессию» — она появится здесь.
              </div>
            ) : (
              <div>
                <div className="divide-y divide-border/50">
                  {visiblePinnedRows.map((row) => (
                    <div
                      key={row.sessionId}
                      onContextMenu={(event) => openSessionContextMenu(event, row)}
                      className="group flex items-center gap-2 px-2 py-1.5 hover:bg-muted/40"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenSession(row)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <AttentionStatusDot item={row.item} />
                        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                          {row.title || 'Новая сессия'}
                        </span>
                        <span className="flex-shrink-0 text-[10px] text-muted-foreground">{row.projectName}</span>
                      </button>
                      <PulseUnpinButton sessionId={row.sessionId} onTogglePin={onTogglePinSession} />
                    </div>
                  ))}
                </div>
                {resolvedPinnedRows.length > PINNED_PREVIEW_LIMIT && (
                  <button
                    type="button"
                    onClick={() => setShowAllPinned((prev) => !prev)}
                    className="flex w-full items-center justify-between border-t border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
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
            onOpenChat={onOpenSessionId}
          />

          {/* 2. Waiting list */}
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
              <div className="px-2.5 py-2 text-[11.5px] text-muted-foreground">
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
                      onClick={() => onOpenSession(row)}
                      onContextMenu={(event) => openSessionContextMenu(event, row)}
                      className="block w-full bg-warning/[0.04] px-2.5 py-2 text-left transition-colors hover:bg-warning/10"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold text-warning">
                        <span className="truncate">{row.projectName}</span>
                        <span className="flex-shrink-0 font-mono">{formatCompactAge(row.activityAt)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-[12.2px] font-medium text-foreground">
                        {row.title || 'Новая сессия'}
                      </div>
                      {preview && (
                        <div className="mt-0.5 line-clamp-2 text-[11.2px] leading-snug text-muted-foreground">
                          {preview.text}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </PulseSpoilerSection>

          {/* 2.5. Billing & invoices from Pochta */}
          <PulseBillingSection
            enabled={widgetsEnabled}
            open={spoilers.open.billing}
            onToggle={() => spoilers.toggle('billing')}
          />

          {/* 3. Deadlines (next 30 days) */}
          <PulseDeadlinesSection
            enabled={widgetsEnabled}
            open={spoilers.open.deadlines}
            onToggle={() => spoilers.toggle('deadlines')}
          />

          {/* 6. Bots health */}
          <PulseBotsSection
            enabled={widgetsEnabled}
            open={spoilers.open.bots}
            onToggle={() => spoilers.toggle('bots')}
          />
        </div>

        <div className="flex flex-shrink-0 items-center justify-between border-t border-border bg-background/60 px-3 py-1.5 text-[10.5px] text-muted-foreground">
          <span>↔ Тяни левый край</span>
          <span className="font-mono">{shownWidth}px</span>
        </div>
      </aside>

      <BoardContextMenu
        target={contextMenu}
        onClose={() => setContextMenu(null)}
        onOpenSession={onOpenSession}
        onRequestRename={(row) => setRenameTarget({ sessionId: row.sessionId, title: row.title || '' })}
        onTogglePinSession={onTogglePinSession}
        onHideSession={onHideSession ?? noop}
        onArchiveSession={onArchiveSession ?? noop}
      />

      <RenameSessionModal
        sessionId={renameTarget?.sessionId ?? null}
        initialTitle={renameTarget?.title ?? ''}
        onClose={() => setRenameTarget(null)}
        onSubmit={onRenameSession ?? noopAsync}
      />
    </>
  );
}

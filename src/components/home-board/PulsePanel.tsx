import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Activity, X } from 'lucide-react';

import { cn } from '../../lib/utils';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

import BoardContextMenu, { type BoardContextMenuTarget } from './BoardContextMenu';
import { PulseBotsSection, PulseDeadlinesSection } from './PulseWidgets';
import RenameSessionModal from './RenameSessionModal';
import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  type BoardStatusFilter,
} from './homeBoardModel';
import { clampPulseWidth, PULSE_MAX_WIDTH, PULSE_MIN_WIDTH } from './homeBoardStore';

export type PulsePanelProps = {
  width: number;
  rows: RecentChatRow[];
  pinnedSessionIds: string[];
  activeFilter: BoardStatusFilter;
  widgetsEnabled?: boolean;
  onWidthChange: (width: number) => void;
  onFilterClick: (filter: BoardStatusFilter) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onTogglePinSession: (sessionId: string) => void;
  onHideSession?: (row: RecentChatRow) => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onArchiveSession?: (row: RecentChatRow) => void | Promise<void>;
};

const noop = () => undefined;
const noopAsync = async () => undefined;

export default function PulsePanel({
  width,
  rows,
  pinnedSessionIds,
  activeFilter,
  widgetsEnabled = true,
  onWidthChange,
  onFilterClick,
  onOpenSession,
  onTogglePinSession,
  onHideSession,
  onRenameSession,
  onArchiveSession,
}: PulsePanelProps) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragWidthRef = useRef<number | null>(null);
  const [contextMenu, setContextMenu] = useState<BoardContextMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; title: string } | null>(null);

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const waitingRows = useMemo(() => rows.filter((r) => r.state === 'waiting'), [rows]);
  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);
  const pinnedRows = useMemo(
    () => rows.filter((r) => pinnedSet.has(r.sessionId)),
    [rows, pinnedSet],
  );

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
        </div>

        {/* Panel body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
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

          {/* Waiting list */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">
              <span>Ждут ответа</span>
              <span className="font-mono text-warning">{waitingRows.length}</span>
            </div>
            {waitingRows.length === 0 ? (
              <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.5px] text-muted-foreground">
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
                      onClick={() => onOpenSession(row)}
                      onContextMenu={(event) => openSessionContextMenu(event, row)}
                      className="block w-full rounded-md border border-warning/30 bg-warning/[0.06] px-2.5 py-2 text-left transition-colors hover:border-warning/55 hover:bg-warning/10"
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
          </div>

          {/* Pinned sessions */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">
              <span>Закреплённые сессии</span>
              <span className="font-mono">{pinnedRows.length}</span>
            </div>
            {pinnedRows.length === 0 ? (
              <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.2px] leading-snug text-muted-foreground">
                Кликни правой кнопкой по любой сессии на рабочем столе → «Закрепить сессию» — она появится здесь.
              </div>
            ) : (
              <div className="space-y-1">
                {pinnedRows.map((row) => (
                  <div
                    key={row.sessionId}
                    onContextMenu={(event) => openSessionContextMenu(event, row)}
                    className="group flex items-center gap-2 rounded-md border border-border bg-background/50 px-2 py-1.5 hover:border-primary/40"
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
                    <button
                      type="button"
                      onClick={() => onTogglePinSession(row.sessionId)}
                      title="Открепить"
                      aria-label="Открепить сессию"
                      className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 focus:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <PulseDeadlinesSection enabled={widgetsEnabled} />

          <PulseBotsSection enabled={widgetsEnabled} />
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

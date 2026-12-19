import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowUp, Pin, X } from 'lucide-react';

import { cn } from '../../lib/utils';
import type { Project } from '../../types/app';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import { isHomeJunkProject } from '../home/homeProjectsModel';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

import BoardContextMenu, { type BoardContextMenuTarget } from './BoardContextMenu';
import RenameSessionModal from './RenameSessionModal';
import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  type BoardStatusFilter,
} from './homeBoardModel';
import { clampPulseWidth, PULSE_MAX_WIDTH, PULSE_MIN_WIDTH } from './homeBoardStore';

export type PulseEffectiveMode = 'pinned' | 'open' | 'closed';

export type PulsePanelProps = {
  mode: PulseEffectiveMode;
  width: number;
  rows: RecentChatRow[];
  projects: Project[];
  pinnedSessionIds: string[];
  activeFilter: BoardStatusFilter;
  onOpen: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  onWidthChange: (width: number) => void;
  onFilterClick: (filter: BoardStatusFilter) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onTogglePinSession: (sessionId: string) => void;
  onQuickStart: (project: Project, text: string) => void;
  onHideSession?: (row: RecentChatRow) => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onArchiveSession?: (row: RecentChatRow) => void | Promise<void>;
};

export function PulseHeaderButton({
  active,
  waitingCount,
  onClick,
}: {
  active: boolean;
  waitingCount: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-pulse-toggle
      title="Вызвать или свернуть панель «Пульс»"
      className={cn(
        'inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors',
        active
          ? 'border-primary/45 bg-accent text-primary'
          : 'border-border bg-card/60 text-muted-foreground hover:text-foreground',
      )}
    >
      <Activity className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Пульс</span>
      {waitingCount > 0 && (
        <span className="rounded-full bg-warning/20 px-1.5 font-mono text-[10px] font-bold text-warning">
          {waitingCount}
        </span>
      )}
    </button>
  );
}

const noop = () => undefined;
const noopAsync = async () => undefined;

export default function PulsePanel({
  mode,
  width,
  rows,
  projects,
  pinnedSessionIds,
  activeFilter,
  onOpen,
  onClose,
  onTogglePin,
  onWidthChange,
  onFilterClick,
  onOpenSession,
  onTogglePinSession,
  onQuickStart,
  onHideSession,
  onRenameSession,
  onArchiveSession,
}: PulsePanelProps) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragWidthRef = useRef<number | null>(null);
  const [quickProjectId, setQuickProjectId] = useState<string>('');
  const [quickText, setQuickText] = useState('');
  const [contextMenu, setContextMenu] = useState<BoardContextMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; title: string } | null>(null);

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const waitingRows = useMemo(() => rows.filter((r) => r.state === 'waiting'), [rows]);
  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);
  const pinnedRows = useMemo(
    () => rows.filter((r) => pinnedSet.has(r.sessionId)),
    [rows, pinnedSet],
  );

  const quickProjects = useMemo(() => {
    const seen = new Set<string>();
    const out: Project[] = [];
    for (const row of rows) {
      if (!row.project || seen.has(row.projectId)) continue;
      seen.add(row.projectId);
      out.push(row.project);
      if (out.length >= 6) break;
    }
    if (out.length < 6) {
      for (const project of projects) {
        if (isHomeJunkProject(project) || seen.has(project.projectId)) continue;
        seen.add(project.projectId);
        out.push(project);
        if (out.length >= 6) break;
      }
    }
    return out;
  }, [rows, projects]);

  const selectedQuickProject = useMemo(() => {
    return quickProjects.find((p) => p.projectId === quickProjectId) ?? quickProjects[0] ?? null;
  }, [quickProjects, quickProjectId]);

  useEffect(() => {
    if (mode !== 'open') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, onClose]);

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

  const submitQuickStart = () => {
    if (!selectedQuickProject) return;
    const text = quickText.trim();
    setQuickText('');
    onQuickStart(selectedQuickProject, text);
  };

  if (mode === 'closed') {
    return (
      <button
        type="button"
        onClick={onOpen}
        data-pulse-edge-tab
        title="Вызвать панель «Пульс»"
        className="glass-surface fixed right-0 top-[28%] z-30 flex -translate-y-1/2 flex-col items-center gap-2 rounded-l-lg rounded-r-none border-r-0 border-primary/40 px-1.5 py-3 text-primary shadow-lg transition-all hover:bg-accent hover:pr-2.5"
      >
        <Activity className="h-3.5 w-3.5" />
        <span className="text-[10.5px] font-bold tracking-wider [writing-mode:vertical-rl] rotate-180">
          ПУЛЬС
        </span>
        {counts.waiting > 0 && (
          <span className="rounded-full bg-warning/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-warning">
            {counts.waiting}
          </span>
        )}
      </button>
    );
  }

  const isPinned = mode === 'pinned';
  const shownWidth = dragWidth ?? width;

  return (
    <>
      {!isPinned && (
        <div
          aria-hidden="true"
          onClick={onClose}
          className="fixed inset-0 z-30 bg-background/45 backdrop-blur-[1px]"
        />
      )}
      <aside
        data-pulse-panel={mode}
        style={{ width: shownWidth }}
        aria-label="Панель Пульс и быстрый старт"
        className={cn(
          'flex h-full min-h-0 flex-shrink-0 flex-col border-l border-border',
          isPinned ? 'glass-sheet relative z-20 border-y-0 border-r-0' : 'glass-surface glass-dense fixed inset-y-0 right-0 z-40 rounded-none border-y-0 border-r-0 shadow-2xl',
        )}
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
          className="group absolute -left-1 inset-y-0 z-10 flex w-2 cursor-col-resize items-center justify-center"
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
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={onTogglePin}
              data-pulse-pin-toggle
              title={isPinned ? 'Открепить (сделать выезжающей)' : 'Закрепить справа рядом с доской'}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors',
                isPinned
                  ? 'border-primary/40 bg-accent text-primary'
                  : 'border-border bg-background/60 text-muted-foreground hover:text-foreground',
              )}
            >
              <Pin className="h-3 w-3" />
              <span>{isPinned ? 'Закреплена' : 'Закрепить'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Свернуть в язычок справа"
              aria-label="Свернуть Пульс"
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background/60 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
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
                Кликни правой кнопкой по любой сессии на доске → «Закрепить сессию» — она появится здесь.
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

          {/* Quick start */}
          <div>
            <div className="mb-1.5 text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">
              Быстрый старт сессии
            </div>
            <div className="rounded-md border border-border bg-background/50 p-2.5">
              {quickProjects.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1">
                  {quickProjects.map((project) => (
                    <button
                      key={project.projectId}
                      type="button"
                      onClick={() => setQuickProjectId(project.projectId)}
                      className={cn(
                        'h-6 max-w-full truncate rounded border px-2 text-[11px] transition-colors',
                        selectedQuickProject?.projectId === project.projectId
                          ? 'border-primary/45 bg-accent font-semibold text-primary'
                          : 'border-border bg-card/60 text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {project.displayName}
                    </button>
                  ))}
                </div>
              )}
              <textarea
                value={quickText}
                onChange={(event) => setQuickText(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    submitQuickStart();
                  }
                }}
                placeholder="Опиши задачу — сразу открою чат…"
                rows={3}
                className="w-full resize-none rounded-md border border-border bg-input/80 px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                  {selectedQuickProject ? `В: ${selectedQuickProject.displayName}` : 'Нет проектов'}
                </span>
                <button
                  type="button"
                  disabled={!selectedQuickProject}
                  onClick={submitQuickStart}
                  className="inline-flex h-7 flex-shrink-0 items-center gap-1 rounded-md border border-primary/45 bg-accent px-2.5 text-xs font-semibold text-primary transition-colors hover:border-primary disabled:opacity-45"
                >
                  <span>Запустить</span>
                  <ArrowUp className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>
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

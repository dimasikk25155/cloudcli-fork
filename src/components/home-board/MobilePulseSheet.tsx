import React, { useEffect, useMemo, useState } from 'react';
import { Activity, ArrowUp, X } from 'lucide-react';

import { cn } from '../../lib/utils';
import type { Project } from '../../types/app';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import { isHomeJunkProject } from '../home/homeProjectsModel';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  type BoardStatusFilter,
} from './homeBoardModel';

export type MobilePulseSheetProps = {
  open: boolean;
  rows: RecentChatRow[];
  projects: Project[];
  pinnedSessionIds: string[];
  activeFilter: BoardStatusFilter;
  onClose: () => void;
  onFilterClick: (filter: BoardStatusFilter) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onTogglePinSession: (sessionId: string) => void;
  onQuickStart: (project: Project, text: string) => void;
};

export function MobilePulseHeaderButton({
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
      data-mobile-pulse-toggle
      aria-label="Открыть Пульс"
      title="Пульс и быстрый старт"
      className={cn(
        'glass-button relative h-9 w-9 flex-shrink-0 touch-manipulation',
        active ? 'border-primary/50 text-primary' : 'text-foreground',
      )}
    >
      <Activity className="h-4 w-4" />
      {waitingCount > 0 && (
        <span className="absolute -right-1 -top-1 inline-flex min-w-[16px] items-center justify-center rounded-full border border-warning/40 bg-warning/20 px-1 font-mono text-[9.5px] font-bold leading-tight text-warning">
          {waitingCount}
        </span>
      )}
    </button>
  );
}

export default function MobilePulseSheet({
  open,
  rows,
  projects,
  pinnedSessionIds,
  activeFilter,
  onClose,
  onFilterClick,
  onOpenSession,
  onTogglePinSession,
  onQuickStart,
}: MobilePulseSheetProps) {
  const [quickProjectId, setQuickProjectId] = useState<string>('');
  const [quickText, setQuickText] = useState('');

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const waitingRows = useMemo(() => rows.filter((r) => r.state === 'waiting'), [rows]);
  const pinnedRows = useMemo(() => {
    const pinnedSet = new Set(pinnedSessionIds);
    return rows.filter((r) => pinnedSet.has(r.sessionId));
  }, [rows, pinnedSessionIds]);

  const quickProjects = useMemo(() => {
    const seen = new Set<string>();
    const out: Project[] = [];
    for (const row of rows) {
      if (!row.project || seen.has(row.projectId)) continue;
      seen.add(row.projectId);
      out.push(row.project);
      if (out.length >= 8) break;
    }
    if (out.length < 8) {
      for (const project of projects) {
        if (isHomeJunkProject(project) || seen.has(project.projectId)) continue;
        seen.add(project.projectId);
        out.push(project);
        if (out.length >= 8) break;
      }
    }
    return out;
  }, [rows, projects]);

  const selectedQuickProject = useMemo(
    () => quickProjects.find((p) => p.projectId === quickProjectId) ?? quickProjects[0] ?? null,
    [quickProjects, quickProjectId],
  );

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const submitQuickStart = () => {
    if (!selectedQuickProject) return;
    const text = quickText.trim();
    setQuickText('');
    onQuickStart(selectedQuickProject, text);
  };

  const applyFilter = (next: BoardStatusFilter) => {
    onFilterClick(next);
    onClose();
  };

  return (
    <div
      data-mobile-pulse-sheet
      role="dialog"
      aria-modal="true"
      aria-label="Пульс и быстрый старт"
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
                Удерживай сессию на доске или нажми «⋯» → «Закрепить сессию».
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

          {/* Quick start */}
          <div>
            <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Быстрый старт сессии
            </div>
            <div className="rounded-ui-lg border border-border bg-background/50 p-3">
              {quickProjects.length > 0 && (
                <div className="scrollbar-hide mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
                  {quickProjects.map((project) => (
                    <button
                      key={project.projectId}
                      type="button"
                      onClick={() => setQuickProjectId(project.projectId)}
                      className={cn(
                        'h-7 flex-shrink-0 rounded-full border px-2.5 text-xs transition-colors',
                        selectedQuickProject?.projectId === project.projectId
                          ? 'border-primary/45 bg-accent font-semibold text-primary'
                          : 'border-border bg-card/60 text-muted-foreground',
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
                placeholder="Опиши задачу — сразу открою чат…"
                rows={3}
                className="w-full resize-none rounded-ui border border-border bg-input/80 px-3 py-2 text-[13px] text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
              />
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {selectedQuickProject ? `В: ${selectedQuickProject.displayName}` : 'Нет проектов'}
                </span>
                <button
                  type="button"
                  disabled={!selectedQuickProject}
                  onClick={submitQuickStart}
                  className="inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-ui border border-primary/45 bg-accent px-3.5 text-xs font-bold text-primary disabled:opacity-45"
                >
                  <span>Запустить</span>
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

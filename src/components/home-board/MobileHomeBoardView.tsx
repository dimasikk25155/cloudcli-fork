import React, { useMemo, useRef, useState } from 'react';
import { Activity, Layers, MoreHorizontal, Plus, Sparkles, Trash2, X } from 'lucide-react';

import { cn } from '../../lib/utils';
import type { Project } from '../../types/app';
import ProjectIcon from '../app-icon/ProjectIcon';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import HomeAllProjectsFolder from '../home/HomeAllProjectsFolder';
import { isHomeJunkProject } from '../home/homeProjectsModel';
import { requestProjectSessions } from '../sidebar/utils/openProjectSessions';
import type { RecentChatRow, RecentChatsUndo } from '../sidebar/utils/recentChats';

import BoardContextMenu, { type BoardContextMenuTarget } from './BoardContextMenu';
import RenameSessionModal from './RenameSessionModal';
import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  groupRecentRowsByProject,
  type BoardStatusFilter,
  type HomeBoardProjectGroup,
} from './homeBoardModel';
import type { HomeBoardConfig } from './homeBoardStore';

const MAX_VISIBLE_MOBILE_SESSIONS = 4;
const LONG_PRESS_MS = 450;

export type MobileHomeBoardViewProps = {
  projects: Project[];
  rows: RecentChatRow[];
  dismissedRows: RecentChatRow[];
  excludedProjectIds: string[];
  config: HomeBoardConfig;
  filter: BoardStatusFilter;
  query: string;
  undo: RecentChatsUndo | null;
  restoring?: boolean;
  onFilterChange: (filter: BoardStatusFilter) => void;
  onTogglePinProject: (projectId: string) => void;
  onTogglePinSession: (sessionId: string) => void;
  onOpenSession: (row: RecentChatRow) => void;
  onCloseChat: (row: RecentChatRow) => void;
  onResetFeed: () => void;
  onUndo: () => void;
  onNewSession: (project: Project) => void;
  onToggleExcludeProject: (projectId: string) => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onArchiveSession: (row: RecentChatRow) => void | Promise<void>;
  onToggleStarProject?: (projectId: string) => void;
  onOpenPulse?: () => void;
};

type LongPressState = {
  timer: number | null;
  startX: number;
  startY: number;
  fired: boolean;
};

export default function MobileHomeBoardView({
  projects,
  rows,
  excludedProjectIds,
  config,
  filter,
  query,
  undo,
  restoring = false,
  onFilterChange,
  onTogglePinProject,
  onTogglePinSession,
  onOpenSession,
  onCloseChat,
  onResetFeed,
  onUndo,
  onNewSession,
  onToggleExcludeProject,
  onRenameSession,
  onArchiveSession,
  onToggleStarProject,
  onOpenPulse,
}: MobileHomeBoardViewProps) {
  const [folderOpen, setFolderOpen] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [contextMenu, setContextMenu] = useState<BoardContextMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; title: string } | null>(null);
  const pressRef = useRef<LongPressState>({ timer: null, startX: 0, startY: 0, fired: false });

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const groups = useMemo(
    () => groupRecentRowsByProject({ rows, projects, config, filter, query }),
    [rows, projects, config, filter, query],
  );
  const pinnedSessionSet = useMemo(() => new Set(config.pinnedSessionIds), [config.pinnedSessionIds]);
  const excludedSet = useMemo(() => new Set(excludedProjectIds), [excludedProjectIds]);

  const hiddenProjectsCount = useMemo(() => {
    const activeIds = new Set(groups.map((g) => g.projectId));
    return projects.filter((p) => !isHomeJunkProject(p) && !excludedSet.has(p.projectId) && !activeIds.has(p.projectId)).length;
  }, [projects, groups, excludedSet]);

  const clearPressTimer = () => {
    if (pressRef.current.timer !== null) {
      window.clearTimeout(pressRef.current.timer);
      pressRef.current.timer = null;
    }
  };

  const beginLongPress = (event: React.TouchEvent, openMenu: (x: number, y: number) => void) => {
    const touch = event.touches[0];
    if (!touch) return;
    clearPressTimer();
    const startX = touch.clientX;
    const startY = touch.clientY;
    pressRef.current = {
      timer: window.setTimeout(() => {
        pressRef.current.fired = true;
        pressRef.current.timer = null;
        openMenu(startX, startY);
      }, LONG_PRESS_MS),
      startX,
      startY,
      fired: false,
    };
  };

  const moveLongPress = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    if (!touch || pressRef.current.timer === null) return;
    if (Math.hypot(touch.clientX - pressRef.current.startX, touch.clientY - pressRef.current.startY) > 8) {
      clearPressTimer();
    }
  };

  const openProjectMenu = (x: number, y: number, group: HomeBoardProjectGroup) => {
    setContextMenu({
      kind: 'project',
      x,
      y,
      projectId: group.projectId,
      projectName: group.projectName,
      project: group.project,
      pinned: group.pinned,
      hasCustomRect: false,
    });
  };

  const openSessionMenu = (x: number, y: number, row: RecentChatRow) => {
    setContextMenu({
      kind: 'session',
      x,
      y,
      row,
      pinned: pinnedSessionSet.has(row.sessionId),
    });
  };

  const openProjectDrawer = (project: Project) => {
    requestProjectSessions(project.projectId);
  };

  const doneCount = counts.done + counts.failed;

  return (
    <div className="flex h-full min-h-0 flex-col" data-mobile-home-board>
      {/* Header */}
      <header className="pwa-header-safe glass-sheet relative z-20 flex-shrink-0 border-x-0 border-t-0 px-3.5 pb-2.5 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <h1 className="truncate text-[17px] font-bold tracking-tight text-foreground">
            Рабочий стол
          </h1>
          {onOpenPulse && (
            <button
              type="button"
              onClick={onOpenPulse}
              data-mobile-pulse-trigger
              className="inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-full border border-primary/40 bg-accent px-3 text-xs font-bold text-primary transition-colors active:opacity-80"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>Пульс</span>
              {counts.waiting > 0 && (
                <span className="rounded-full border border-warning/35 bg-warning/20 px-1.5 font-mono text-[10px] font-bold text-warning">
                  {counts.waiting}
                </span>
              )}
            </button>
          )}
        </div>

        <div className="scrollbar-hide mt-2 flex items-center gap-1.5 overflow-x-auto" role="group" aria-label="Фильтр по статусу">
          <button
            type="button"
            onClick={() => onFilterChange('all')}
            className={cn(
              'h-7 flex-shrink-0 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors',
              filter === 'all'
                ? 'border-primary/45 bg-accent text-primary'
                : 'border-border bg-background/50 text-muted-foreground',
            )}
          >
            Все
          </button>
          <button
            type="button"
            onClick={() => onFilterChange(filter === 'waiting' ? 'all' : 'waiting')}
            className={cn(
              'inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors',
              filter === 'waiting'
                ? 'border-warning/50 bg-warning/15 text-warning'
                : 'border-border bg-background/50 text-muted-foreground',
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-warning" />
            <span>Ждут</span>
            <span className="font-mono text-[10.5px]">{counts.waiting}</span>
          </button>
          <button
            type="button"
            onClick={() => onFilterChange(filter === 'working' ? 'all' : 'working')}
            className={cn(
              'inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors',
              filter === 'working'
                ? 'border-primary/45 bg-accent text-primary'
                : 'border-border bg-background/50 text-muted-foreground',
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-primary" />
            <span>Раб</span>
            <span className="font-mono text-[10.5px]">{counts.working}</span>
          </button>
          <button
            type="button"
            onClick={() => onFilterChange(filter === 'done' ? 'all' : 'done')}
            className={cn(
              'inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors',
              filter === 'done'
                ? 'border-primary/45 bg-accent text-primary'
                : 'border-border bg-background/50 text-muted-foreground',
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-success" />
            <span>Готово</span>
            <span className="font-mono text-[10.5px]">{doneCount}</span>
          </button>
        </div>
      </header>

      {/* Undo banner */}
      {undo && (
        <div
          role="status"
          className="flex items-center justify-center gap-3 border-b border-primary/25 bg-accent/80 px-4 py-1.5 text-xs text-foreground"
        >
          <span>
            {undo.kind === 'reset'
              ? 'Рабочий стол очищен — завершённые скрыты'
              : undo.kind === 'archive'
                ? 'Чат в архиве'
                : 'Скрыто с рабочего стола (не удалено)'}
          </span>
          <button
            type="button"
            disabled={restoring}
            onClick={onUndo}
            className="font-semibold text-primary underline underline-offset-2 disabled:opacity-50"
          >
            Вернуть
          </button>
        </div>
      )}

      {/* Single-column feed */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-[calc(var(--bottom-bar-space)+1rem)] pt-3">
        {groups.length === 0 ? (
          <div className="mt-6 rounded-ui-lg border border-dashed border-border bg-card/30 px-5 py-7 text-center">
            <Sparkles className="mx-auto mb-2 h-5 w-5 text-primary" />
            <p className="text-sm font-semibold text-foreground">
              {query.trim() || filter !== 'all'
                ? 'По фильтру ничего не нашлось'
                : 'На рабочем столе пока пусто'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {query.trim() || filter !== 'all'
                ? 'Сбрось фильтр или проверь поиск внизу.'
                : 'Открой любой проект в «Все проекты», чтобы начать чат.'}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {filter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onFilterChange('all')}
                  className="rounded-ui border border-border px-3 py-1.5 text-xs text-foreground"
                >
                  Показать все
                </button>
              )}
              <button
                type="button"
                onClick={() => setFolderOpen(true)}
                className="rounded-ui border border-primary/40 bg-accent px-3 py-1.5 text-xs font-semibold text-primary"
              >
                Все проекты
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {groups.map((group) => {
              const isExpanded = Boolean(expandedProjects[group.projectId]);
              const visibleRows = isExpanded ? group.rows : group.rows.slice(0, MAX_VISIBLE_MOBILE_SESSIONS);
              const extraCount = group.rows.length - visibleRows.length;

              return (
                <section
                  key={group.projectId}
                  data-mobile-board-project={group.projectId}
                  className={cn(
                    'glass-surface overflow-hidden rounded-ui-lg border',
                    group.pinned
                      ? 'border-primary/45 shadow-[inset_0_2px_0_hsl(var(--primary))]'
                      : group.waitingCount > 0
                        ? 'border-warning/40'
                        : group.workingCount > 0
                          ? 'border-primary/35'
                          : 'border-border',
                  )}
                >
                  {/* Project header (no pin icon; long press / context menu opens actions) */}
                  <div
                    onContextMenu={(event) => {
                      event.preventDefault();
                      openProjectMenu(event.clientX, event.clientY, group);
                    }}
                    onTouchStart={(event) => beginLongPress(event, (x, y) => openProjectMenu(x, y, group))}
                    onTouchMove={moveLongPress}
                    onTouchEnd={clearPressTimer}
                    onTouchCancel={clearPressTimer}
                    className="flex items-center gap-2 border-b border-border/70 bg-muted/40 px-3 py-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (pressRef.current.fired) {
                          pressRef.current.fired = false;
                          return;
                        }
                        if (group.project) openProjectDrawer(group.project);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {group.project ? (
                        <ProjectIcon project={group.project} size="sm" />
                      ) : (
                        <span className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-muted text-[10px] font-bold">
                          {group.projectName.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <span className="truncate text-[14px] font-bold text-foreground">
                        {group.projectName}
                      </span>
                    </button>

                    <div className="flex flex-shrink-0 items-center gap-1">
                      {group.waitingCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded border border-warning/25 bg-warning/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-warning">
                          <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                          {group.waitingCount}
                        </span>
                      )}
                      {group.workingCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded border border-primary/25 bg-primary/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-primary">
                          <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                          {group.workingCount}
                        </span>
                      )}
                      <span className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                        {group.rows.length}
                      </span>
                    </div>

                    {group.project && (
                      <button
                        type="button"
                        onClick={() => onNewSession(group.project!)}
                        aria-label={`Новая сессия в ${group.projectName}`}
                        className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui border border-border bg-background/70 text-primary"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  {/* Session rows */}
                  <div>
                    {visibleRows.map((row) => {
                      const preview = config.showPreview ? extractSessionPreview(row.item) : null;
                      const age = formatCompactAge(row.activityAt);

                      return (
                        <div
                          key={row.sessionId}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            openSessionMenu(event.clientX, event.clientY, row);
                          }}
                          onTouchStart={(event) => beginLongPress(event, (x, y) => openSessionMenu(x, y, row))}
                          onTouchMove={moveLongPress}
                          onTouchEnd={clearPressTimer}
                          onTouchCancel={clearPressTimer}
                          className={cn(
                            'border-t border-border/55 first:border-t-0',
                            row.state === 'waiting' && 'bg-warning/[0.05] shadow-[inset_3px_0_0_hsl(var(--warning))]',
                            row.state === 'working' && 'bg-primary/[0.04] shadow-[inset_3px_0_0_hsl(var(--primary))]',
                          )}
                        >
                          <div className="flex items-center gap-1.5 px-3 py-2">
                            <button
                              type="button"
                              onClick={() => {
                                if (pressRef.current.fired) {
                                  pressRef.current.fired = false;
                                  return;
                                }
                                onOpenSession(row);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <AttentionStatusDot item={row.item} />
                              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
                                {row.title || 'Новая сессия'}
                              </span>
                              {age && (
                                <span
                                  className={cn(
                                    'flex-shrink-0 font-mono text-[10.5px]',
                                    row.state === 'waiting'
                                      ? 'text-warning'
                                      : row.state === 'working'
                                        ? 'text-primary'
                                        : 'text-muted-foreground',
                                  )}
                                >
                                  {age}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              aria-label="Действия с сессией"
                              onClick={(event) => {
                                const rect = event.currentTarget.getBoundingClientRect();
                                openSessionMenu(rect.left, rect.bottom + 4, row);
                              }}
                              className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui text-muted-foreground active:bg-muted"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label="Архивировать сессию"
                              onClick={() => onArchiveSession(row)}
                              className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui text-muted-foreground active:bg-destructive/15 active:text-destructive"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          {preview && (
                            <button
                              type="button"
                              onClick={() => onOpenSession(row)}
                              className={cn(
                                'block w-full truncate pb-2 pl-7 pr-3 text-left text-[11.5px]',
                                preview.kind === 'waiting'
                                  ? 'text-warning/90'
                                  : 'font-mono text-[11px] text-primary/90',
                              )}
                            >
                              {preview.kind === 'waiting' ? `↳ ${preview.text}` : preview.text}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {extraCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setExpandedProjects((prev) => ({ ...prev, [group.projectId]: true }))}
                      className="flex w-full items-center justify-between border-t border-border/60 bg-background/45 px-3 py-2 text-xs font-medium text-primary"
                    >
                      <span>Показать ещё {extraCount}</span>
                      <span className="font-mono text-[10.5px] opacity-80">всего {group.rows.length}</span>
                    </button>
                  ) : group.rows.length > MAX_VISIBLE_MOBILE_SESSIONS && isExpanded ? (
                    <button
                      type="button"
                      onClick={() => setExpandedProjects((prev) => ({ ...prev, [group.projectId]: false }))}
                      className="flex w-full items-center border-t border-border/60 bg-background/45 px-3 py-2 text-xs text-primary"
                    >
                      Свернуть до {MAX_VISIBLE_MOBILE_SESSIONS}
                    </button>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}

        {/* Bottom footer actions */}
        <div className="mt-3 flex items-center justify-between gap-2 pb-1">
          <button
            type="button"
            onClick={() => setFolderOpen(true)}
            data-home-more="all"
            className="inline-flex h-9 items-center gap-2 rounded-ui border border-primary/40 bg-accent px-3.5 text-xs font-semibold text-primary"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Все проекты</span>
            <span className="rounded bg-primary/15 px-1.5 font-mono text-[10.5px]">{hiddenProjectsCount}</span>
          </button>

          {rows.length > 0 && (
            <button
              type="button"
              onClick={onResetFeed}
              className="inline-flex h-9 items-center gap-1.5 rounded-ui border border-border bg-card/60 px-3 text-xs text-muted-foreground"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Очистить</span>
            </button>
          )}
        </div>
      </div>

      {folderOpen && (
        <HomeAllProjectsFolder
          projects={projects}
          onClose={() => setFolderOpen(false)}
          onProjectSelect={(project) => openProjectDrawer(project)}
          onToggleStarProject={onToggleStarProject}
        />
      )}

      <BoardContextMenu
        target={contextMenu}
        onClose={() => setContextMenu(null)}
        onOpenSession={onOpenSession}
        onRequestRename={(row) => setRenameTarget({ sessionId: row.sessionId, title: row.title || '' })}
        onTogglePinSession={onTogglePinSession}
        onArchiveSession={onArchiveSession}
        onNewSession={onNewSession}
        onOpenProject={openProjectDrawer}
        onTogglePinProject={onTogglePinProject}
        onExcludeProject={onToggleExcludeProject}
      />

      <RenameSessionModal
        sessionId={renameTarget?.sessionId ?? null}
        initialTitle={renameTarget?.title ?? ''}
        onClose={() => setRenameTarget(null)}
        onSubmit={onRenameSession}
      />
    </div>
  );
}

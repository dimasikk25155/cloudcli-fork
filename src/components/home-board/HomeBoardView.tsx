import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  EyeOff,
  GripVertical,
  Layers,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

import { cn } from '../../lib/utils';
import type { Project } from '../../types/app';
import ProjectIcon from '../app-icon/ProjectIcon';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';
import HomeAllProjectsFolder from '../home/HomeAllProjectsFolder';
import { isHomeJunkProject } from '../home/homeProjectsModel';
import type { RecentChatRow, RecentChatsUndo } from '../sidebar/utils/recentChats';

import {
  computeBoardCounts,
  extractSessionPreview,
  formatCompactAge,
  groupRecentRowsByProject,
  type BoardStatusFilter,
  type HomeBoardProjectGroup,
} from './homeBoardModel';
import type { BoardDensity, HomeBoardConfig } from './homeBoardStore';

const DENSITY_OPTIONS: Array<{ value: BoardDensity; label: string }> = [
  { value: 'compact', label: 'Компакт' },
  { value: 'normal', label: 'Стандарт' },
  { value: 'spacious', label: 'Просторно' },
];

const MAX_VISIBLE_SESSIONS = 4;

const DENSITY_CONTAINER_CLASS: Record<BoardDensity, string> = {
  compact: 'max-w-[1020px]',
  normal: 'max-w-[1120px]',
  spacious: 'max-w-[1240px]',
};

const DENSITY_GRID_STYLE: Record<BoardDensity, React.CSSProperties> = {
  compact: { gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 282px))', gap: '10px' },
  normal: { gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 345px))', gap: '14px' },
  spacious: { gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 390px))', gap: '16px' },
};

type OpenPopover = null | 'view' | 'excluded' | 'hidden';

export type HomeBoardViewProps = {
  projects: Project[];
  rows: RecentChatRow[];
  dismissedRows: RecentChatRow[];
  excludedProjectIds: string[];
  config: HomeBoardConfig;
  filter: BoardStatusFilter;
  query: string;
  undo: RecentChatsUndo | null;
  restoring?: boolean;
  pulseToggle?: React.ReactNode;
  onFilterChange: (filter: BoardStatusFilter) => void;
  onQueryChange: (query: string) => void;
  onDensityChange: (density: BoardDensity) => void;
  onShowPreviewChange: (show: boolean) => void;
  onTogglePinProject: (projectId: string) => void;
  onTogglePinSession: (sessionId: string) => void;
  onReorderProjects: (visibleIds: readonly string[], fromId: string, toId: string) => void;
  onReorderSessions: (projectId: string, visibleIds: readonly string[], fromId: string, toId: string) => void;
  onResetOrder: () => void;
  onOpenSession: (row: RecentChatRow) => void;
  onCloseChat: (row: RecentChatRow) => void;
  onRestoreDismissed: (sessionId: string) => void;
  onToggleExcludeProject: (projectId: string) => void;
  onResetFeed: () => void;
  onUndo: () => void;
  onProjectSelect: (project: Project) => void;
  onNewSession: (project: Project) => void;
  onToggleStarProject?: (projectId: string) => void;
  onShowSettings: () => void;
};

export default function HomeBoardView({
  projects,
  rows,
  dismissedRows,
  excludedProjectIds,
  config,
  filter,
  query,
  undo,
  restoring = false,
  pulseToggle,
  onFilterChange,
  onQueryChange,
  onDensityChange,
  onShowPreviewChange,
  onTogglePinProject,
  onTogglePinSession,
  onReorderProjects,
  onReorderSessions,
  onResetOrder,
  onOpenSession,
  onCloseChat,
  onRestoreDismissed,
  onToggleExcludeProject,
  onResetFeed,
  onUndo,
  onProjectSelect,
  onNewSession,
  onToggleStarProject,
  onShowSettings,
}: HomeBoardViewProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRootRef = useRef<HTMLDivElement | null>(null);
  const [popover, setPopover] = useState<OpenPopover>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [dragProjId, setDragProjId] = useState<string | null>(null);
  const [dragOverProjId, setDragOverProjId] = useState<string | null>(null);
  const [dragSess, setDragSess] = useState<{ projectId: string; sessionId: string } | null>(null);
  const [dragOverSessId, setDragOverSessId] = useState<string | null>(null);

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const groups = useMemo(
    () => groupRecentRowsByProject({ rows, projects, config, filter, query }),
    [rows, projects, config, filter, query],
  );
  const visibleProjectIds = useMemo(() => groups.map((g) => g.projectId), [groups]);
  const pinnedSessionSet = useMemo(() => new Set(config.pinnedSessionIds), [config.pinnedSessionIds]);
  const excludedSet = useMemo(() => new Set(excludedProjectIds), [excludedProjectIds]);

  const sortableExclusionProjects = useMemo(() => {
    return projects
      .filter((p) => !isHomeJunkProject(p))
      .sort((a, b) => {
        const ae = excludedSet.has(a.projectId) ? 0 : 1;
        const be = excludedSet.has(b.projectId) ? 0 : 1;
        if (ae !== be) return ae - be;
        return (a.displayName || '').localeCompare(b.displayName || '', undefined, { sensitivity: 'base' });
      });
  }, [projects, excludedSet]);

  const hiddenProjectsCount = useMemo(() => {
    const activeIds = new Set(groups.map((g) => g.projectId));
    return projects.filter((p) => !isHomeJunkProject(p) && !excludedSet.has(p.projectId) && !activeIds.has(p.projectId)).length;
  }, [projects, groups, excludedSet]);

  const totalShownSessions = useMemo(
    () => groups.reduce((acc, g) => acc + g.rows.length, 0),
    [groups],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.key === 'Escape' && popover) {
        setPopover(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [popover]);

  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (event: MouseEvent) => {
      if (popoverRootRef.current && !popoverRootRef.current.contains(event.target as Node)) {
        setPopover(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [popover]);

  const hasCustomOrder = config.projectOrder.length > 0 || Object.keys(config.sessionOrderByProject).length > 0;

  const togglePopover = (target: Exclude<OpenPopover, null>) => {
    setPopover((current) => (current === target ? null : target));
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-home-board>
      {/* Top toolbar */}
      <header className="glass-sheet relative z-20 flex h-12 flex-shrink-0 items-center gap-2.5 border-x-0 border-t-0 px-4">
        <div className="flex flex-shrink-0 items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-primary/35 bg-accent text-[11px] font-bold tracking-tight text-primary">
            N³
          </span>
          <span className="text-sm font-bold tracking-tight text-foreground">Neo3</span>
        </div>

        <div className="flex h-8 min-w-[170px] max-w-[260px] flex-1 items-center gap-2 rounded-md border border-border bg-input/80 px-2.5 focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/30">
          <Search className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Поиск по проектам и сессиям…"
            aria-label="Поиск по проектам и сессиям"
            className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              aria-label="Очистить поиск"
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          ) : (
            <span className="hidden rounded border border-border bg-background/70 px-1 py-0.5 font-mono text-[10px] text-muted-foreground lg:inline">
              Ctrl+K
            </span>
          )}
        </div>

        <div className="hidden flex-shrink-0 items-center gap-1 lg:flex" role="group" aria-label="Фильтр по статусу">
          <button
            type="button"
            onClick={() => onFilterChange('all')}
            className={cn(
              'h-7 rounded-md border px-2 text-xs transition-colors',
              filter === 'all'
                ? 'border-primary/40 bg-accent text-primary'
                : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            Все
          </button>
          <button
            type="button"
            onClick={() => onFilterChange(filter === 'waiting' ? 'all' : 'waiting')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors',
              filter === 'waiting'
                ? 'border-warning/50 bg-warning/15 text-warning'
                : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-warning" />
            <span>Ждут</span>
            <span className="font-mono text-[10px] opacity-90">{counts.waiting}</span>
          </button>
          <button
            type="button"
            onClick={() => onFilterChange(filter === 'working' ? 'all' : 'working')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors',
              filter === 'working'
                ? 'border-primary/40 bg-accent text-primary'
                : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-primary" />
            <span>Раб</span>
            <span className="font-mono text-[10px] opacity-90">{counts.working}</span>
          </button>
        </div>

        <div ref={popoverRootRef} className="relative ml-auto flex flex-shrink-0 items-center gap-1.5">
          {/* View customization popover */}
          <button
            type="button"
            onClick={() => togglePopover('view')}
            title="Вид доски (плотность и превью)"
            aria-label="Вид доски"
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors',
              popover === 'view'
                ? 'border-primary/40 bg-accent text-primary'
                : 'border-border bg-card/60 text-muted-foreground hover:text-foreground',
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Вид</span>
          </button>

          <button
            type="button"
            onClick={() => togglePopover('excluded')}
            title="Исключённые проекты"
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors',
              popover === 'excluded'
                ? 'border-primary/40 bg-accent text-primary'
                : 'border-border bg-card/60 text-muted-foreground hover:text-foreground',
            )}
          >
            <Ban className="h-3 w-3" />
            <span className="font-mono text-[10px] text-primary">{excludedProjectIds.length}</span>
          </button>

          <button
            type="button"
            onClick={() => togglePopover('hidden')}
            title="Скрытые сессии"
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors',
              popover === 'hidden'
                ? 'border-primary/40 bg-accent text-primary'
                : 'border-border bg-card/60 text-muted-foreground hover:text-foreground',
            )}
          >
            <EyeOff className="h-3 w-3" />
            <span className="font-mono text-[10px] text-primary">{dismissedRows.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setFolderOpen(true)}
            data-home-more="all"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-primary/40 bg-accent px-2.5 text-xs font-semibold text-primary transition-colors hover:border-primary"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Все проекты</span>
            <span className="rounded bg-primary/15 px-1 font-mono text-[10px]">{hiddenProjectsCount}</span>
          </button>

          <button
            type="button"
            onClick={onShowSettings}
            title="Настройки"
            aria-label="Настройки"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card/60 text-muted-foreground transition-colors hover:text-foreground"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          {pulseToggle}

          {/* Popovers */}
          {popover === 'view' && (
            <div
              role="dialog"
              aria-label="Настройка вида доски"
              className="absolute right-0 top-9 z-40 w-64 rounded-lg border border-border bg-popover p-3 shadow-xl"
            >
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Плотность карточек
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-md border border-border bg-background/60 p-1">
                {DENSITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onDensityChange(opt.value)}
                    className={cn(
                      'h-7 rounded text-[11.5px] transition-colors',
                      config.density === opt.value
                        ? 'bg-accent font-semibold text-primary'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                <span className="text-xs text-foreground">Превью вопроса / шага</span>
                <button
                  type="button"
                  onClick={() => onShowPreviewChange(!config.showPreview)}
                  className={cn(
                    'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                    config.showPreview
                      ? 'border-primary/40 bg-accent text-primary'
                      : 'border-border text-muted-foreground',
                  )}
                >
                  {config.showPreview ? 'Вкл' : 'Выкл'}
                </button>
              </div>
              {hasCustomOrder && (
                <button
                  type="button"
                  onClick={() => {
                    onResetOrder();
                    setPopover(null);
                  }}
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-border py-1.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" />
                  Сбросить порядок карточек
                </button>
              )}
            </div>
          )}

          {popover === 'excluded' && (
            <div
              role="dialog"
              aria-label="Исключения проектов"
              className="absolute right-0 top-9 z-40 max-h-80 w-72 overflow-y-auto rounded-lg border border-border bg-popover p-2.5 shadow-xl"
            >
              <div className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Скрывать проекты с доски
              </div>
              {sortableExclusionProjects.map((project) => {
                const isExcluded = excludedSet.has(project.projectId);
                return (
                  <button
                    key={project.projectId}
                    type="button"
                    onClick={() => onToggleExcludeProject(project.projectId)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/60"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ProjectIcon project={project} size="sm" />
                      <span className="truncate text-foreground">{project.displayName}</span>
                    </span>
                    <span className={cn('text-[10.5px] font-medium', isExcluded ? 'text-warning' : 'text-muted-foreground')}>
                      {isExcluded ? 'Исключён' : 'Виден'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {popover === 'hidden' && (
            <div
              role="dialog"
              aria-label="Скрытые сессии"
              className="absolute right-0 top-9 z-40 max-h-80 w-80 overflow-y-auto rounded-lg border border-border bg-popover p-2.5 shadow-xl"
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Скрытые с доски ({dismissedRows.length})
                </span>
              </div>
              {dismissedRows.length === 0 ? (
                <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                  Скрытых сессий нет.
                </div>
              ) : (
                dismissedRows.map((row) => (
                  <div
                    key={row.sessionId}
                    className="flex items-center gap-2 rounded-md border-b border-border/40 px-1.5 py-2 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {row.title || 'Новая сессия'}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">{row.projectName}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRestoreDismissed(row.sessionId)}
                      className="flex-shrink-0 rounded-md border border-primary/35 bg-accent px-2 py-1 text-[11px] font-medium text-primary hover:border-primary"
                    >
                      Вернуть
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </header>

      {/* Undo banner */}
      {undo && (
        <div
          role="status"
          className="flex items-center justify-center gap-3 border-b border-primary/25 bg-accent/80 px-4 py-1.5 text-xs text-foreground"
        >
          <span>
            {undo.kind === 'reset' ? 'Доска очищена — завершённые скрыты' : 'Скрыто с доски (не удалено)'}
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

      {/* Main centered board area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className={cn('mx-auto w-full', DENSITY_CONTAINER_CLASS[config.density])}>
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <h1 className="text-[15px] font-bold tracking-tight text-foreground">Командная доска</h1>
              <span className="text-xs text-muted-foreground">
                {groups.length} проектов · {totalShownSessions} открытых сессий
              </span>
            </div>
            <div className="flex items-center gap-2">
              {hasCustomOrder && (
                <button
                  type="button"
                  onClick={onResetOrder}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" />
                  Сбросить порядок
                </button>
              )}
              {rows.length > 0 && (
                <button
                  type="button"
                  onClick={onResetFeed}
                  title="Скрыть текущую ленту с доски (не удаляет чаты)"
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                >
                  <Trash2 className="h-3 w-3" />
                  Очистить
                </button>
              )}
            </div>
          </div>

          {groups.length === 0 ? (
            <div className="mx-auto mt-10 max-w-md rounded-lg border border-dashed border-border bg-card/30 px-6 py-8 text-center">
              <Sparkles className="mx-auto mb-2.5 h-5 w-5 text-primary" />
              <p className="text-sm font-semibold text-foreground">
                {query.trim() || filter !== 'all'
                  ? 'По фильтру ничего не нашлось'
                  : 'На доске пока пусто'}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {query.trim() || filter !== 'all'
                  ? 'Сбрось фильтр или поищи другое слово.'
                  : 'Открой любой проект из «Все проекты» или запусти чат через «Пульс» справа.'}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                {(query.trim() || filter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      onQueryChange('');
                      onFilterChange('all');
                    }}
                    className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-muted/60"
                  >
                    Сбросить фильтр
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFolderOpen(true)}
                  className="rounded-md border border-primary/40 bg-accent px-3 py-1.5 text-xs font-semibold text-primary hover:border-primary"
                >
                  Все проекты
                </button>
              </div>
            </div>
          ) : (
            <div
              className="grid items-start justify-center"
              style={DENSITY_GRID_STYLE[config.density]}
              data-home-board-grid={config.density}
            >
              {groups.map((group: HomeBoardProjectGroup) => {
                const isExpanded = Boolean(expandedProjects[group.projectId]);
                const visibleRows = isExpanded ? group.rows : group.rows.slice(0, MAX_VISIBLE_SESSIONS);
                const extraCount = group.rows.length - visibleRows.length;
                const isDragging = dragProjId === group.projectId;
                const isDragOver = dragOverProjId === group.projectId && dragProjId !== group.projectId;
                const cardPadding = config.density === 'compact' ? 'px-2.5 py-1.5' : config.density === 'spacious' ? 'px-3.5 py-2.5' : 'px-2.5 py-2';

                return (
                  <section
                    key={group.projectId}
                    draggable
                    data-home-board-project={group.projectId}
                    onDragStart={(event) => {
                      setDragProjId(group.projectId);
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', group.projectId);
                    }}
                    onDragOver={(event) => {
                      if (!dragProjId || dragSess) return;
                      if (dragProjId !== group.projectId) {
                        event.preventDefault();
                        setDragOverProjId(group.projectId);
                      }
                    }}
                    onDrop={(event) => {
                      if (!dragProjId || dragSess) return;
                      event.preventDefault();
                      if (dragProjId !== group.projectId) {
                        onReorderProjects(visibleProjectIds, dragProjId, group.projectId);
                      }
                      setDragProjId(null);
                      setDragOverProjId(null);
                    }}
                    onDragEnd={() => {
                      setDragProjId(null);
                      setDragOverProjId(null);
                    }}
                    className={cn(
                      'overflow-hidden rounded-md border bg-card/85 transition-colors',
                      group.pinned
                        ? 'border-primary/45 shadow-[inset_0_2px_0_hsl(var(--primary))]'
                        : group.waitingCount > 0
                          ? 'border-warning/35'
                          : group.workingCount > 0
                            ? 'border-primary/30'
                            : 'border-border',
                      isDragging && 'opacity-45',
                      isDragOver && 'border-primary ring-2 ring-primary/30',
                    )}
                  >
                    {/* Card header */}
                    <div className={cn('flex items-center gap-1.5 border-b border-border bg-muted/45', cardPadding)}>
                      <span
                        title="Перетащить блок мышкой"
                        className="inline-flex h-5 w-4 flex-shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/60 hover:bg-accent hover:text-primary active:cursor-grabbing"
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </span>
                      <button
                        type="button"
                        onClick={() => group.project && onProjectSelect(group.project)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {group.project ? (
                          <ProjectIcon project={group.project} size="sm" />
                        ) : (
                          <span className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-muted text-[10px] font-bold">
                            {group.projectName.slice(0, 2).toUpperCase()}
                          </span>
                        )}
                        <span className="truncate text-[13px] font-bold text-foreground">
                          {group.projectName}
                        </span>
                      </button>

                      <div className="flex flex-shrink-0 items-center gap-1">
                        {group.waitingCount > 0 && (
                          <span
                            title={`Ждут ответа: ${group.waitingCount}`}
                            className="inline-flex items-center gap-1 rounded border border-warning/25 bg-warning/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-warning"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                            {group.waitingCount}
                          </span>
                        )}
                        {group.workingCount > 0 && (
                          <span
                            title={`Работают: ${group.workingCount}`}
                            className="inline-flex items-center gap-1 rounded border border-primary/25 bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                            {group.workingCount}
                          </span>
                        )}
                        <span className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {group.rows.length}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onTogglePinProject(group.projectId)}
                        title={group.pinned ? 'Открепить проект' : 'Закрепить проект наверху'}
                        aria-label={group.pinned ? 'Открепить проект' : 'Закрепить проект'}
                        className={cn(
                          'inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded transition-colors',
                          group.pinned
                            ? 'bg-primary/15 text-primary'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        <Pin className="h-3 w-3" />
                      </button>

                      {group.project && (
                        <button
                          type="button"
                          onClick={() => onNewSession(group.project!)}
                          title={`Новая сессия в «${group.projectName}»`}
                          aria-label={`Новая сессия в ${group.projectName}`}
                          className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded border border-border bg-background/70 text-primary transition-colors hover:border-primary/50 hover:bg-accent"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Sessions inside project */}
                    <div>
                      {visibleRows.map((row) => {
                        const isPinnedSess = pinnedSessionSet.has(row.sessionId);
                        const preview = config.showPreview ? extractSessionPreview(row.item) : null;
                        const age = formatCompactAge(row.activityAt);
                        const isDragSessOver =
                          dragSess?.projectId === group.projectId &&
                          dragOverSessId === row.sessionId &&
                          dragSess.sessionId !== row.sessionId;
                        const isDraggingThisSess = dragSess?.sessionId === row.sessionId;

                        return (
                          <div
                            key={row.sessionId}
                            draggable
                            onDragStart={(event) => {
                              event.stopPropagation();
                              setDragSess({ projectId: group.projectId, sessionId: row.sessionId });
                              event.dataTransfer.effectAllowed = 'move';
                              event.dataTransfer.setData('text/plain', row.sessionId);
                            }}
                            onDragOver={(event) => {
                              if (dragSess && dragSess.projectId === group.projectId) {
                                event.preventDefault();
                                event.stopPropagation();
                                setDragOverSessId(row.sessionId);
                              }
                            }}
                            onDrop={(event) => {
                              if (dragSess && dragSess.projectId === group.projectId) {
                                event.preventDefault();
                                event.stopPropagation();
                                const allIds = group.rows.map((r) => r.sessionId);
                                onReorderSessions(group.projectId, allIds, dragSess.sessionId, row.sessionId);
                              }
                              setDragSess(null);
                              setDragOverSessId(null);
                            }}
                            onDragEnd={() => {
                              setDragSess(null);
                              setDragOverSessId(null);
                            }}
                            className={cn(
                              'group relative border-t border-border/55 first:border-t-0',
                              row.state === 'waiting' && 'bg-warning/[0.045] shadow-[inset_2px_0_0_hsl(var(--warning))]',
                              row.state === 'working' && 'bg-primary/[0.04] shadow-[inset_2px_0_0_hsl(var(--primary))]',
                              isDraggingThisSess && 'opacity-35',
                              isDragSessOver && 'before:absolute before:inset-x-0 before:-top-px before:h-0.5 before:bg-primary',
                            )}
                          >
                            <div
                              onClick={() => onOpenSession(row)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  onOpenSession(row);
                                }
                              }}
                              className={cn(
                                'flex cursor-pointer items-center gap-2 transition-colors hover:bg-muted/45',
                                config.density === 'compact' ? 'min-h-[30px] px-2.5 py-1' : config.density === 'spacious' ? 'min-h-[38px] px-3.5 py-2' : 'min-h-[34px] px-2.5 py-1.5',
                              )}
                            >
                              <AttentionStatusDot item={row.item} />
                              <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">
                                {row.title || 'Новая сессия'}
                              </span>
                              {age && (
                                <span
                                  className={cn(
                                    'flex-shrink-0 font-mono text-[10px]',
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
                              <div className="flex flex-shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onTogglePinSession(row.sessionId);
                                  }}
                                  title={isPinnedSess ? 'Открепить сессию' : 'Закрепить в блоке и в Пульсе'}
                                  aria-label={isPinnedSess ? 'Открепить сессию' : 'Закрепить сессию'}
                                  className={cn(
                                    'inline-flex h-5 w-5 items-center justify-center rounded transition-opacity',
                                    isPinnedSess
                                      ? 'text-primary opacity-100'
                                      : 'text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100',
                                  )}
                                >
                                  <Pin className="h-2.5 w-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onCloseChat(row);
                                  }}
                                  title="Скрыть с доски (не удаляет)"
                                  aria-label="Скрыть с доски"
                                  className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            {preview && (
                              <div
                                onClick={() => onOpenSession(row)}
                                className={cn(
                                  'cursor-pointer truncate pb-1.5 pl-6 pr-3 text-[11.2px]',
                                  preview.kind === 'waiting'
                                    ? 'text-warning/90'
                                    : 'font-mono text-[10.8px] text-primary/90',
                                )}
                              >
                                {preview.kind === 'waiting' ? `↳ ${preview.text}` : preview.text}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {extraCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => setExpandedProjects((prev) => ({ ...prev, [group.projectId]: true }))}
                        className="flex w-full items-center justify-between border-t border-border/60 bg-background/45 px-3 py-1.5 text-[11px] font-medium text-primary hover:bg-accent/50"
                      >
                        <span>Показать ещё {extraCount}</span>
                        <span className="font-mono text-[10px] opacity-80">всего {group.rows.length}</span>
                      </button>
                    ) : group.rows.length > MAX_VISIBLE_SESSIONS && isExpanded ? (
                      <button
                        type="button"
                        onClick={() => setExpandedProjects((prev) => ({ ...prev, [group.projectId]: false }))}
                        className="flex w-full items-center border-t border-border/60 bg-background/45 px-3 py-1.5 text-[11px] text-primary hover:bg-accent/50"
                      >
                        Свернуть до {MAX_VISIBLE_SESSIONS}
                      </button>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {folderOpen && (
        <HomeAllProjectsFolder
          projects={projects}
          onClose={() => setFolderOpen(false)}
          onProjectSelect={(project) => onProjectSelect(project)}
          onToggleStarProject={onToggleStarProject}
        />
      )}
    </div>
  );
}

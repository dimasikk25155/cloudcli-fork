import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Ban,
  GripVertical,
  Layers,
  LayoutGrid,
  Move,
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
import type { ArchivedSessionListItem } from '../sidebar/types/types';
import type { RecentChatRow, RecentChatsUndo } from '../sidebar/utils/recentChats';

import BoardContextMenu, { type BoardContextMenuTarget } from './BoardContextMenu';
import RenameSessionModal from './RenameSessionModal';
import {
  computeBoardCounts,
  computeDefaultCardRects,
  extractSessionPreview,
  findFreeCardRect,
  formatCompactAge,
  groupRecentRowsByProject,
  type BoardStatusFilter,
  type HomeBoardProjectGroup,
} from './homeBoardModel';
import {
  clampCardRect,
  type BoardDensity,
  type BoardLayoutMode,
  type CardRect,
  type HomeBoardConfig,
} from './homeBoardStore';
import type { HomeBoardLayoutUndo } from './useHomeBoardConfig';

const DENSITY_OPTIONS: Array<{ value: BoardDensity; label: string }> = [
  { value: 'compact', label: 'Компакт' },
  { value: 'normal', label: 'Стандарт' },
  { value: 'spacious', label: 'Просторно' },
];

const LAYOUT_OPTIONS: Array<{ value: BoardLayoutMode; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'freeform', label: 'Свободный стол', icon: Move },
  { value: 'grid', label: 'Сетка', icon: LayoutGrid },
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

type OpenPopover = null | 'view' | 'excluded' | 'archived';

type ActiveCardDrag = {
  projectId: string;
  mode: 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  startRect: CardRect;
  currentRect: CardRect;
  moved: boolean;
};

export type HomeBoardViewProps = {
  projects: Project[];
  rows: RecentChatRow[];
  dismissedRows: RecentChatRow[];
  archivedSessions?: ArchivedSessionListItem[];
  archivedSessionsLoading?: boolean;
  excludedProjectIds: string[];
  config: HomeBoardConfig;
  filter: BoardStatusFilter;
  query: string;
  undo: RecentChatsUndo | null;
  layoutUndo?: HomeBoardLayoutUndo | null;
  restoring?: boolean;
  onFilterChange: (filter: BoardStatusFilter) => void;
  onQueryChange: (query: string) => void;
  onDensityChange: (density: BoardDensity) => void;
  onShowPreviewChange: (show: boolean) => void;
  onLayoutModeChange: (mode: BoardLayoutMode) => void;
  onCardRectChange: (projectId: string, rect: CardRect, baselineRects?: Record<string, CardRect>) => void;
  onResetCardRect: (projectId: string) => void;
  onBringCardToFront: (projectId: string) => void;
  onResetAllLayout: () => void;
  onUndoLayoutReset?: () => void;
  onTogglePinProject: (projectId: string) => void;
  onTogglePinSession: (sessionId: string) => void;
  onReorderProjects: (visibleIds: readonly string[], fromId: string, toId: string) => void;
  onReorderSessions: (projectId: string, visibleIds: readonly string[], fromId: string, toId: string) => void;
  onResetOrder: () => void;
  onOpenSession: (row: RecentChatRow) => void;
  onCloseChat: (row: RecentChatRow) => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onArchiveSession: (row: RecentChatRow) => void | Promise<void>;
  onRestoreArchivedSession?: (sessionId: string) => void | Promise<void>;
  onOpenArchivedSession?: (session: ArchivedSessionListItem) => void;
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
  archivedSessions = [],
  archivedSessionsLoading = false,
  excludedProjectIds,
  config,
  filter,
  query,
  undo,
  layoutUndo = null,
  restoring = false,
  onFilterChange,
  onQueryChange,
  onDensityChange,
  onShowPreviewChange,
  onLayoutModeChange,
  onCardRectChange,
  onResetCardRect,
  onBringCardToFront,
  onResetAllLayout,
  onUndoLayoutReset,
  onTogglePinProject,
  onTogglePinSession,
  onReorderProjects,
  onReorderSessions,
  onResetOrder,
  onOpenSession,
  onCloseChat,
  onRenameSession,
  onArchiveSession,
  onRestoreArchivedSession,
  onOpenArchivedSession,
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
  const scrollHostRef = useRef<HTMLDivElement | null>(null);
  const activeDragRef = useRef<ActiveCardDrag | null>(null);
  const suppressClickUntilRef = useRef(0);

  const [popover, setPopover] = useState<OpenPopover>(null);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [confirmResetLayout, setConfirmResetLayout] = useState(false);
  const confirmResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [canvasWidth, setCanvasWidth] = useState(1080);
  const [activeDrag, setActiveDrag] = useState<ActiveCardDrag | null>(null);
  const [contextMenu, setContextMenu] = useState<BoardContextMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; title: string } | null>(null);

  // HTML5 drag state for grid mode & session reordering
  const [dragProjId, setDragProjId] = useState<string | null>(null);
  const [dragOverProjId, setDragOverProjId] = useState<string | null>(null);
  const [dragSess, setDragSess] = useState<{ projectId: string; sessionId: string } | null>(null);
  const [dragOverSessId, setDragOverSessId] = useState<string | null>(null);

  const isFreeform = config.layoutMode === 'freeform';

  const counts = useMemo(() => computeBoardCounts(rows), [rows]);
  const groups = useMemo(
    () => groupRecentRowsByProject({ rows, projects, config, filter, query }),
    [rows, projects, config, filter, query],
  );
  const visibleProjectIds = useMemo(() => groups.map((g) => g.projectId), [groups]);
  const pinnedSessionSet = useMemo(() => new Set(config.pinnedSessionIds), [config.pinnedSessionIds]);
  const excludedSet = useMemo(() => new Set(excludedProjectIds), [excludedProjectIds]);

  const defaultRects = useMemo(
    () => computeDefaultCardRects(groups, canvasWidth, config.density),
    [groups, canvasWidth, config.density],
  );

  const resolvedRects = useMemo(() => {
    const out: Record<string, CardRect> = {};
    const hasSavedRects = Object.keys(config.cardRects).length > 0;
    const occupied: CardRect[] = [];

    // First place every card that already has a persisted desktop coordinate —
    // preserving exact positions across monitors of different widths without
    // collapsing columns on top of each other.
    for (const group of groups) {
      const stored = config.cardRects[group.projectId];
      if (!stored) continue;
      const fallback = defaultRects[group.projectId] ?? { x: 0, y: 0, w: 328, h: 220 };
      const clamped = clampCardRect(stored, fallback);
      out[group.projectId] = clamped;
      occupied.push(clamped);
    }

    // Place any newly appeared (unsaved) projects without overlapping saved cards.
    for (const group of groups) {
      if (group.projectId in out) continue;
      const fallback = defaultRects[group.projectId] ?? { x: 0, y: 0, w: 328, h: 220 };
      const placed = hasSavedRects
        ? findFreeCardRect(occupied, { w: fallback.w, h: fallback.h }, canvasWidth, config.density)
        : fallback;
      out[group.projectId] = placed;
      occupied.push(placed);
    }

    if (activeDrag && activeDrag.projectId in out) {
      out[activeDrag.projectId] = activeDrag.currentRect;
    }
    return out;
  }, [groups, activeDrag, config.cardRects, config.density, defaultRects, canvasWidth]);

  const resolvedRectsRef = useRef<Record<string, CardRect>>(resolvedRects);
  resolvedRectsRef.current = resolvedRects;

  const freeformBounds = useMemo(() => {
    let maxRight = canvasWidth;
    let maxBottom = 480;
    for (const group of groups) {
      const rect = resolvedRects[group.projectId];
      if (!rect) continue;
      const rightEdge = rect.x + rect.w;
      maxRight = Math.max(maxRight, rightEdge > canvasWidth ? rightEdge + 16 : rightEdge);
      maxBottom = Math.max(maxBottom, rect.y + rect.h + 48);
    }
    return { minWidth: maxRight, minHeight: maxBottom };
  }, [canvasWidth, groups, resolvedRects]);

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

  // Track available visible width (outside horizontal px-5 padding) for responsive freeform fitting
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const node = scrollHostRef.current;
    if (!node) return undefined;
    const update = () => {
      const next = Math.max(320, Math.floor(node.clientWidth - 40));
      if (next > 0) setCanvasWidth(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isFreeform]);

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

  // Pointer drag / resize lifecycle for freeform cards
  const startCardInteraction = useCallback((
    event: React.PointerEvent,
    projectId: string,
    mode: 'move' | 'resize',
    startRect: CardRect,
  ) => {
    if (event.button !== 0) return;
    if (mode === 'move') {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-card-action]') || target?.closest('[data-card-resize-handle]')) {
        return;
      }
    } else {
      event.preventDefault();
      event.stopPropagation();
    }

    onBringCardToFront(projectId);

    const drag: ActiveCardDrag = {
      projectId,
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect,
      currentRect: startRect,
      moved: false,
    };
    activeDragRef.current = drag;
    setActiveDrag(drag);

    document.body.style.cursor = mode === 'resize' ? 'nwse-resize' : 'grabbing';
    document.body.style.userSelect = 'none';

    const onPointerMove = (moveEvent: PointerEvent) => {
      const current = activeDragRef.current;
      if (!current) return;
      const dx = moveEvent.clientX - current.startClientX;
      const dy = moveEvent.clientY - current.startClientY;
      if (!current.moved && Math.hypot(dx, dy) < 4) return;

      const nextRect = current.mode === 'move'
        ? clampCardRect({
            x: current.startRect.x + dx,
            y: current.startRect.y + dy,
            w: current.startRect.w,
            h: current.startRect.h,
          }, current.startRect)
        : clampCardRect({
            x: current.startRect.x,
            y: current.startRect.y,
            w: current.startRect.w + dx,
            h: current.startRect.h + dy,
          }, current.startRect);

      const updated: ActiveCardDrag = { ...current, currentRect: nextRect, moved: true };
      activeDragRef.current = updated;
      setActiveDrag(updated);
    };

    const finish = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      const finished = activeDragRef.current;
      activeDragRef.current = null;
      setActiveDrag(null);
      if (finished?.moved) {
        suppressClickUntilRef.current = Date.now() + 150;
        onCardRectChange(finished.projectId, finished.currentRect, resolvedRectsRef.current);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, [onBringCardToFront, onCardRectChange]);

  const hasCustomOrder = config.projectOrder.length > 0 || Object.keys(config.sessionOrderByProject).length > 0;
  const hasCustomLayout = hasCustomOrder || Object.keys(config.cardRects).length > 0;

  const togglePopover = (target: Exclude<OpenPopover, null>) => {
    setConfirmResetLayout(false);
    setPopover((current) => (current === target ? null : target));
  };

  useEffect(() => {
    if (popover !== 'view' && confirmResetLayout) {
      setConfirmResetLayout(false);
    }
    if (popover !== 'archived' && archiveQuery) {
      setArchiveQuery('');
    }
  }, [popover, confirmResetLayout, archiveQuery]);

  const filteredArchivedSessions = useMemo(() => {
    const q = archiveQuery.trim().toLowerCase();
    const list = q
      ? archivedSessions.filter(
          (session) =>
            session.sessionTitle.toLowerCase().includes(q) ||
            session.projectDisplayName.toLowerCase().includes(q),
        )
      : archivedSessions;
    return list.slice(0, 60);
  }, [archiveQuery, archivedSessions]);

  useEffect(() => () => {
    if (confirmResetTimerRef.current !== null) {
      clearTimeout(confirmResetTimerRef.current);
    }
  }, []);

  const handleGuardedResetLayout = () => {
    if (!confirmResetLayout) {
      setConfirmResetLayout(true);
      if (confirmResetTimerRef.current !== null) clearTimeout(confirmResetTimerRef.current);
      confirmResetTimerRef.current = setTimeout(() => {
        setConfirmResetLayout(false);
      }, 4000);
      return;
    }
    if (confirmResetTimerRef.current !== null) {
      clearTimeout(confirmResetTimerRef.current);
      confirmResetTimerRef.current = null;
    }
    setConfirmResetLayout(false);
    onResetAllLayout();
    setPopover(null);
  };

  const openProjectContextMenu = (event: React.MouseEvent, group: HomeBoardProjectGroup) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      kind: 'project',
      x: event.clientX,
      y: event.clientY,
      projectId: group.projectId,
      projectName: group.projectName,
      project: group.project,
      pinned: group.pinned,
      hasCustomRect: Boolean(config.cardRects[group.projectId]),
    });
  };

  const openSessionContextMenu = (event: React.MouseEvent, row: RecentChatRow, pinned: boolean) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      kind: 'session',
      x: event.clientX,
      y: event.clientY,
      row,
      pinned,
    });
  };

  const renderProjectCard = (group: HomeBoardProjectGroup) => {
    const isExpanded = Boolean(expandedProjects[group.projectId]);
    const visibleRows = isFreeform || isExpanded ? group.rows : group.rows.slice(0, MAX_VISIBLE_SESSIONS);
    const extraCount = isFreeform ? 0 : group.rows.length - visibleRows.length;
    const isDragging = !isFreeform && dragProjId === group.projectId;
    const isDragOver = !isFreeform && dragOverProjId === group.projectId && dragProjId !== group.projectId;
    const isActiveFreeformDrag = isFreeform && activeDrag?.projectId === group.projectId;
    const cardPadding = config.density === 'compact' ? 'px-2.5 py-1.5' : config.density === 'spacious' ? 'px-3.5 py-2.5' : 'px-2.5 py-2';
    const rect = isFreeform ? resolvedRects[group.projectId] : undefined;
    const zIndex = isFreeform
      ? (isActiveFreeformDrag ? 50 : 1 + Math.max(0, config.cardZOrder.indexOf(group.projectId) + 1))
      : undefined;

    return (
      <section
        key={group.projectId}
        draggable={!isFreeform}
        data-home-board-project={group.projectId}
        onMouseDown={isFreeform ? () => onBringCardToFront(group.projectId) : undefined}
        onDragStart={!isFreeform ? (event) => {
          setDragProjId(group.projectId);
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', group.projectId);
        } : undefined}
        onDragOver={!isFreeform ? (event) => {
          if (!dragProjId || dragSess) return;
          if (dragProjId !== group.projectId) {
            event.preventDefault();
            setDragOverProjId(group.projectId);
          }
        } : undefined}
        onDrop={!isFreeform ? (event) => {
          if (!dragProjId || dragSess) return;
          event.preventDefault();
          if (dragProjId !== group.projectId) {
            onReorderProjects(visibleProjectIds, dragProjId, group.projectId);
          }
          setDragProjId(null);
          setDragOverProjId(null);
        } : undefined}
        onDragEnd={!isFreeform ? () => {
          setDragProjId(null);
          setDragOverProjId(null);
        } : undefined}
        style={isFreeform && rect ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex } : undefined}
        className={cn(
          'glass-surface overflow-hidden rounded-ui-lg border transition-colors',
          isFreeform && 'absolute flex flex-col shadow-lg',
          isActiveFreeformDrag && 'ring-2 ring-primary/45 shadow-2xl',
          group.pinned
            ? 'border-primary/45 shadow-[inset_0_2px_0_hsl(var(--primary))]'
            : group.waitingCount > 0
              ? 'border-warning/40'
              : group.workingCount > 0
                ? 'border-primary/35'
                : 'border-border',
          isDragging && 'opacity-45',
          isDragOver && 'border-primary ring-2 ring-primary/30',
        )}
      >
        {/* Card header */}
        <div
          onPointerDown={isFreeform && rect ? (event) => startCardInteraction(event, group.projectId, 'move', rect) : undefined}
          onContextMenu={(event) => openProjectContextMenu(event, group)}
          className={cn(
            'flex flex-shrink-0 items-center gap-1.5 border-b border-border/70 bg-muted/40',
            isFreeform && 'cursor-grab select-none active:cursor-grabbing',
            cardPadding,
          )}
        >
          <span
            title="Перетащить блок мышкой"
            className="inline-flex h-5 w-4 flex-shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/60 hover:bg-accent hover:text-primary active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
          <button
            type="button"
            onClick={() => {
              if (Date.now() < suppressClickUntilRef.current) return;
              if (group.project) onProjectSelect(group.project);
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

          {group.project && (
            <button
              type="button"
              data-card-action="new"
              onClick={(event) => {
                event.stopPropagation();
                onNewSession(group.project!);
              }}
              title={`Новая сессия в «${group.projectName}»`}
              aria-label={`Новая сессия в ${group.projectName}`}
              className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded border border-border bg-background/70 text-primary transition-colors hover:border-primary/50 hover:bg-accent"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Sessions inside project */}
        <div className={cn(isFreeform && 'min-h-0 flex-1 overflow-y-auto')}>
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
                onContextMenu={(event) => openSessionContextMenu(event, row, isPinnedSess)}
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
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onArchiveSession(row);
                    }}
                    title="В архив (уберёт с рабочего стола и из проекта)"
                    aria-label="Архивировать сессию"
                    className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100 focus:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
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

        {!isFreeform && extraCount > 0 ? (
          <button
            type="button"
            onClick={() => setExpandedProjects((prev) => ({ ...prev, [group.projectId]: true }))}
            className="flex w-full items-center justify-between border-t border-border/60 bg-background/45 px-3 py-1.5 text-[11px] font-medium text-primary hover:bg-accent/50"
          >
            <span>Показать ещё {extraCount}</span>
            <span className="font-mono text-[10px] opacity-80">всего {group.rows.length}</span>
          </button>
        ) : !isFreeform && group.rows.length > MAX_VISIBLE_SESSIONS && isExpanded ? (
          <button
            type="button"
            onClick={() => setExpandedProjects((prev) => ({ ...prev, [group.projectId]: false }))}
            className="flex w-full items-center border-t border-border/60 bg-background/45 px-3 py-1.5 text-[11px] text-primary hover:bg-accent/50"
          >
            Свернуть до {MAX_VISIBLE_SESSIONS}
          </button>
        ) : null}

        {isFreeform && rect && (
          <div
            data-card-resize-handle={group.projectId}
            title="Потяни, чтобы изменить размер блока"
            onPointerDown={(event) => startCardInteraction(event, group.projectId, 'resize', rect)}
            className="group/rz absolute bottom-0 right-0 z-10 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-1 text-muted-foreground/45 hover:text-primary"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M9 1L1 9M9 5L5 9M9 8.5L8.5 9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
            </svg>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-home-board>
      {/* Top toolbar */}
      <header className="glass-sheet relative z-20 flex h-12 flex-shrink-0 items-center gap-2.5 border-x-0 border-t-0 px-4">
        <div className="flex h-8 min-w-[170px] max-w-[260px] flex-1 items-center gap-2 rounded-ui border border-border bg-input/80 px-2.5 focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/30">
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
            title="Вид рабочего стола (раскладка, плотность и превью)"
            aria-label="Вид рабочего стола"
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
            data-board-archive-button
            onClick={() => togglePopover('archived')}
            title="Архив сессий"
            aria-label="Архив сессий"
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors',
              popover === 'archived'
                ? 'border-primary/40 bg-accent text-primary'
                : 'border-border bg-card/60 text-muted-foreground hover:text-foreground',
            )}
          >
            <Archive className="h-3 w-3" />
            <span className="hidden xl:inline">Архив</span>
            <span className="font-mono text-[10px] text-primary">{archivedSessions.length}</span>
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

          {/* Popovers */}
          {popover === 'view' && (
            <div
              role="dialog"
              aria-label="Настройка вида рабочего стола"
              className="absolute right-0 top-9 z-40 w-64 rounded-lg border border-border bg-popover p-3 shadow-xl"
            >
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Раскладка
              </div>
              <div className="mb-3 grid grid-cols-2 gap-1 rounded-md border border-border bg-background/60 p-1">
                {LAYOUT_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onLayoutModeChange(opt.value)}
                      className={cn(
                        'inline-flex h-7 items-center justify-center gap-1 rounded text-[11px] transition-colors',
                        config.layoutMode === opt.value
                          ? 'bg-accent font-semibold text-primary'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Icon className="h-3 w-3" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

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
              {hasCustomLayout && (
                <button
                  type="button"
                  data-reset-layout-button
                  onClick={handleGuardedResetLayout}
                  className={cn(
                    'mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border py-1.5 text-xs transition-colors',
                    confirmResetLayout
                      ? 'border-warning/60 bg-warning/15 font-semibold text-warning'
                      : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  <RotateCcw className="h-3 w-3" />
                  {confirmResetLayout ? 'Точно сбросить расстановку?' : 'Сбросить расстановку'}
                </button>
              )}
              {!isFreeform && hasCustomOrder && !hasCustomLayout && (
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
                Скрывать проекты с рабочего стола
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

          {popover === 'archived' && (
            <div
              role="dialog"
              aria-label="Архив сессий"
              data-board-archive-popover
              className="absolute right-0 top-9 z-40 max-h-96 w-80 overflow-y-auto rounded-lg border border-border bg-popover p-2.5 shadow-xl"
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Архив ({archivedSessions.length})
                </span>
              </div>
              {archivedSessions.length > 5 && (
                <div className="mb-2 flex h-7 items-center gap-1.5 rounded-md border border-border bg-input/70 px-2">
                  <Search className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
                  <input
                    type="text"
                    value={archiveQuery}
                    onChange={(event) => setArchiveQuery(event.target.value)}
                    placeholder="Поиск в архиве…"
                    aria-label="Поиск в архиве"
                    className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  {archiveQuery && (
                    <button
                      type="button"
                      onClick={() => setArchiveQuery('')}
                      aria-label="Очистить поиск в архиве"
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
              {archivedSessionsLoading && archivedSessions.length === 0 ? (
                <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                  Загружаю архив…
                </div>
              ) : filteredArchivedSessions.length === 0 ? (
                <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                  {archiveQuery.trim() ? 'В архиве ничего не нашлось.' : 'В архиве пока пусто.'}
                </div>
              ) : (
                filteredArchivedSessions.map((session) => (
                  <div
                    key={session.sessionId}
                    className="flex items-center gap-2 rounded-md border-b border-border/40 px-1.5 py-2 last:border-b-0"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onOpenArchivedSession?.(session);
                        setPopover(null);
                      }}
                      className="min-w-0 flex-1 text-left transition-colors hover:text-primary"
                    >
                      <div className="truncate text-xs font-medium text-foreground">
                        {session.sessionTitle || 'Новая сессия'}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {session.projectDisplayName}
                      </div>
                    </button>
                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => { void onRestoreArchivedSession?.(session.sessionId); }}
                      className="flex-shrink-0 rounded-md border border-primary/35 bg-accent px-2 py-1 text-[11px] font-medium text-primary hover:border-primary disabled:opacity-50"
                    >
                      Вернуть
                    </button>
                  </div>
                ))
              )}
              {dismissedRows.length > 0 && (
                <div className="mt-2 border-t border-border/60 pt-2">
                  <div className="mb-1 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Скрытые ранее ({dismissedRows.length})
                  </div>
                  {dismissedRows.map((row) => (
                    <div
                      key={row.sessionId}
                      className="flex items-center gap-2 rounded-md border-b border-border/40 px-1.5 py-1.5 last:border-b-0"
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
                        className="flex-shrink-0 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted/60"
                      >
                        Вернуть
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Layout reset undo banner */}
      {layoutUndo && onUndoLayoutReset && (
        <div
          role="status"
          data-layout-undo-banner
          className="flex items-center justify-center gap-3 border-b border-warning/30 bg-warning/10 px-4 py-1.5 text-xs text-foreground"
        >
          <span>Расстановка рабочего стола сброшена</span>
          <button
            type="button"
            onClick={onUndoLayoutReset}
            className="font-semibold text-primary underline underline-offset-2"
          >
            Вернуть расстановку
          </button>
        </div>
      )}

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
                ? 'Чат в архиве (убран с рабочего стола и из проектов)'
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

      {/* Main board area */}
      <div
        ref={scrollHostRef}
        className={cn('min-h-0 flex-1 px-5 py-5', isFreeform ? 'overflow-auto' : 'overflow-y-auto')}
      >
        <div
          className={cn('mx-auto w-full', !isFreeform && DENSITY_CONTAINER_CLASS[config.density])}
        >
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <h1 className="text-[15px] font-bold tracking-tight text-foreground">Рабочий стол</h1>
              <span className="text-xs text-muted-foreground">
                {groups.length} проектов · {totalShownSessions} открытых сессий
                {isFreeform && ' · ПКМ для меню'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {rows.length > 0 && (
                <button
                  type="button"
                  onClick={onResetFeed}
                  title="Скрыть текущую ленту с рабочего стола (не удаляет чаты)"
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
                  : 'На рабочем столе пока пусто'}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {query.trim() || filter !== 'all'
                  ? 'Сбрось фильтр или поищи другое слово.'
                  : 'Открой любой проект из «Все проекты» и начни новый чат.'}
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
          ) : isFreeform ? (
            <div
              className="relative"
              style={{ minWidth: freeformBounds.minWidth, minHeight: freeformBounds.minHeight }}
              data-home-board-freeform={config.density}
            >
              {groups.map((group) => renderProjectCard(group))}
            </div>
          ) : (
            <div
              className="grid items-start justify-center"
              style={DENSITY_GRID_STYLE[config.density]}
              data-home-board-grid={config.density}
            >
              {groups.map((group) => renderProjectCard(group))}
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

      <BoardContextMenu
        target={contextMenu}
        onClose={() => setContextMenu(null)}
        onOpenSession={onOpenSession}
        onRequestRename={(row) => setRenameTarget({ sessionId: row.sessionId, title: row.title || '' })}
        onTogglePinSession={onTogglePinSession}
        onArchiveSession={onArchiveSession}
        onNewSession={onNewSession}
        onOpenProject={onProjectSelect}
        onTogglePinProject={onTogglePinProject}
        onResetCardRect={onResetCardRect}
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

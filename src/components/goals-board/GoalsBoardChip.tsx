import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Target } from 'lucide-react';

import GoalsBoardPanel from './GoalsBoardPanel';
import { summarizeForChip } from './goalsBoardModel';
import { goalsBoardStore, useGoalsBoard } from './useGoalsBoard';

const PANEL_WIDTH = 400;

type GoalsBoardChipProps = {
  currentProject?: { projectId: string; name: string } | null;
  currentSession?: { id: string; title: string } | null;
};

/**
 * «Доска целей» в шапке, рядом с «Где мой код»: значок с числом задач, на
 * широком экране — ещё и первая задача открытого проекта. Тап — доска целиком.
 */
export default function GoalsBoardChip({ currentProject, currentSession }: GoalsBoardChipProps) {
  const { enabled, board } = useGoalsBoard();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Окно рисуется в body: шапка — лист стекла, размытие сдвигает `position: fixed` внутри неё.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      setPanelStyle({ position: 'fixed', top: rect.bottom + 6, left, width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!enabled) return null;

  const summary = summarizeForChip(board, currentProject?.projectId);
  const label = summary.total === 0 ? 'Цели' : summary.headline ?? 'Цели';
  const title = summary.total === 0
    ? 'Доска целей: пусто — добавить задачу'
    : `Доска целей: ${summary.total}${summary.inProject ? `, в этом проекте ${summary.inProject}` : ''}`;

  return (
    <div className="relative flex-shrink-0" data-goals-chip>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={title}
        aria-label={title}
        aria-expanded={open}
        className="relative flex h-8 w-8 items-center justify-center rounded-lg border-sky-500/40 text-sky-700 transition-colors hover:bg-sky-500/10 dark:text-sky-300 sm:h-7 sm:w-auto sm:max-w-36 sm:gap-1.5 sm:rounded-full sm:border sm:px-2 sm:text-xs sm:font-medium lg:max-w-72"
      >
        <Target className="h-4 w-4 flex-shrink-0 sm:h-3.5 sm:w-3.5" strokeWidth={2.2} />
        {summary.total > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-sky-500 px-1 text-center text-[10px] font-semibold leading-4 text-white sm:static sm:min-w-0 sm:bg-sky-500/15 sm:text-sky-700 dark:sm:text-sky-300">
            {summary.total > 99 ? '99+' : summary.total}
          </span>
        )}
        <span className="hidden min-w-0 truncate sm:inline">{label}</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={panelStyle}
            role="dialog"
            aria-label="Доска целей"
            className="z-50 max-h-[75vh] overflow-y-auto rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
          >
            <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
              <Target className="h-3.5 w-3.5 flex-shrink-0 text-sky-500" />
              <span className="flex-1 text-sm font-medium">Доска целей</span>
              <span className="text-xs tabular-nums text-muted-foreground">{summary.total}</span>
            </div>
            <GoalsBoardPanel
              board={board}
              actions={goalsBoardStore}
              currentProject={currentProject}
              currentSession={currentSession}
              onOpenChat={(sessionId) => {
                setOpen(false);
                navigate(`/session/${encodeURIComponent(sessionId)}`);
              }}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}

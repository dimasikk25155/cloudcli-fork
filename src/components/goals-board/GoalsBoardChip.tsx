import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, Pin, PinOff, Target, X } from 'lucide-react';

import GoalsBoardPanel from './GoalsBoardPanel';
import {
  dockAfterChipClick,
  GOALS_DOCK_KEY,
  GOALS_DOCK_MIN_WIDTH,
  parseGoalsDock,
  summarizeForChip,
  type GoalsDock,
} from './goalsBoardModel';
import { goalsBoardStore, useGoalsBoard } from './useGoalsBoard';

const POPOVER_WIDTH = 400;
const DOCK_WIDTH = 360;

type GoalsBoardChipProps = {
  currentProject?: { projectId: string; name: string } | null;
  currentSession?: { id: string; title: string } | null;
};

function readDock(): GoalsDock {
  try {
    return parseGoalsDock(window.localStorage.getItem(GOALS_DOCK_KEY));
  } catch {
    return 'off';
  }
}

function useWideScreen(): boolean {
  const query = `(min-width: ${GOALS_DOCK_MIN_WIDTH}px)`;
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches === true);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return undefined;
    const onChange = () => setWide(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [query]);
  return wide;
}

/**
 * «Доска целей» в шапке, рядом с «Где мой код»: значок с числом задач, на
 * широком экране — ещё и первая задача открытого проекта. Тап — доска
 * окошком. Булавка закрепляет доску: она всегда висит справа под шапкой
 * (на этом устройстве), её можно свернуть в строку и развернуть обратно.
 */
export default function GoalsBoardChip({ currentProject, currentSession }: GoalsBoardChipProps) {
  const { enabled, board } = useGoalsBoard();
  const navigate = useNavigate();
  const wide = useWideScreen();
  const [open, setOpen] = useState(false);
  const [dockState, setDockState] = useState<GoalsDock>(readDock);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // На телефоне закреп не рисуем — доска закрыла бы чат; выбор при этом не теряется.
  const dock: GoalsDock = wide ? dockState : 'off';
  const docked = dock !== 'off';
  const shown = docked || open;

  const setDock = useCallback((next: GoalsDock) => {
    setDockState(next);
    setOpen(false);
    try {
      window.localStorage.setItem(GOALS_DOCK_KEY, next);
    } catch {
      // Приватный режим: закреп живёт до перезагрузки.
    }
  }, []);

  // Окно рисуется в body: шапка — лист стекла, размытие сдвигает `position: fixed` внутри неё.
  // Прижато к правому краю значка, сразу под шапкой; следует за ним при смене ширины.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    const place = () => {
      const button = buttonRef.current;
      const rect = button?.getBoundingClientRect();
      if (!button || !rect) return;
      const header = button.closest('.pwa-header-safe')?.getBoundingClientRect();
      const width = Math.min(docked ? DOCK_WIDTH : POPOVER_WIDTH, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const top = (header ? header.bottom : rect.bottom) + 6;
      setPanelStyle({ position: 'fixed', top, left, width, maxHeight: `calc(100vh - ${Math.round(top) + 120}px)` });
    };
    place();
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    const header = buttonRef.current?.closest('.pwa-header-safe');
    if (observer && header) observer.observe(header);
    return () => {
      window.removeEventListener('resize', place);
      observer?.disconnect();
    };
  }, [shown, docked]);

  // Окошко закрывается кликом мимо и Esc; закреплённая доска — только своими кнопками.
  useEffect(() => {
    if (!open || docked) return undefined;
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
  }, [open, docked]);

  if (!enabled) return null;

  const summary = summarizeForChip(board, currentProject?.projectId);
  const label = summary.total === 0 ? 'Цели' : summary.headline ?? 'Цели';
  const title = summary.total === 0
    ? 'Доска целей: пусто — добавить задачу'
    : `Доска целей: ${summary.total}${summary.inProject ? `, в этом проекте ${summary.inProject}` : ''}`;
  const collapsed = dock === 'collapsed';

  const onChipClick = () => {
    if (docked) setDock(dockAfterChipClick(dock));
    else setOpen((value) => !value);
  };

  const headerButton = 'flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground';

  return (
    <div className="relative flex-shrink-0" data-goals-chip>
      <button
        ref={buttonRef}
        type="button"
        onClick={onChipClick}
        title={docked ? (collapsed ? 'Развернуть доску' : 'Свернуть доску') : title}
        aria-label={title}
        aria-expanded={shown && !collapsed}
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

      {shown &&
        createPortal(
          <div
            ref={panelRef}
            style={panelStyle}
            role={docked ? 'complementary' : 'dialog'}
            aria-label="Доска целей"
            data-goals-dock={dock}
            // Закреплённая лежит под окнами и меню (z-30), окошко — поверх всего (z-50).
            className={`${docked ? 'z-30' : 'z-50'} flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg`}
          >
            <div className={`flex flex-shrink-0 items-center gap-1.5 px-3 py-1.5 ${collapsed ? '' : 'border-b border-border/60'}`}>
              <Target className="h-3.5 w-3.5 flex-shrink-0 text-sky-500" />
              <button
                type="button"
                onClick={() => collapsed && setDock('open')}
                className="min-w-0 flex-1 truncate text-left text-sm font-medium"
                tabIndex={collapsed ? 0 : -1}
              >
                Доска целей
                {collapsed && summary.headline && <span className="font-normal text-muted-foreground"> · {summary.headline}</span>}
              </button>
              <span className="text-xs tabular-nums text-muted-foreground">{summary.total}</span>
              {docked && (
                <button
                  type="button"
                  onClick={() => setDock(collapsed ? 'open' : 'collapsed')}
                  title={collapsed ? 'Развернуть' : 'Свернуть'}
                  aria-label={collapsed ? 'Развернуть доску' : 'Свернуть доску'}
                  className={headerButton}
                >
                  {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                </button>
              )}
              {wide && (
                <button
                  type="button"
                  onClick={() => setDock(docked ? 'off' : 'open')}
                  title={docked ? 'Открепить — доска только по нажатию' : 'Закрепить — всегда видна под шапкой'}
                  aria-label={docked ? 'Открепить доску' : 'Закрепить доску'}
                  aria-pressed={docked}
                  className={`${headerButton} ${docked ? 'text-sky-600 dark:text-sky-400' : ''}`}
                >
                  {docked ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                </button>
              )}
              {!docked && (
                <button type="button" onClick={() => setOpen(false)} title="Закрыть" aria-label="Закрыть доску" className={headerButton}>
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {!collapsed && (
              <div className="min-h-0 flex-1 overflow-y-auto">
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
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

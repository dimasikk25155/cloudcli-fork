import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import {
  HOVER_POINTER_QUERY,
  SIDEBAR_AUTOHIDE_EVENT,
  SIDEBAR_HIDE_DELAY_MS,
  autoHideActive,
  isTextEntry,
  readSidebarAutoHide,
  shouldKeepOpen,
  writeSidebarAutoHide,
} from '../utils/sidebarAutoHide';

const storage = (): Storage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

const isResizing = (): boolean =>
  typeof document !== 'undefined' && document.documentElement.dataset.sidebarResizing === '1';

function useCanHover(): boolean {
  const [canHover, setCanHover] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(HOVER_POINTER_QUERY).matches
      : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(HOVER_POINTER_QUERY);
    const sync = () => setCanHover(query.matches);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return canHover;
}

/**
 * Автоскрытие панели проектов (правила — `utils/sidebarAutoHide.ts`).
 *
 * Без лагов: панель не монтируется заново и не меняет ширину колонки чата —
 * она всегда в DOM (список, прокрутка, раскрытые проекты сохраняются) и
 * только сдвигается `transform`ом поверх чата. Вход/выход — React
 * `onMouseEnter/Leave`: они идут по дереву компонентов, поэтому меню и окна
 * панели, открытые порталом, считаются «внутри» и панель под ними не уезжает.
 */
export function useSidebarAutoHide(isMobile: boolean) {
  const [enabled, setEnabledState] = useState(() => readSidebarAutoHide(storage()));
  const canHover = useCanHover();
  const active = autoHideActive({ enabled, isMobile, canHover });
  const [open, setOpen] = useState(false);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const hoveredRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const typingInside = useCallback((): boolean => {
    const panel = panelRef.current;
    const focused = typeof document === 'undefined' ? null : document.activeElement;
    return Boolean(panel && focused && panel.contains(focused) && isTextEntry(focused));
  }, []);

  const show = useCallback(() => {
    clearTimer();
    setOpen(true);
  }, [clearTimer]);

  const hideNow = useCallback(() => {
    clearTimer();
    hoveredRef.current = false;
    setOpen(false);
  }, [clearTimer]);

  const scheduleHide = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (hoveredRef.current) return;
      if (shouldKeepOpen({ resizing: isResizing(), typingInside: typingInside() })) return;
      setOpen(false);
    }, SIDEBAR_HIDE_DELAY_MS);
  }, [clearTimer, typingInside]);

  // Другая вкладка/окно сменили выбор — подхватить без перезагрузки.
  useEffect(() => {
    const sync = () => setEnabledState(readSidebarAutoHide(storage()));
    window.addEventListener(SIDEBAR_AUTOHIDE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SIDEBAR_AUTOHIDE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Перетаскивание края кончилось, а курсор уже справа от панели: «ухода»
  // во время захвата указателя не было — прячем по координате.
  useEffect(() => {
    if (!active || !open) return undefined;
    const onPointerUp = (event: PointerEvent) => {
      const panel = panelRef.current;
      if (!panel) return;
      if (event.clientX > panel.getBoundingClientRect().right + 12) {
        hoveredRef.current = false;
        scheduleHide();
      }
    };
    window.addEventListener('pointerup', onPointerUp);
    return () => window.removeEventListener('pointerup', onPointerUp);
  }, [active, open, scheduleHide]);

  // Выключили автоскрытие или ушли на телефон — таймер больше не нужен.
  useEffect(() => {
    if (!active) {
      clearTimer();
      setOpen(false);
    }
  }, [active, clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const setEnabled = useCallback((next: boolean) => {
    writeSidebarAutoHide(storage(), next);
    setEnabledState(next);
    window.dispatchEvent(new Event(SIDEBAR_AUTOHIDE_EVENT));
    // Только что закрепили/открепили булавкой — курсор сейчас над панелью,
    // она должна остаться на месте, а не уехать из-под руки.
    if (next) {
      hoveredRef.current = true;
      setOpen(true);
    }
  }, []);

  const panelProps = useMemo(() => ({
    ref: panelRef,
    onMouseEnter: () => {
      hoveredRef.current = true;
      show();
    },
    onMouseLeave: () => {
      hoveredRef.current = false;
      scheduleHide();
    },
    // Поле поиска потеряло фокус, а курсора над панелью уже нет — уехать.
    onBlur: () => {
      if (!hoveredRef.current) scheduleHide();
    },
  }), [scheduleHide, show]);

  const edgeProps = useMemo(() => ({
    onMouseEnter: show,
    onMouseMove: show,
  }), [show]);

  // Окно панели (подтверждение удаления и т.п.) закрылось, курсор уже над
  // чатом — «ухода» из панели не будет; вход в колонку чата прячет её.
  const columnProps = useMemo(() => ({
    onMouseEnter: () => {
      if (!hoveredRef.current) scheduleHide();
    },
  }), [scheduleHide]);

  const control = useMemo<SidebarAutoHideControl>(() => ({
    active,
    enabled,
    available: !isMobile && canHover,
    setEnabled,
    hideNow,
  }), [active, canHover, enabled, hideNow, isMobile, setEnabled]);

  return { active, open, panelProps, edgeProps, columnProps, control };
}

export type SidebarAutoHideControl = {
  /** Автоскрытие сейчас работает (вкл., компьютер, есть мышь). */
  active: boolean;
  /** Выбор устройства (булавка). */
  enabled: boolean;
  /** Булавку есть смысл показывать: компьютер с мышью. */
  available: boolean;
  setEnabled: (enabled: boolean) => void;
  hideNow: () => void;
};

const INACTIVE: SidebarAutoHideControl = {
  active: false,
  enabled: false,
  available: false,
  setEnabled: () => {},
  hideNow: () => {},
};

export const SidebarAutoHideContext = createContext<SidebarAutoHideControl>(INACTIVE);

export const useSidebarAutoHideControl = (): SidebarAutoHideControl => useContext(SidebarAutoHideContext);

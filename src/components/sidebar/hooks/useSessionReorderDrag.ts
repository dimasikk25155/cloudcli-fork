import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, TouchEvent as ReactTouchEvent } from 'react';

import { DROP_TARGET_ATTR, resolveMoveTarget } from '../sessionMove/sessionMoveModel';

// Touch has to distinguish "scrolling the sidebar" from "grabbing a card", so a
// drag starts only after a press-and-hold (shorter than iOS's ~500ms callout).
// A mouse has no such ambiguity: press and move a few pixels is enough.
const TOUCH_LONG_PRESS_MS = 300;
const MOUSE_DRAG_THRESHOLD_PX = 5;
const TOUCH_SCROLL_CANCEL_PX = 12;
const AUTO_SCROLL_EDGE_PX = 64;
const AUTO_SCROLL_STEP_PX = 14;
// On iOS Safari a synthetic click after touchend can arrive well past a 0ms tick.
const SUPPRESS_CLICK_MS = 400;

const ROW_CONTROL_SELECTOR = 'button, input, textarea, [role="button"], [role="link"]';

export type SessionDragState = {
  /** Session being carried. */
  sessionId: string;
  /** Its index in the list the drag started from. */
  fromIndex: number;
  /** Slot the card would land in: 0..length, counted before removal. */
  insertionIndex: number;
  /** Vertical shift applied to the carried card, in pixels. */
  offsetY: number;
  /**
   * «Перенести в проект»: под пальцем карточка ДРУГОГО проекта (его id) или
   * зона нового проекта (NEW_PROJECT_TARGET). Null — обычная перестановка.
   */
  moveTarget: string | null;
};

type DragSession = {
  kind: 'pointer' | 'touch';
  /** pointerId for mouse/pen, Touch.identifier for finger. */
  id: number;
  sessionId: string;
  index: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  element: HTMLElement;
  isDragging: boolean;
  scrollParent: HTMLElement | null;
  prevScrollOverflowY: string | null;
  prevScrollTouchAction: string | null;
  prevBodyUserSelect: string | null;
  prevBodyWebkitUserSelect: string | null;
};

type TouchLike = { identifier: number; clientX: number; clientY: number };

export function findTrackedTouch<T extends TouchLike>(
  touches: ArrayLike<T> | null | undefined,
  identifier: number,
): T | null {
  if (!touches) return null;
  for (let i = 0; i < touches.length; i += 1) {
    const candidate = touches[i];
    if (candidate && candidate.identifier === identifier) return candidate;
  }
  return null;
}

export function exceededTouchCancelDistance(startX: number, startY: number, currentX: number, currentY: number): boolean {
  return Math.hypot(currentX - startX, currentY - startY) > TOUCH_SCROLL_CANCEL_PX;
}

const moveItem = <T,>(items: T[], fromIndex: number, toIndex: number): T[] => {
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
};

const findScrollParent = (element: HTMLElement | null): HTMLElement | null => {
  let current: HTMLElement | null = element?.parentElement ?? null;
  while (current) {
    const { overflowY } = window.getComputedStyle(current);
    if ((overflowY === 'auto' || overflowY === 'scroll') && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
};

type BodyStyleWithWebkit = CSSStyleDeclaration & { webkitUserSelect?: string };

const lockTouchDragEnvironment = (session: DragSession) => {
  if (session.scrollParent) {
    session.prevScrollOverflowY = session.scrollParent.style.overflowY;
    session.prevScrollTouchAction = session.scrollParent.style.touchAction;
    session.scrollParent.style.overflowY = 'hidden';
    session.scrollParent.style.touchAction = 'none';
  }
  if (typeof document !== 'undefined' && document.body) {
    const bodyStyle = document.body.style as BodyStyleWithWebkit;
    session.prevBodyUserSelect = bodyStyle.userSelect;
    session.prevBodyWebkitUserSelect = bodyStyle.webkitUserSelect ?? '';
    bodyStyle.userSelect = 'none';
    bodyStyle.webkitUserSelect = 'none';
  }
  if (typeof window !== 'undefined') {
    window.getSelection?.()?.removeAllRanges?.();
  }
};

const unlockTouchDragEnvironment = (session: DragSession) => {
  if (session.scrollParent) {
    if (session.prevScrollOverflowY !== null) {
      session.scrollParent.style.overflowY = session.prevScrollOverflowY;
      session.prevScrollOverflowY = null;
    }
    if (session.prevScrollTouchAction !== null) {
      session.scrollParent.style.touchAction = session.prevScrollTouchAction;
      session.prevScrollTouchAction = null;
    }
  }
  if (typeof document !== 'undefined' && document.body) {
    const bodyStyle = document.body.style as BodyStyleWithWebkit;
    if (session.prevBodyUserSelect !== null) {
      bodyStyle.userSelect = session.prevBodyUserSelect;
      session.prevBodyUserSelect = null;
    }
    if (session.prevBodyWebkitUserSelect !== null) {
      bodyStyle.webkitUserSelect = session.prevBodyWebkitUserSelect;
      session.prevBodyWebkitUserSelect = null;
    }
  }
};

type UseSessionReorderDragArgs = {
  /** Session ids in their current on-screen order. */
  sessionIds: string[];
  /** Called with the full reordered list once a card is dropped. */
  onReorder: (orderedSessionIds: string[]) => void;
  disabled?: boolean;
  /** Проект списка: над ним самим отпускание — перестановка, не перенос. */
  projectId?: string;
  /** Отпустили над другим проектом / зоной нового — перенос (без него — только перестановка). */
  onMoveToProject?: (sessionId: string, targetId: string) => void;
  /** Начали/закончили нести чат (показать зону «＋ В новый проект»). */
  onDragActiveChange?: (active: boolean) => void;
};

/**
 * Press-and-hold reordering and cross-project move for the sidebar session list.
 *
 * Mouse/pen runs on Pointer Events; touch runs on native Touch Events with a
 * permanently registered non-passive `touchmove` listener. On iOS Safari,
 * `pointermove.preventDefault()` cannot stop scrolling and changing CSS
 * `touch-action` mid-gesture is ignored, so Touch Events are required to keep
 * vertical scrolling smooth before hold and prevent scroll/`pointercancel`
 * once the card is picked up.
 */
export function useSessionReorderDrag({
  sessionIds,
  onReorder,
  disabled = false,
  projectId = '',
  onMoveToProject,
  onDragActiveChange,
}: UseSessionReorderDragArgs) {
  const [drag, setDrag] = useState<SessionDragState | null>(null);
  const pointerRef = useRef<DragSession | null>(null);
  const rowCentersRef = useRef<number[]>([]);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoScrollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const suppressClickRef = useRef(false);
  const sessionIdsRef = useRef(sessionIds);
  const dragRef = useRef<SessionDragState | null>(null);
  // Подсвеченная цель переноса — атрибутом прямо на элементе: перерисовывать
  // весь список проектов на каждое движение пальца незачем.
  const highlightedRef = useRef<Element | null>(null);
  const moveRef = useRef({ projectId, onMoveToProject, onDragActiveChange });

  sessionIdsRef.current = sessionIds;
  moveRef.current = { projectId, onMoveToProject, onDragActiveChange };

  const setHighlight = useCallback((element: Element | null) => {
    if (highlightedRef.current === element) return;
    highlightedRef.current?.removeAttribute(DROP_TARGET_ATTR);
    element?.setAttribute(DROP_TARGET_ATTR, '');
    highlightedRef.current = element;
  }, []);

  /** Цель переноса под точкой, если перенос включён. */
  const findMoveTarget = useCallback((clientX: number, clientY: number, carried: HTMLElement) => {
    if (!moveRef.current.onMoveToProject || typeof document.elementsFromPoint !== 'function') return null;
    return resolveMoveTarget(document.elementsFromPoint(clientX, clientY), carried, moveRef.current.projectId);
  }, []);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRef.current) {
      clearInterval(autoScrollRef.current);
      autoScrollRef.current = null;
    }
  }, []);

  const updateDrag = useCallback((updater: (previous: SessionDragState) => SessionDragState) => {
    setDrag((previous) => {
      if (!previous) {
        return previous;
      }
      const next = updater(previous);
      dragRef.current = next;
      return next;
    });
  }, []);

  const computeInsertionIndex = useCallback((clientY: number): number => {
    const centers = rowCentersRef.current;
    let insertionIndex = 0;
    for (const center of centers) {
      if (clientY > center) {
        insertionIndex += 1;
      }
    }
    return insertionIndex;
  }, []);

  const beginDrag = useCallback((clientY: number) => {
    const session = pointerRef.current;
    if (!session || session.isDragging) {
      return;
    }

    const container = session.element.closest<HTMLElement>('[data-session-list]');
    const rows = container ? Array.from(container.querySelectorAll<HTMLElement>('[data-session-row]')) : [];
    rowCentersRef.current = rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });

    session.scrollParent = findScrollParent(session.element);
    session.isDragging = true;

    if (session.kind === 'pointer') {
      try {
        session.element.setPointerCapture(session.id);
      } catch {
        // Capture is an optimisation; the window-level listeners below still work.
      }
    } else {
      lockTouchDragEnvironment(session);
    }

    // Short buzz where supported (Android); on iOS visual lift confirms pickup.
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(15);
    }

    const nextDrag: SessionDragState = {
      sessionId: session.sessionId,
      fromIndex: session.index,
      insertionIndex: session.index,
      offsetY: clientY - session.startY,
      moveTarget: null,
    };
    dragRef.current = nextDrag;
    setDrag(nextDrag);
    moveRef.current.onDragActiveChange?.(true);
  }, []);

  const finishDrag = useCallback(
    (commit: boolean) => {
      const session = pointerRef.current;
      const currentDrag = dragRef.current;

      clearLongPressTimer();
      stopAutoScroll();

      if (session) {
        if (session.kind === 'pointer') {
          try {
            session.element.releasePointerCapture(session.id);
          } catch {
            // Already released (pointercancel), nothing to do.
          }
        } else {
          unlockTouchDragEnvironment(session);
        }
      }

      pointerRef.current = null;
      dragRef.current = null;
      setDrag(null);
      setHighlight(null);

      if (!currentDrag) {
        return;
      }
      moveRef.current.onDragActiveChange?.(false);

      // A finished drag must not also open the session it was carrying.
      suppressClickRef.current = true;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        suppressClickTimerRef.current = null;
      }, SUPPRESS_CLICK_MS);

      if (!commit) {
        return;
      }

      if (currentDrag.moveTarget && moveRef.current.onMoveToProject) {
        moveRef.current.onMoveToProject(currentDrag.sessionId, currentDrag.moveTarget);
        return;
      }

      const { fromIndex, insertionIndex } = currentDrag;
      const toIndex = insertionIndex > fromIndex ? insertionIndex - 1 : insertionIndex;
      if (toIndex === fromIndex) {
        return;
      }

      onReorder(moveItem(sessionIdsRef.current, fromIndex, toIndex));
    },
    [clearLongPressTimer, onReorder, setHighlight, stopAutoScroll],
  );

  const startAutoScroll = useCallback((clientY: number) => {
    const session = pointerRef.current;
    const scrollParent = session?.scrollParent;
    if (!session || !scrollParent) {
      return;
    }

    const bounds = scrollParent.getBoundingClientRect();
    const direction = clientY < bounds.top + AUTO_SCROLL_EDGE_PX
      ? -1
      : clientY > bounds.bottom - AUTO_SCROLL_EDGE_PX
        ? 1
        : 0;

    if (direction === 0) {
      stopAutoScroll();
      return;
    }

    if (autoScrollRef.current) {
      return;
    }

    autoScrollRef.current = setInterval(() => {
      const currentSession = pointerRef.current;
      if (!currentSession || !currentSession.isDragging) {
        stopAutoScroll();
        return;
      }
      const before = scrollParent.scrollTop;
      scrollParent.scrollTop = before + direction * AUTO_SCROLL_STEP_PX;
      const delta = scrollParent.scrollTop - before;
      if (delta === 0) {
        return;
      }
      // Rows measured at drag start move with the scroll container, and the
      // carried card's anchor shifts with it so the next move won't snap back.
      currentSession.startY -= delta;
      rowCentersRef.current = rowCentersRef.current.map((center) => center - delta);
      const target = findMoveTarget(currentSession.lastX, currentSession.lastY, currentSession.element);
      setHighlight(target?.element ?? null);
      updateDrag((previous) => ({
        ...previous,
        offsetY: currentSession.lastY - currentSession.startY,
        insertionIndex: computeInsertionIndex(currentSession.lastY),
        moveTarget: target?.id ?? null,
      }));
    }, 16);
  }, [computeInsertionIndex, findMoveTarget, setHighlight, stopAutoScroll, updateDrag]);

  const moveDrag = useCallback((clientX: number, clientY: number, session: DragSession) => {
    session.lastX = clientX;
    session.lastY = clientY;
    const target = findMoveTarget(clientX, clientY, session.element);
    setHighlight(target?.element ?? null);
    updateDrag((previous) => ({
      ...previous,
      offsetY: clientY - session.startY,
      insertionIndex: computeInsertionIndex(clientY),
      moveTarget: target?.id ?? null,
    }));
    startAutoScroll(clientY);
  }, [computeInsertionIndex, findMoveTarget, setHighlight, startAutoScroll, updateDrag]);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const session = pointerRef.current;
      if (!session || session.kind !== 'pointer' || event.pointerId !== session.id) {
        return;
      }

      session.lastX = event.clientX;
      session.lastY = event.clientY;
      const distance = Math.abs(event.clientY - session.startY);

      if (!session.isDragging) {
        if (distance > MOUSE_DRAG_THRESHOLD_PX) {
          beginDrag(event.clientY);
        }
        return;
      }

      event.preventDefault();
      moveDrag(event.clientX, event.clientY, session);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const session = pointerRef.current;
      if (!session || session.kind !== 'pointer' || event.pointerId !== session.id) {
        return;
      }

      if (!session.isDragging) {
        clearLongPressTimer();
        pointerRef.current = null;
        return;
      }

      finishDrag(event.type === 'pointerup');
    };

    const handleTouchMove = (event: TouchEvent) => {
      const session = pointerRef.current;
      if (!session || session.kind !== 'touch') {
        return;
      }

      if (!session.isDragging) {
        if (event.touches.length > 1) {
          clearLongPressTimer();
          pointerRef.current = null;
          return;
        }
        const touch = findTrackedTouch(event.touches, session.id);
        if (!touch) return;
        session.lastX = touch.clientX;
        session.lastY = touch.clientY;
        if (exceededTouchCancelDistance(session.startX, session.startY, touch.clientX, touch.clientY)) {
          // The finger is scrolling, not holding — let the sidebar scroll natively.
          clearLongPressTimer();
          pointerRef.current = null;
        }
        return;
      }

      // Non-passive touchmove preventDefault stops iOS Safari scrolling & rubber-banding.
      if (event.cancelable) {
        event.preventDefault();
      }
      const touch = findTrackedTouch(event.touches, session.id) ?? findTrackedTouch(event.changedTouches, session.id);
      if (!touch) return;
      moveDrag(touch.clientX, touch.clientY, session);
    };

    const handleTouchEnd = (event: TouchEvent) => {
      const session = pointerRef.current;
      if (!session || session.kind !== 'touch') {
        return;
      }
      const touch = findTrackedTouch(event.changedTouches, session.id);
      if (!touch) return;

      if (!session.isDragging) {
        clearLongPressTimer();
        pointerRef.current = null;
        return;
      }

      if (event.cancelable) {
        event.preventDefault();
      }
      finishDrag(event.type === 'touchend');
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd, { passive: false });
    window.addEventListener('touchcancel', handleTouchEnd);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [beginDrag, clearLongPressTimer, finishDrag, moveDrag]);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      stopAutoScroll();
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      if (pointerRef.current?.kind === 'touch') {
        unlockTouchDragEnvironment(pointerRef.current);
      }
      highlightedRef.current?.removeAttribute(DROP_TARGET_ATTR);
      if (dragRef.current) moveRef.current.onDragActiveChange?.(false);
    };
  }, [clearLongPressTimer, stopAutoScroll]);

  const canStartOnTarget = useCallback((target: EventTarget | null) => {
    // Один чат в проекте переставлять некуда — но перенести его можно.
    if (disabled || (sessionIdsRef.current.length < 2 && !moveRef.current.onMoveToProject)) {
      return false;
    }
    const element = target as HTMLElement | null;
    return !element?.closest?.(ROW_CONTROL_SELECTOR);
  }, [disabled]);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>, index: number, sessionId: string) => {
      // Touch is handled by handleTouchStart / native Touch Events for iOS Safari reliability.
      if (event.pointerType === 'touch') {
        return;
      }
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      if (!canStartOnTarget(event.target)) {
        return;
      }

      pointerRef.current = {
        kind: 'pointer',
        id: event.pointerId,
        sessionId,
        index,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        element: event.currentTarget,
        isDragging: false,
        scrollParent: null,
        prevScrollOverflowY: null,
        prevScrollTouchAction: null,
        prevBodyUserSelect: null,
        prevBodyWebkitUserSelect: null,
      };
    },
    [canStartOnTarget],
  );

  const handleTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLElement>, index: number, sessionId: string) => {
      if (event.touches.length !== 1) {
        return;
      }
      if (!canStartOnTarget(event.target)) {
        return;
      }
      const touch = event.touches[0];
      if (!touch) {
        return;
      }

      clearLongPressTimer();
      pointerRef.current = {
        kind: 'touch',
        id: touch.identifier,
        sessionId,
        index,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        element: event.currentTarget,
        isDragging: false,
        scrollParent: null,
        prevScrollOverflowY: null,
        prevScrollTouchAction: null,
        prevBodyUserSelect: null,
        prevBodyWebkitUserSelect: null,
      };

      longPressTimerRef.current = setTimeout(() => {
        const current = pointerRef.current;
        if (current && current.kind === 'touch' && current.id === touch.identifier) {
          beginDrag(current.lastY);
        }
      }, TOUCH_LONG_PRESS_MS);
    },
    [beginDrag, canStartOnTarget, clearLongPressTimer],
  );

  // Rows call this from onClickCapture so the drop that just happened does not
  // register as "open this session".
  const shouldSuppressClick = useCallback(() => suppressClickRef.current, []);

  return {
    drag,
    handlePointerDown,
    handleTouchStart,
    shouldSuppressClick,
  };
}

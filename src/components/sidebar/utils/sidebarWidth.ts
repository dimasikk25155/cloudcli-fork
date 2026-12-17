/**
 * Ширина левой панели на компьютере: тянется мышкой за правый край.
 * Живёт на устройстве (`localStorage`), как порядок проектов и чатов.
 * На телефоне не используется — там шторка своей ширины.
 */

export const SIDEBAR_WIDTH_STORAGE_KEY = 'neo3-sidebar-width';
export const SIDEBAR_INBOX_WIDTH_STORAGE_KEY = 'neo3-sidebar-inbox-width';

/** Прежняя фиксированная ширина (`md:w-72`). */
export const SIDEBAR_DEFAULT_WIDTH = 288;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 560;

/** Ширина двухколоночного режима («Проекты → Сессии»): 200px рейл + 324px список. */
export const SIDEBAR_INBOX_DEFAULT_WIDTH = 524;
export const SIDEBAR_INBOX_MIN_WIDTH = 420;
export const SIDEBAR_INBOX_MAX_WIDTH = 760;

/** Сколько ширины окна оставить чату, как бы широко ни тянули панель. */
export const SIDEBAR_MIN_CHAT_WIDTH = 480;

/** Шаг стрелками на ручке (клавиатура), Shift — крупный шаг. */
export const SIDEBAR_KEY_STEP = 16;
export const SIDEBAR_KEY_STEP_LARGE = 64;

export type SidebarWidthBounds = {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
};

export const CLASSIC_SIDEBAR_BOUNDS: SidebarWidthBounds = {
  storageKey: SIDEBAR_WIDTH_STORAGE_KEY,
  defaultWidth: SIDEBAR_DEFAULT_WIDTH,
  minWidth: SIDEBAR_MIN_WIDTH,
  maxWidth: SIDEBAR_MAX_WIDTH,
};

export const INBOX_SIDEBAR_BOUNDS: SidebarWidthBounds = {
  storageKey: SIDEBAR_INBOX_WIDTH_STORAGE_KEY,
  defaultWidth: SIDEBAR_INBOX_DEFAULT_WIDTH,
  minWidth: SIDEBAR_INBOX_MIN_WIDTH,
  maxWidth: SIDEBAR_INBOX_MAX_WIDTH,
};

export const sidebarBoundsForMode = (inboxMode = false): SidebarWidthBounds =>
  inboxMode ? INBOX_SIDEBAR_BOUNDS : CLASSIC_SIDEBAR_BOUNDS;

/** Верхняя граница с учётом окна: чату остаётся хотя бы SIDEBAR_MIN_CHAT_WIDTH. */
export const maxWidthForBounds = (bounds: SidebarWidthBounds, viewportWidth?: number): number => {
  if (!viewportWidth || !Number.isFinite(viewportWidth)) return bounds.maxWidth;
  return Math.max(bounds.minWidth, Math.min(bounds.maxWidth, viewportWidth - SIDEBAR_MIN_CHAT_WIDTH));
};

export const clampWidthForBounds = (
  bounds: SidebarWidthBounds,
  width: number,
  viewportWidth?: number,
): number => {
  if (!Number.isFinite(width)) return bounds.defaultWidth;
  const max = maxWidthForBounds(bounds, viewportWidth);
  return Math.round(Math.min(max, Math.max(bounds.minWidth, width)));
};

export const parseStoredWidthForBounds = (
  bounds: SidebarWidthBounds,
  raw: string | null | undefined,
): number => {
  if (raw == null || raw.trim() === '') return bounds.defaultWidth;
  const value = Number(raw);
  if (!Number.isFinite(value)) return bounds.defaultWidth;
  return clampWidthForBounds(bounds, value);
};

export const readWidthForBounds = (bounds: SidebarWidthBounds): number => {
  try {
    return parseStoredWidthForBounds(bounds, globalThis.localStorage?.getItem(bounds.storageKey));
  } catch {
    return bounds.defaultWidth;
  }
};

export const writeWidthForBounds = (bounds: SidebarWidthBounds, width: number): void => {
  try {
    if (width === bounds.defaultWidth) {
      globalThis.localStorage?.removeItem(bounds.storageKey);
    } else {
      globalThis.localStorage?.setItem(bounds.storageKey, String(width));
    }
  } catch {
    // Приватный режим/квота: ширина просто не запомнится, панель работает.
  }
};

export const widthForKeyWithBounds = (
  bounds: SidebarWidthBounds,
  key: string,
  width: number,
  shiftKey: boolean,
  viewportWidth?: number,
): number | null => {
  const step = shiftKey ? SIDEBAR_KEY_STEP_LARGE : SIDEBAR_KEY_STEP;
  switch (key) {
    case 'ArrowLeft':
      return clampWidthForBounds(bounds, width - step, viewportWidth);
    case 'ArrowRight':
      return clampWidthForBounds(bounds, width + step, viewportWidth);
    case 'Home':
      return bounds.minWidth;
    case 'End':
      return maxWidthForBounds(bounds, viewportWidth);
    case 'Enter':
      return bounds.defaultWidth;
    default:
      return null;
  }
};

/** Верхняя граница с учётом окна: чату остаётся хотя бы SIDEBAR_MIN_CHAT_WIDTH. */
export const sidebarMaxWidthFor = (viewportWidth?: number): number =>
  maxWidthForBounds(CLASSIC_SIDEBAR_BOUNDS, viewportWidth);

export const clampSidebarWidth = (width: number, viewportWidth?: number): number =>
  clampWidthForBounds(CLASSIC_SIDEBAR_BOUNDS, width, viewportWidth);

/** Сохранённое значение → ширина; мусор и отсутствие → прежние 288. */
export const parseStoredSidebarWidth = (raw: string | null | undefined): number =>
  parseStoredWidthForBounds(CLASSIC_SIDEBAR_BOUNDS, raw);

export const readSidebarWidth = (): number => readWidthForBounds(CLASSIC_SIDEBAR_BOUNDS);

export const writeSidebarWidth = (width: number): void =>
  writeWidthForBounds(CLASSIC_SIDEBAR_BOUNDS, width);

/** Ширина после нажатия клавиши на ручке; `null` — клавиша не наша. */
export const sidebarWidthForKey = (
  key: string,
  width: number,
  shiftKey: boolean,
  viewportWidth?: number,
): number | null => widthForKeyWithBounds(CLASSIC_SIDEBAR_BOUNDS, key, width, shiftKey, viewportWidth);

export const sidebarInboxMaxWidthFor = (viewportWidth?: number): number =>
  maxWidthForBounds(INBOX_SIDEBAR_BOUNDS, viewportWidth);

export const clampSidebarInboxWidth = (width: number, viewportWidth?: number): number =>
  clampWidthForBounds(INBOX_SIDEBAR_BOUNDS, width, viewportWidth);

export const readSidebarInboxWidth = (): number => readWidthForBounds(INBOX_SIDEBAR_BOUNDS);

export const writeSidebarInboxWidth = (width: number): void =>
  writeWidthForBounds(INBOX_SIDEBAR_BOUNDS, width);

export const sidebarInboxWidthForKey = (
  key: string,
  width: number,
  shiftKey: boolean,
  viewportWidth?: number,
): number | null => widthForKeyWithBounds(INBOX_SIDEBAR_BOUNDS, key, width, shiftKey, viewportWidth);

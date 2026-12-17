/**
 * Масштаб текста боковой панели (%): крутится ползунком в быстрых настройках,
 * хранится на устройстве (`localStorage`) и сразу обновляет панель через событие.
 */

export const SIDEBAR_FONT_SCALE_STORAGE_KEY = 'neo3-sidebar-font-scale';
export const SIDEBAR_FONT_SCALE_EVENT = 'neo3:sidebar-font-scale-changed';

export const SIDEBAR_FONT_SCALE_DEFAULT = 100;
export const SIDEBAR_FONT_SCALE_MIN = 85;
export const SIDEBAR_FONT_SCALE_MAX = 135;
export const SIDEBAR_FONT_SCALE_STEP = 5;

export function clampSidebarFontScale(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return SIDEBAR_FONT_SCALE_DEFAULT;
  }
  const stepped = Math.round(num / SIDEBAR_FONT_SCALE_STEP) * SIDEBAR_FONT_SCALE_STEP;
  return Math.min(SIDEBAR_FONT_SCALE_MAX, Math.max(SIDEBAR_FONT_SCALE_MIN, stepped));
}

export function readSidebarFontScale(): number {
  try {
    const raw = globalThis.localStorage?.getItem(SIDEBAR_FONT_SCALE_STORAGE_KEY);
    if (raw == null || raw.trim() === '') {
      return SIDEBAR_FONT_SCALE_DEFAULT;
    }
    return clampSidebarFontScale(raw);
  } catch {
    return SIDEBAR_FONT_SCALE_DEFAULT;
  }
}

export function writeSidebarFontScale(value: number): number {
  const next = clampSidebarFontScale(value);
  try {
    if (next === SIDEBAR_FONT_SCALE_DEFAULT) {
      globalThis.localStorage?.removeItem(SIDEBAR_FONT_SCALE_STORAGE_KEY);
    } else {
      globalThis.localStorage?.setItem(SIDEBAR_FONT_SCALE_STORAGE_KEY, String(next));
    }
  } catch {
    // Private mode / quota exceeded: keep UI responsive.
  }

  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SIDEBAR_FONT_SCALE_EVENT, { detail: next }));
  }

  return next;
}

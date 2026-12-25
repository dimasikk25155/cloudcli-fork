/**
 * Автоскрытие панели проектов на компьютере (30.11, просьба Димы): панель
 * спрятана, пока курсор не упрётся в левый край окна; выезжает ПОВЕРХ чата
 * (колонка чата не перестраивается — нечему дёргаться) и уезжает, когда
 * курсор ушёл вправо. Булавка в шапке панели закрепляет её как раньше.
 *
 * Выбор живёт на устройстве (как порядок проектов): на телефоне панель —
 * шторка, а на ноутбуке с сенсорным экраном без мыши наведения нет совсем.
 */

export const SIDEBAR_AUTOHIDE_KEY = 'neo3-sidebar-autohide';
export const SIDEBAR_AUTOHIDE_EVENT = 'neo3:sidebar-autohide-changed';

/** Пауза перед скрытием: курсор на миг выскочил за край — панель не схлопывается. */
export const SIDEBAR_HIDE_DELAY_MS = 280;

/** Наведение есть только у мыши/тачпада; без него автоскрытие не включается. */
export const HOVER_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

type ReadableStorage = Pick<Storage, 'getItem'> | null | undefined;
type WritableStorage = Pick<Storage, 'setItem'> | null | undefined;

/** По умолчанию — выкл. (панель закреплена и открыта); `on` — автоскрытие. Сбой чтения = по умолчанию. */
export function readSidebarAutoHide(storage: ReadableStorage): boolean {
  try {
    return storage?.getItem(SIDEBAR_AUTOHIDE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeSidebarAutoHide(storage: WritableStorage, enabled: boolean): void {
  try {
    storage?.setItem(SIDEBAR_AUTOHIDE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Приватный режим без хранилища: выбор доживёт до перезагрузки в памяти.
  }
}

/** Автоскрытие работает только на компьютере с наведением и при включённой настройке. */
export function autoHideActive({ enabled, isMobile, canHover }: {
  enabled: boolean;
  isMobile: boolean;
  canHover: boolean;
}): boolean {
  return enabled && !isMobile && canHover;
}

/**
 * Когда курсор ушёл, но прятать нельзя:
 *   — тянут край панели (курсор законно выходит за неё);
 *   — в панели печатают (поиск, переименование) — текст не должен исчезать
 *     из-под рук; панель уедет, когда поле потеряет фокус.
 */
export function shouldKeepOpen({ resizing, typingInside }: {
  resizing: boolean;
  typingInside: boolean;
}): boolean {
  return resizing || typingInside;
}

/** Фокус в текстовом поле (поиск, переименование), а не на кнопке. */
export function isTextEntry(element: Element | null | undefined): boolean {
  if (!element) return false;
  const tag = element.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = (element.getAttribute('type') || 'text').toLowerCase();
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
  }
  return element.getAttribute('contenteditable') === 'true';
}

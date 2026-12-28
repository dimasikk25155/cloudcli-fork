/**
 * «Перенести чат в другой проект» перетаскиванием (30.11). Чат тянут как при
 * перестановке (мышь — сразу, палец — долгое нажатие), а отпускают над
 * карточкой ДРУГОГО проекта или над зоной «＋ В новый проект».
 * Сервер — `POST /api/session-move/:id` (файлы переписки переезжают вместе с
 * чатом, агент продолжает тот же разговор в новой папке).
 */

/** Цель «создать проект и перенести туда». */
export const NEW_PROJECT_TARGET = '__new_project__';

/** Атрибуты разметки: карточка проекта, зона нового проекта, подсветка цели. */
export const PROJECT_ATTR = 'data-sidebar-project';
export const NEW_PROJECT_ZONE_ATTR = 'data-session-move-new';
export const DROP_TARGET_ATTR = 'data-session-drop-target';

type ElementLike = Pick<Element, 'closest' | 'getAttribute'>;
type ContainerLike = { contains: (other: Node | null) => boolean };

export type MoveTarget = { id: string; element: Element };

/**
 * Что под пальцем: верхний элемент стопки, который не принадлежит самой
 * несомой карточке (она едет под курсором). Свой проект — не цель (это
 * обычная перестановка внутри списка), чужой — перенос, зона — новый проект.
 */
export function resolveMoveTarget(
  stack: readonly ElementLike[],
  carried: ContainerLike,
  ownProjectId: string,
): MoveTarget | null {
  for (const element of stack) {
    if (carried.contains(element as unknown as Node)) continue;
    const zone = element.closest(`[${NEW_PROJECT_ZONE_ATTR}]`);
    if (zone) return { id: NEW_PROJECT_TARGET, element: zone };
    const project = element.closest(`[${PROJECT_ATTR}]`);
    const id = project?.getAttribute(PROJECT_ATTR);
    if (project && id && id !== ownProjectId) return { id, element: project };
    return null;
  }
  return null;
}

/** Название проекта → имя папки: без слэшей и точек в начале, пробелы схлопнуты. */
export function projectFolderName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
}

/** Новый проект кладётся рядом с проектом, откуда несут чат. */
export function newProjectPath(fromProjectPath: string, name: string): string | null {
  const folder = projectFolderName(name);
  if (!folder || !fromProjectPath) return null;
  const separator = fromProjectPath.includes('\\') && !fromProjectPath.includes('/') ? '\\' : '/';
  const trimmed = fromProjectPath.replace(/[\\/]+$/, '');
  const cut = trimmed.lastIndexOf(separator);
  const parent = cut > 0 ? trimmed.slice(0, cut) : separator;
  return `${parent.replace(/[\\/]+$/, '')}${separator}${folder}`;
}

const MOVE_ERROR_TEXT: Record<string, string> = {
  SESSION_RUNNING: 'Чат сейчас работает — перенести можно, когда он закончит.',
  LINKED_SESSION_RUNNING: 'Связанный чат (эстафета или тред) сейчас работает — перенести можно, когда он закончит.',
  RELAY_IN_PROGRESS: 'Сейчас идёт эстафета чата — перенести можно, когда она закончится.',
  SESSION_QUEUED: 'У чата есть сообщение в очереди — сначала отправь или убери его.',
  LINKED_SESSION_QUEUED: 'У связанного чата есть сообщение в очереди — сначала отправь или убери его.',
  MOVE_UNSUPPORTED: 'Чаты этого движка переносить пока нельзя — только Claude, Codex, Grok и Gemini.',
  LINKED_MOVE_UNSUPPORTED: 'Среди связанных чатов есть движок, который пока не переносится — только Claude, Codex, Grok и Gemini.',
  SAME_PROJECT: 'Чат уже в этом проекте.',
  ADMIN_REQUIRED: 'Переносить чаты может только администратор.',
  PROJECT_DIR_MISSING: 'Папки проекта нет на диске.',
  MOVE_TARGET_EXISTS: 'В новом проекте уже есть переписка с таким id — перенос остановлен.',
};

/** Текст отказа для человека: известный код → своя фраза, иначе — что сказал сервер. */
export function moveErrorText(code: string | undefined, message: string | undefined): string {
  if (code && MOVE_ERROR_TEXT[code]) return MOVE_ERROR_TEXT[code];
  return message?.trim() || 'Не получилось перенести чат.';
}

/** Текст успеха: если вместе с чатом переехали эстафеты/треды — сообщаем об этом. */
export function moveSuccessText(targetName: string, movedCount = 1): string {
  return movedCount > 1
    ? `Чат перенесён в «${targetName}» (+ связанных: ${movedCount - 1})`
    : `Чат перенесён в «${targetName}»`;
}

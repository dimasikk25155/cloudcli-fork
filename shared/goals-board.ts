/**
 * «Доска целей»: короткие цели и задачи человека, всегда на виду в шапке
 * Neo3. Задача может быть привязана к проекту и к чату. «Сделано» убирает её
 * с доски (её можно вернуть), «Стереть» — удаляет совсем.
 * Общий контракт сервера и клиента; без React и без БД.
 */

export type BoardGoal = {
  id: string;
  text: string;
  /** Проект, к которому относится задача; null — «Общее». */
  projectId: string | null;
  /** Имя проекта как в списке слева; null — «Общее». */
  projectName: string | null;
  /** Чат, к которому привязана задача; null — без чата. */
  sessionId: string | null;
  /** Имя чата из базы (своё имя чата), если есть; клиент может подставить своё. */
  sessionTitle: string | null;
  createdAt: string;
  /** Когда отмечена «Сделано»; null — задача на доске. */
  doneAt: string | null;
};

/** Открытые задачи в порядке доски и последние сделанные (свежие сверху). */
export type GoalsBoard = {
  open: BoardGoal[];
  done: BoardGoal[];
};

export const GOAL_TEXT_MAX = 300;
export const GOALS_OPEN_MAX = 200;
/** Сколько сделанных показываем в «Сделано» (остальные лежат в базе). */
export const GOALS_DONE_SHOWN = 15;

export const EMPTY_GOALS_BOARD: GoalsBoard = { open: [], done: [] };

/** WS-кадр без содержимого: «перечитай доску». Не строка чата. */
export const GOALS_BOARD_CHANGED = 'goals_board_changed';

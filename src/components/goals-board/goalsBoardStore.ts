import { EMPTY_GOALS_BOARD, type GoalsBoard } from '../../../shared/goals-board';

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

const BASE = '/api/goals-board';

export type GoalDraft = { text: string; projectId?: string | null; sessionId?: string | null };
export type GoalChange = { text?: string; projectId?: string | null; sessionId?: string | null; done?: boolean; top?: boolean };

function isBoard(value: unknown): value is GoalsBoard {
  return Boolean(value) && typeof value === 'object'
    && Array.isArray((value as GoalsBoard).open) && Array.isArray((value as GoalsBoard).done);
}

/**
 * Доска пользователя, как её держит сервер. Каждое действие отправляет
 * изменение и берёт ответ (вся доска) как новое состояние; сервер шлёт
 * `goals_board_changed` остальным устройствам. Ошибка возвращается текстом
 * для человека, показанная доска при этом не меняется.
 */
export function createGoalsBoardStore(fetcher: FetchLike) {
  let board: GoalsBoard = EMPTY_GOALS_BOARD;
  let loaded = false;
  const listeners = new Set<() => void>();
  const set = (next: GoalsBoard) => {
    board = next;
    loaded = true;
    listeners.forEach((listener) => listener());
  };

  async function call(method: string, path = '', body?: unknown): Promise<string | null> {
    try {
      const response = await fetcher(`${BASE}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const payload = await response.json().catch(() => null) as { data?: unknown; error?: { message?: string } | string; message?: string } | null;
      if (!response.ok) {
        const error = payload?.error;
        return (typeof error === 'string' ? error : error?.message) || payload?.message || 'Не получилось — попробуйте ещё раз';
      }
      if (isBoard(payload?.data)) set({ open: payload.data.open, done: payload.data.done });
      return null;
    } catch {
      return 'Нет связи с Neo3';
    }
  }

  const id = encodeURIComponent;
  return {
    get: () => board,
    isLoaded: () => loaded,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: () => call('GET'),
    add: (draft: GoalDraft) => call('POST', '', draft),
    change: (goalId: string, change: GoalChange) => call('PATCH', `/${id(goalId)}`, change),
    remove: (goalId: string) => call('DELETE', `/${id(goalId)}`),
  };
}

export type GoalsBoardStore = ReturnType<typeof createGoalsBoardStore>;

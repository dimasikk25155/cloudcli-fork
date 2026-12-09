/**
 * «Доска целей»: что и в каком порядке рисовать. Без React — под тест.
 */
import type { BoardGoal, GoalsBoard } from '../../../shared/goals-board';

export type GoalGroup = {
  /** `general` или `project:<id>`. */
  key: string;
  projectId: string | null;
  title: string;
  /** Группа проекта, открытого сейчас. */
  current: boolean;
  goals: BoardGoal[];
};

export const GENERAL_TITLE = 'Общее';

/**
 * Группы доски: сначала проект, который открыт сейчас, затем «Общее», затем
 * остальные проекты — в порядке, в каком их задачи стоят на доске.
 * Порядок задач внутри группы — порядок доски.
 */
export function groupGoals(goals: readonly BoardGoal[], currentProjectId: string | null | undefined): GoalGroup[] {
  const groups = new Map<string, GoalGroup>();
  for (const goal of goals) {
    const key = goal.projectId ? `project:${goal.projectId}` : 'general';
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        projectId: goal.projectId,
        title: goal.projectId ? goal.projectName || 'Проект' : GENERAL_TITLE,
        current: Boolean(goal.projectId) && goal.projectId === currentProjectId,
        goals: [],
      };
      groups.set(key, group);
    }
    group.goals.push(goal);
  }
  const rank = (group: GoalGroup) => (group.current ? 0 : group.projectId === null ? 1 : 2);
  return [...groups.values()]
    .map((group, index) => ({ group, index }))
    .sort((a, b) => rank(a.group) - rank(b.group) || a.index - b.index)
    .map(({ group }) => group);
}

export type GoalsChipSummary = {
  /** Все задачи на доске. */
  total: number;
  /** Задачи открытого проекта. */
  inProject: number;
  /** Первая задача для подписи значка: проекта, иначе общая, иначе любая. */
  headline: string | null;
};

export function summarizeForChip(board: GoalsBoard, currentProjectId: string | null | undefined): GoalsChipSummary {
  const open = board.open;
  const ofProject = currentProjectId ? open.filter((goal) => goal.projectId === currentProjectId) : [];
  const first = ofProject[0] ?? open.find((goal) => goal.projectId === null) ?? open[0] ?? null;
  return { total: open.length, inProject: ofProject.length, headline: first ? first.text : null };
}

/** Подпись привязанного чата: своё имя из базы, иначе то, что знает клиент, иначе «чат». */
export function chatLabel(goal: Pick<BoardGoal, 'sessionTitle'>, knownTitle?: string | null): string {
  const title = goal.sessionTitle?.trim() || knownTitle?.trim() || '';
  return title || 'чат';
}

/** «сегодня 14:05», «вчера», «7 дек.» — когда отмечено «Сделано». */
export function doneWhen(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diff = Math.round((day(now) - day(date)) / 86_400_000);
  if (diff === 0) return `сегодня ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  if (diff === 1) return 'вчера';
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

/**
 * Закреп доски под шапкой (на этом устройстве): `off` — только окошко по
 * нажатию на значок, `open` — доска всегда видна справа под шапкой,
 * `collapsed` — закреплена, но свёрнута в строку «Доска целей · N».
 */
export type GoalsDock = 'off' | 'open' | 'collapsed';

export const GOALS_DOCK_KEY = 'neo3-goals-board-dock';
/** Уже этой ширины закреп не рисуем: на телефоне доска закрыла бы чат. */
export const GOALS_DOCK_MIN_WIDTH = 768;

export function parseGoalsDock(raw: string | null | undefined): GoalsDock {
  return raw === 'open' || raw === 'collapsed' ? raw : 'off';
}

/** Нажатие на значок: закреплённая доска сворачивается/разворачивается, иначе — окошко. */
export function dockAfterChipClick(dock: GoalsDock): GoalsDock {
  if (dock === 'open') return 'collapsed';
  if (dock === 'collapsed') return 'open';
  return 'off';
}

/**
 * Размер закреплённой доски — её тянут за любой край или угол. Хранится
 * отступом от правого края окна, чтобы при смене ширины окна доска
 * оставалась прижатой справа. Нет записи — размер по умолчанию.
 */
export type GoalsDockRect = { right: number; top: number; width: number; height: number };
export type GoalsBox = { left: number; top: number; width: number; height: number };
export type GoalsBounds = { width: number; height: number; minTop: number };
/** Какие края тянутся: n — верх, s — низ, e — правый, w — левый. */
export type GoalsResizeEdges = { n?: boolean; s?: boolean; e?: boolean; w?: boolean };

export const GOALS_DOCK_RECT_KEY = 'neo3-goals-board-dock-rect';
export const GOALS_DOCK_MIN_W = 240;
export const GOALS_DOCK_MIN_H = 140;
const DOCK_MARGIN = 8;

export function parseGoalsDockRect(raw: string | null | undefined): GoalsDockRect | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<GoalsDockRect>;
    const nums = [value.right, value.top, value.width, value.height];
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    return { right: value.right!, top: value.top!, width: value.width!, height: value.height! };
  } catch {
    return null;
  }
}

export function dockRectToBox(rect: GoalsDockRect, viewportWidth: number): GoalsBox {
  return { left: viewportWidth - rect.right - rect.width, top: rect.top, width: rect.width, height: rect.height };
}

export function boxToDockRect(box: GoalsBox, viewportWidth: number): GoalsDockRect {
  return { right: viewportWidth - box.left - box.width, top: box.top, width: box.width, height: box.height };
}

/** Вписывает доску в окно: не уже/ниже минимума, не выше шапки, не за краями. */
export function clampGoalsBox(box: GoalsBox, bounds: GoalsBounds): GoalsBox {
  const maxW = Math.max(GOALS_DOCK_MIN_W, bounds.width - DOCK_MARGIN * 2);
  const maxH = Math.max(GOALS_DOCK_MIN_H, bounds.height - bounds.minTop - DOCK_MARGIN);
  const width = Math.round(Math.min(Math.max(box.width, GOALS_DOCK_MIN_W), maxW));
  const height = Math.round(Math.min(Math.max(box.height, GOALS_DOCK_MIN_H), maxH));
  const left = Math.round(Math.min(Math.max(box.left, DOCK_MARGIN), bounds.width - DOCK_MARGIN - width));
  const top = Math.round(Math.min(Math.max(box.top, bounds.minTop), bounds.height - DOCK_MARGIN - height));
  return { left, top, width, height };
}

/**
 * Тянем край/угол на (dx, dy) от начального положения. Противоположный край
 * стоит на месте; упёрлись в минимум или в край окна — дальше не едет.
 */
export function resizeGoalsBox(start: GoalsBox, edges: GoalsResizeEdges, dx: number, dy: number, bounds: GoalsBounds): GoalsBox {
  let { left, top } = start;
  let right = start.left + start.width;
  let bottom = start.top + start.height;
  if (edges.w) left = Math.min(Math.max(left + dx, DOCK_MARGIN), right - GOALS_DOCK_MIN_W);
  if (edges.e) right = Math.max(Math.min(right + dx, bounds.width - DOCK_MARGIN), left + GOALS_DOCK_MIN_W);
  if (edges.n) top = Math.min(Math.max(top + dy, bounds.minTop), bottom - GOALS_DOCK_MIN_H);
  if (edges.s) bottom = Math.max(Math.min(bottom + dy, bounds.height - DOCK_MARGIN), top + GOALS_DOCK_MIN_H);
  return clampGoalsBox({ left, top, width: right - left, height: bottom - top }, bounds);
}

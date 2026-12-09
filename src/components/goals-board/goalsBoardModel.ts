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

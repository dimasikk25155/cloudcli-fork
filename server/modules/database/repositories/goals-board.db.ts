/**
 * «Доска целей»: goals and tasks of one user. A row never grants access to
 * the project or chat it names; the service re-checks access on every read.
 */

import { getConnection } from '@/modules/database/connection.js';

export type GoalRow = {
  id: string;
  user_id: number;
  text: string;
  project_id: string | null;
  session_id: string | null;
  position: number;
  created_at: string;
  done_at: string | null;
};

export const goalsBoardDb = {
  listOpen(userId: number): GoalRow[] {
    return getConnection()
      .prepare('SELECT * FROM goals_board WHERE user_id = ? AND done_at IS NULL ORDER BY position, created_at, id')
      .all(userId) as GoalRow[];
  },

  listDone(userId: number, limit: number): GoalRow[] {
    return getConnection()
      .prepare('SELECT * FROM goals_board WHERE user_id = ? AND done_at IS NOT NULL ORDER BY done_at DESC, id LIMIT ?')
      .all(userId, limit) as GoalRow[];
  },

  get(id: string): GoalRow | undefined {
    return getConnection().prepare('SELECT * FROM goals_board WHERE id = ?').get(id) as GoalRow | undefined;
  },

  countOpen(userId: number): number {
    const row = getConnection()
      .prepare('SELECT COUNT(*) AS n FROM goals_board WHERE user_id = ? AND done_at IS NULL')
      .get(userId) as { n: number };
    return row.n;
  },

  /** New goals go to the bottom of the board. */
  create(row: Omit<GoalRow, 'position' | 'done_at'>): void {
    const db = getConnection();
    const next = db
      .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM goals_board WHERE user_id = ?')
      .get(row.user_id) as { n: number };
    db.prepare(
      'INSERT INTO goals_board (id, user_id, text, project_id, session_id, position, created_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
    ).run(row.id, row.user_id, row.text, row.project_id, row.session_id, next.n, row.created_at);
  },

  update(id: string, fields: { text?: string; project_id?: string | null; session_id?: string | null; done_at?: string | null }): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [column, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(value);
    }
    if (sets.length === 0) return;
    getConnection().prepare(`UPDATE goals_board SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  },

  /** «Наверх»: the goal gets a position before every other goal of the user. */
  moveToTop(userId: number, id: string): void {
    const db = getConnection();
    const first = db
      .prepare('SELECT COALESCE(MIN(position), 0) - 1 AS n FROM goals_board WHERE user_id = ?')
      .get(userId) as { n: number };
    db.prepare('UPDATE goals_board SET position = ? WHERE id = ?').run(first.n, id);
  },

  /** A goal returned from «Сделано» goes back to the bottom of the board. */
  moveToBottom(userId: number, id: string): void {
    const db = getConnection();
    const last = db
      .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM goals_board WHERE user_id = ?')
      .get(userId) as { n: number };
    db.prepare('UPDATE goals_board SET position = ? WHERE id = ?').run(last.n, id);
  },

  remove(id: string): void {
    getConnection().prepare('DELETE FROM goals_board WHERE id = ?').run(id);
  },
};

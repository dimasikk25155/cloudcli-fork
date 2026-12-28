import { constants as fsConstants } from 'node:fs';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';

import { AppError } from '@/shared/utils.js';

/**
 * «Перенести чат в другой проект» (30.11, просьба Димы: личные разовые чаты
 * копились в общей папке, а это по факту отдельный проект).
 *
 * Перенос честный: агент продолжает ТОТ ЖЕ разговор, но уже в папке нового
 * проекта. Для этого мало поменять строку в базе — сторож диска
 * (sessions-watcher) при следующей записи переписки прочтёт cwd из файла и
 * вернул бы чат обратно. Поэтому каждый движок переносится своим способом:
 *
 *   claude — `~/.claude/projects/<папка-проекта>/<id>.jsonl` (+ `<id>/` с
 *            помощниками) переезжает в папку нового проекта, поле `cwd` в
 *            строках переписки заменяется. Claude Code ищет переписку для
 *            `--resume` в папке текущего cwd — без переезда продолжить нельзя.
 *   codex  — файл остаётся на месте (папки по датам), в нём меняется `cwd`.
 *   grok   — папка `~/.grok/sessions/<cwd в URL-кодировке>/<id>/` переезжает,
 *            в `summary.json` меняется `info.cwd`.
 *   gemini — переписка Antigravity (`brain/<id>/`) привязана к UUID, а не к
 *            папке проекта; в `conversation_summaries.db` обновляется
 *            `workspace_uris`, а следующий ход `agy --conversation` идёт уже
 *            с новым cwd.
 * Остальные движки (Cursor, Kimi, OpenCode…) — отказ: их хранилище не
 * проверено, а сломанная переписка хуже, чем чат в «чужой» папке.
 *
 * Не переносим, если у самого чата или у любого связанного с ним чата:
 * идёт прогон (включая удержанный Claude между ходами — процесс живёт в старой
 * папке), идёт авто-перенос (`collecting`/`creating`), есть сообщение в
 * очереди или неподдерживаемый движок.
 *
 * Связанные чаты (эстафета, треды, /btw — вся цепочка/дерево целиком,
 * включая архивные звенья) переезжают в новый проект вместе: связи в Neo3
 * живут только внутри одного проекта.
 *
 * Порядок записи — сначала проверяем всю группу до первого касания диска,
 * потом переносим файлы с записью отката на каждый шаг (новое пишется во
 * временный `*.tmp`, его сторож не видит), потом обновляем базу одной
 * транзакцией, и только после коммита удаляем старые файлы Claude и рассылаем
 * `session_upserted`. Сорвалось посередине — диск откатывается, старая
 * переписка цела.
 */

export const MOVABLE_PROVIDERS = ['claude', 'codex', 'grok', 'gemini'] as const;
type MovableProvider = (typeof MOVABLE_PROVIDERS)[number];

export type MoveSessionRow = {
  session_id: string;
  provider: string;
  provider_session_id: string | null;
  project_path: string | null;
  jsonl_path: string | null;
};

export type MoveTargetProject = { project_id: string; project_path: string };

export type SessionMoveDependencies = {
  getSession: (sessionId: string) => MoveSessionRow | null;
  getProjectById: (projectId: string) => MoveTargetProject | null;
  isProcessing: (sessionId: string) => boolean;
  hasQueuedMessage: (sessionId: string) => boolean;
  hasActiveRelay?: (sessionId: string) => boolean;
  relatedSessionIds: (sessionId: string) => string[];
  /** Папка переписок Claude, где уже лежат чаты этого проекта (если есть). */
  existingClaudeDirFor: (projectPath: string) => string | null;
  moveInDb: (sessionId: string, projectPath: string, jsonlPath: string | null) => void;
  updateAttentionProject: (sessionId: string, projectId: string) => void;
  runInTransaction?: <T>(fn: () => T) => T;
  broadcast: (sessionId: string) => void;
  claudeProjectsRoot: string;
  grokSessionsRoot: string;
  geminiHome?: string;
};

export type MoveSessionResult = {
  sessionId: string;
  provider: string;
  fromProjectPath: string;
  toProjectId: string;
  toProjectPath: string;
  jsonlPath: string | null;
  movedSessionIds: string[];
};

const fail = (message: string, code: string, statusCode = 409): never => {
  throw new AppError(message, { code, statusCode });
};

const isMovable = (provider: string): provider is MovableProvider =>
  (MOVABLE_PROVIDERS as readonly string[]).includes(provider);

/** Как Claude Code называет папку проекта: всё, кроме латиницы и цифр, — «-». */
export function claudeProjectDirName(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Как Grok называет папку проекта: cwd в URL-кодировке (`/` → `%2F`). */
export function grokProjectDirName(projectPath: string): string {
  return encodeURIComponent(projectPath);
}

/**
 * Заменяет cwd в строках JSONL. Строка меняется, только если в ней РОВНО
 * старый путь в поле `cwd` (у Claude — на верхнем уровне, у Codex — в
 * `payload`); остальные строки, включая битые, остаются байт в байт.
 */
export function rewriteJsonlCwd(content: string, fromPath: string, toPath: string): { content: string; changed: number } {
  let changed = 0;
  const lines = content.split('\n').map((line) => {
    if (!line.includes('"cwd"')) return line;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return line;
    }
    if (!parsed || typeof parsed !== 'object') return line;
    const record = parsed as Record<string, unknown>;
    let touched = false;
    if (record.cwd === fromPath) {
      record.cwd = toPath;
      touched = true;
    }
    const payload = record.payload;
    if (payload && typeof payload === 'object' && (payload as Record<string, unknown>).cwd === fromPath) {
      (payload as Record<string, unknown>).cwd = toPath;
      touched = true;
    }
    if (!touched) return line;
    changed += 1;
    return JSON.stringify(record);
  });
  return { content: lines.join('\n'), changed };
}

const exists = async (target: string): Promise<boolean> => {
  try {
    await access(target, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
};

/** Пишет файл целиком под временным именем `*.tmp` и ставит на место одним rename. */
async function writeAtomically(target: string, content: string): Promise<void> {
  const temp = `${target}.move-${process.pid}-${Date.now()}.tmp`;
  try {
    await writeFile(temp, content, 'utf8');
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

type Rollback = () => Promise<void>;

const MAX_LINKED_GROUP_SIZE = 500;

export function createSessionMoveService(deps: SessionMoveDependencies) {
  const collectLinkedGroup = (root: MoveSessionRow, toPath: string): MoveSessionRow[] => {
    const fromResolved = root.project_path ? path.resolve(root.project_path) : '';
    const toResolved = path.resolve(toPath);
    const seen = new Set<string>([root.session_id]);
    const queue: MoveSessionRow[] = [root];
    const group: MoveSessionRow[] = [root];

    while (queue.length > 0 && group.length < MAX_LINKED_GROUP_SIZE) {
      const current = queue.shift()!;
      for (const neighborId of deps.relatedSessionIds(current.session_id)) {
        if (seen.has(neighborId)) continue;
        seen.add(neighborId);
        const neighbor = deps.getSession(neighborId);
        if (!neighbor) continue;
        const neighborResolved = neighbor.project_path ? path.resolve(neighbor.project_path) : '';
        // Связи в Neo3 живут только в одном проекте: чужие и уже перенесённые не трогаем.
        if (fromResolved && neighborResolved && neighborResolved !== fromResolved) continue;
        if (neighborResolved && neighborResolved === toResolved) continue;
        queue.push(neighbor);
        group.push(neighbor);
        if (group.length >= MAX_LINKED_GROUP_SIZE) break;
      }
    }

    return group;
  };

  const moveClaude = async (
    row: MoveSessionRow,
    fromPath: string,
    toPath: string,
    claudeTargetDir: string,
    rollbacks: Rollback[],
    oldClaudeFiles: string[],
  ): Promise<string | null> => {
    const oldFile = row.jsonl_path;
    if (!oldFile || !(await exists(oldFile))) return null;

    const baseName = path.basename(oldFile);
    const newFile = path.join(claudeTargetDir, baseName);
    if (path.resolve(newFile) === path.resolve(oldFile)) return oldFile;
    if (await exists(newFile)) {
      fail('В папке нового проекта уже есть переписка с таким id — перенос остановлен.', 'MOVE_TARGET_EXISTS');
    }

    await mkdir(claudeTargetDir, { recursive: true });
    const original = await readFile(oldFile, 'utf8');
    const { content } = rewriteJsonlCwd(original, fromPath, toPath);
    await writeAtomically(newFile, content);
    rollbacks.push(() => rm(newFile, { force: true }));

    // Помощники и вложения чата лежат рядом папкой `<id>/`.
    const oldSide = path.join(path.dirname(oldFile), baseName.replace(/\.jsonl$/, ''));
    const newSide = path.join(claudeTargetDir, baseName.replace(/\.jsonl$/, ''));
    if (oldSide !== oldFile && (await exists(oldSide)) && !(await exists(newSide))) {
      await rename(oldSide, newSide);
      rollbacks.push(() => rename(newSide, oldSide));
    }
    oldClaudeFiles.push(oldFile);
    return newFile;
  };

  const moveCodex = async (
    row: MoveSessionRow,
    fromPath: string,
    toPath: string,
    rollbacks: Rollback[],
  ): Promise<string | null> => {
    const file = row.jsonl_path;
    if (!file || !(await exists(file))) return null;
    const original = await readFile(file, 'utf8');
    const { content, changed } = rewriteJsonlCwd(original, fromPath, toPath);
    if (changed > 0) {
      await writeAtomically(file, content);
      rollbacks.push(() => writeAtomically(file, original));
    }
    return file;
  };

  const moveGrok = async (
    row: MoveSessionRow,
    fromPath: string,
    toPath: string,
    rollbacks: Rollback[],
  ): Promise<string | null> => {
    const file = row.jsonl_path;
    if (!file || !(await exists(file))) return null;
    const oldDir = path.dirname(file);
    const newParent = path.join(deps.grokSessionsRoot, grokProjectDirName(toPath));
    const newDir = path.join(newParent, path.basename(oldDir));
    if (path.resolve(newDir) !== path.resolve(oldDir)) {
      if (await exists(newDir)) {
        fail('В папке нового проекта уже есть сессия Grok с таким id — перенос остановлен.', 'MOVE_TARGET_EXISTS');
      }
      await mkdir(newParent, { recursive: true });
      await rename(oldDir, newDir);
      rollbacks.push(() => rename(newDir, oldDir));
    }
    const summaryPath = path.join(newDir, 'summary.json');
    if (await exists(summaryPath)) {
      try {
        const originalSummary = await readFile(summaryPath, 'utf8');
        const summary = JSON.parse(originalSummary) as Record<string, unknown>;
        const info = (summary.info && typeof summary.info === 'object' ? summary.info : {}) as Record<string, unknown>;
        if (info.cwd === fromPath || typeof info.cwd !== 'string') {
          summary.info = { ...info, cwd: toPath };
          await writeAtomically(summaryPath, JSON.stringify(summary, null, 2));
          rollbacks.push(() => writeAtomically(summaryPath, originalSummary));
        }
      } catch {
        // Нечитаемый summary.json: сторож не проиндексирует его и без нас;
        // папка уже на новом месте, путь в базе обновится ниже.
      }
    }
    return path.join(newDir, path.basename(file));
  };

  const moveGemini = async (
    row: MoveSessionRow,
    toPath: string,
    rollbacks: Rollback[],
  ): Promise<string | null> => {
    const conversationId = row.provider_session_id || row.session_id;
    const geminiHome = deps.geminiHome;
    if (conversationId && geminiHome) {
      const workspaceUris = JSON.stringify([pathToFileURL(toPath).href]);
      for (const engineDir of ['antigravity-cli', 'antigravity'] as const) {
        const dbPath = path.join(geminiHome, engineDir, 'conversation_summaries.db');
        if (!(await exists(dbPath))) continue;
        let db: Database.Database | null = null;
        try {
          db = new Database(dbPath, { fileMustExist: true, timeout: 2_000 });
          const existing = db.prepare(
            'SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?',
          ).get(conversationId) as { workspace_uris: string } | undefined;
          if (!existing) continue;
          const previousUris = existing.workspace_uris;
          db.prepare(
            'UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?',
          ).run(workspaceUris, conversationId);
          if (previousUris !== workspaceUris) {
            rollbacks.push(async () => {
              let revertDb: Database.Database | null = null;
              try {
                revertDb = new Database(dbPath, { fileMustExist: true, timeout: 2_000 });
                revertDb.prepare(
                  'UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?',
                ).run(previousUris, conversationId);
              } finally {
                revertDb?.close();
              }
            });
          }
        } catch {
          // Non-fatal: GeminiSessionSynchronizer prefers mapped project_path in Neo3 DB.
        } finally {
          db?.close();
        }
      }
    }
    return row.jsonl_path;
  };

  return {
    async moveSession(sessionId: string, targetProjectId: string): Promise<MoveSessionResult> {
      const row = deps.getSession(sessionId);
      if (!row) fail('Чат не найден.', 'SESSION_NOT_FOUND', 404);
      const session = row as MoveSessionRow;

      const target = deps.getProjectById(targetProjectId);
      if (!target) fail('Проект не найден.', 'PROJECT_NOT_FOUND', 404);
      const targetProject = target as MoveTargetProject;

      const fromPath = session.project_path ?? '';
      const toPath = targetProject.project_path;
      if (fromPath && path.resolve(fromPath) === path.resolve(toPath)) {
        fail('Чат уже в этом проекте.', 'SAME_PROJECT', 400);
      }

      const group = collectLinkedGroup(session, toPath);
      for (const member of group) {
        const isRoot = member.session_id === session.session_id;
        if (!isMovable(member.provider)) {
          if (isRoot) {
            fail('Чаты этого движка переносить пока нельзя — только Claude, Codex, Grok и Gemini.', 'MOVE_UNSUPPORTED');
          }
          fail(
            'Среди связанных чатов есть движок, который пока не переносится — только Claude, Codex, Grok и Gemini.',
            'LINKED_MOVE_UNSUPPORTED',
          );
        }
        if (deps.isProcessing(member.session_id)) {
          if (isRoot) {
            fail('Чат сейчас работает — перенести можно, когда он закончит.', 'SESSION_RUNNING');
          }
          fail(
            'Связанный чат (эстафета или тред) сейчас работает — перенести можно, когда он закончит.',
            'LINKED_SESSION_RUNNING',
          );
        }
        if (deps.hasActiveRelay?.(member.session_id)) {
          fail('Сейчас идёт эстафета чата — перенести можно, когда она закончится.', 'RELAY_IN_PROGRESS');
        }
        if (deps.hasQueuedMessage(member.session_id)) {
          if (isRoot) {
            fail('У чата есть сообщение в очереди — сначала отправь или убери его.', 'SESSION_QUEUED');
          }
          fail(
            'У связанного чата есть сообщение в очереди — сначала отправь или убери его.',
            'LINKED_SESSION_QUEUED',
          );
        }
      }

      if (!(await exists(toPath))) {
        fail('Папки проекта нет на диске — перенос остановлен.', 'PROJECT_DIR_MISSING');
      }

      // Предварительно проверяем коллизии на диске по всей группе до первой записи.
      const claudeTargetDir = deps.existingClaudeDirFor(toPath)
        ?? path.join(deps.claudeProjectsRoot, claudeProjectDirName(toPath));
      const plannedClaudeFiles = new Set<string>();
      const plannedGrokDirs = new Set<string>();
      for (const member of group) {
        const memberFrom = member.project_path ?? fromPath;
        if (!memberFrom || !member.jsonl_path) continue;
        if (member.provider === 'claude' && (await exists(member.jsonl_path))) {
          const newFile = path.resolve(path.join(claudeTargetDir, path.basename(member.jsonl_path)));
          if (newFile !== path.resolve(member.jsonl_path)) {
            if (plannedClaudeFiles.has(newFile) || (await exists(newFile))) {
              fail('В папке нового проекта уже есть переписка с таким id — перенос остановлен.', 'MOVE_TARGET_EXISTS');
            }
            plannedClaudeFiles.add(newFile);
          }
        } else if (member.provider === 'grok' && (await exists(member.jsonl_path))) {
          const oldDir = path.dirname(member.jsonl_path);
          const newDir = path.resolve(
            path.join(deps.grokSessionsRoot, grokProjectDirName(toPath), path.basename(oldDir)),
          );
          if (newDir !== path.resolve(oldDir)) {
            if (plannedGrokDirs.has(newDir) || (await exists(newDir))) {
              fail('В папке нового проекта уже есть сессия Grok с таким id — перенос остановлен.', 'MOVE_TARGET_EXISTS');
            }
            plannedGrokDirs.add(newDir);
          }
        }
      }

      const rollbacks: Rollback[] = [];
      const oldClaudeFiles: string[] = [];
      const movedEntries: Array<{ session: MoveSessionRow; jsonlPath: string | null }> = [];

      try {
        for (const member of group) {
          const memberFrom = member.project_path ?? fromPath;
          let jsonlPath: string | null = member.jsonl_path;
          if (memberFrom) {
            const provider = member.provider as MovableProvider;
            const moved = provider === 'claude'
              ? await moveClaude(member, memberFrom, toPath, claudeTargetDir, rollbacks, oldClaudeFiles)
              : provider === 'codex'
                ? await moveCodex(member, memberFrom, toPath, rollbacks)
                : provider === 'grok'
                  ? await moveGrok(member, memberFrom, toPath, rollbacks)
                  : await moveGemini(member, toPath, rollbacks);
            jsonlPath = moved ?? member.jsonl_path;
          }
          movedEntries.push({ session: member, jsonlPath });
        }

        const commitDb = () => {
          for (const entry of movedEntries) {
            deps.moveInDb(entry.session.session_id, toPath, entry.jsonlPath);
            deps.updateAttentionProject(entry.session.session_id, targetProject.project_id);
          }
        };
        if (deps.runInTransaction) {
          deps.runInTransaction(commitDb);
        } else {
          commitDb();
        }
      } catch (error) {
        for (const undo of rollbacks.reverse()) {
          await undo().catch(() => {});
        }
        throw error;
      }

      // Старые переписки Claude удаляются последними: новые уже на месте и в базе.
      for (const oldFile of oldClaudeFiles) {
        await rm(oldFile, { force: true });
      }

      for (const entry of movedEntries) {
        deps.broadcast(entry.session.session_id);
      }

      return {
        sessionId: session.session_id,
        provider: session.provider,
        fromProjectPath: fromPath,
        toProjectId: targetProject.project_id,
        toProjectPath: toPath,
        jsonlPath: movedEntries[0]?.jsonlPath ?? session.jsonl_path,
        movedSessionIds: movedEntries.map((entry) => entry.session.session_id),
      };
    },
  };
}

export type SessionMoveService = ReturnType<typeof createSessionMoveService>;

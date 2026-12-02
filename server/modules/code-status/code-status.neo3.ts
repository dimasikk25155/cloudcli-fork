import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { LIST_LIMIT, runGit } from '@/modules/code-status/code-status.git.js';
import type { CodeStatusNeo3, CodeStatusNeo3Side } from '../../../shared/code-status.js';

/**
 * «Не доехало»: какие правки самого Neo3 ещё не работают.
 *
 * Работающий сервер — сборка `dist-server`, загруженная при старте процесса;
 * работающий интерфейс — `dist/` (сервер отдаёт его с диска, перезапуск не
 * нужен). Файл исходников «не доехал», если он отличается от состояния git на
 * момент той сборки И изменён на диске после неё. Двойное условие отсекает
 * шум: переключение веток трогает время файлов без изменений (нет разницы с
 * git), а правка, которую собрали до коммита, старше сборки.
 */

export type Neo3DeliveryInput = {
  /** Корень работающего форка (там лежат `dist-server/` и `dist/`). */
  forkRoot: string;
  /** Когда запущен процесс сервера, мс. */
  startedAt: number;
};

/** Секунды запаса: время файлов и коммитов округляется по-разному. */
const SLACK_MS = 2_000;

const SERVER_PATHS = ['server', 'shared'];
const CLIENT_PATHS = ['src', 'shared', 'public', 'index.html'];

/** Тесты и заметки в работающий Neo3 не попадают — их правка ничего не ждёт. */
export function isShippedSource(file: string): boolean {
  if (/(^|\/)tests?\//.test(file) || /\.test\.[cm]?[jt]sx?$/.test(file)) return false;
  return !/\.md$/i.test(file);
}

function mtimeMs(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function lines(output: string): string[] {
  return output.split('\n').map((line) => line.trim()).filter(Boolean);
}

/** Файлы `paths`, изменённые после сборки `builtAt` (весь список). */
async function pendingSince(forkRoot: string, builtAt: number, paths: string[]): Promise<string[]> {
  const base = await runGit(forkRoot, ['rev-list', '-1', `--before=@${Math.floor(builtAt / 1000)}`, 'HEAD']);
  const baseSha = base.ok ? base.stdout.trim() : '';
  const changed = new Set<string>();
  if (baseSha) {
    const diff = await runGit(forkRoot, ['diff', '--name-only', baseSha, '--', ...paths]);
    for (const file of lines(diff.stdout)) changed.add(file);
  }
  const untracked = await runGit(forkRoot, ['ls-files', '--others', '--exclude-standard', '--', ...paths]);
  for (const file of lines(untracked.stdout)) changed.add(file);

  const files = [...changed]
    .filter(isShippedSource)
    .filter((file) => {
      const changedAt = mtimeMs(path.join(forkRoot, file));
      // Удалённый файл тоже не доехал: сборка его ещё содержит.
      return changedAt === null ? Boolean(baseSha) : changedAt > builtAt + SLACK_MS;
    })
    .sort();
  return files;
}

function side(files: string[]): CodeStatusNeo3Side {
  return { pending: files.length, files: files.slice(0, LIST_LIMIT) };
}

/** Проект — сам форк или папка, в которой он лежит (штаб `claude agent`). */
export function isNeo3Project(projectPath: string, forkRoot: string): boolean {
  try {
    const project = realpathSync(projectPath);
    const fork = realpathSync(forkRoot);
    const relative = path.relative(project, fork);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  } catch {
    return false;
  }
}

/** Корень работающего форка: папка процесса, если в ней лежит собранный сервер. */
export function runningForkRoot(cwd = process.cwd()): string | null {
  return existsSync(path.join(cwd, 'dist-server', 'server', 'index.js')) ? cwd : null;
}

export async function readNeo3Delivery({ forkRoot, startedAt }: Neo3DeliveryInput): Promise<CodeStatusNeo3 | null> {
  const serverBuiltAt = mtimeMs(path.join(forkRoot, 'dist-server', 'server', 'index.js'));
  if (serverBuiltAt === null) return null;
  // Пересобрали после старта — работает прежняя сборка: считаем от старта процесса.
  const restartPending = serverBuiltAt > startedAt + SLACK_MS;
  const serverRef = restartPending ? startedAt : serverBuiltAt;
  const clientBuiltAt = mtimeMs(path.join(forkRoot, 'dist', 'index.html'));

  const [server, client] = await Promise.all([
    pendingSince(forkRoot, serverRef, SERVER_PATHS),
    clientBuiltAt === null ? Promise.resolve([]) : pendingSince(forkRoot, clientBuiltAt, CLIENT_PATHS),
  ]);
  return {
    total: new Set([...server, ...client]).size,
    server: side(server),
    restartPending,
    client: side(client),
    serverStartedAt: new Date(startedAt).toISOString(),
    clientBuiltAt: clientBuiltAt === null ? null : new Date(clientBuiltAt).toISOString(),
  };
}

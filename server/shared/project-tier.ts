import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// «Проекты на T7»: a project folder that mac-disk moved to the external disk is
// left on the Mac as a symlink. Before an engine starts in it, the folder is
// brought back by `t7-tier.py restore`, and the chat is told about it.

export type EnsureProjectLocalResult = { ok: true } | { ok: false; message: string };

type ExecFileCallback = (error: unknown, result?: { stdout: string; stderr: string } | string) => void;
export type ExecFileImpl = (
  file: string,
  args: string[],
  options: { timeout: number },
  callback: ExecFileCallback,
) => unknown;

export type ProjectTierDeps = { execFileImpl?: ExecFileImpl };

const RESTORE_TIMEOUT_MS = 15 * 60 * 1000;
const EXIT_T7_NOT_MOUNTED = 4;
export const T7_NOT_MOUNTED_MESSAGE = 'Проект на T7, а T7 не подключён — подключи диск';

function scriptPath(): string {
  return process.env.NEO3_T7_TIER_SCRIPT
    || path.join(os.homedir(), '.claude', 'local-plugins', 'mac-disk', 'scripts', 't7-tier.py');
}

/** True when the project folder is a link to T7 and the feature is on (sync: ordinary projects must not pay an await). */
export function isProjectLink(projectPath: string): boolean {
  if (process.env.NEO3_T7_TIER === 'off' || !projectPath) return false;
  try {
    return lstatSync(projectPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function runRestore(
  execFileImpl: ExecFileImpl,
  projectPath: string,
): Promise<{ error: unknown; stdout: string }> {
  return new Promise((resolve) => {
    execFileImpl(
      '/usr/bin/python3',
      [scriptPath(), 'restore', projectPath, '--json'],
      { timeout: RESTORE_TIMEOUT_MS },
      (error, result) => {
        const stdout = typeof result === 'string' ? result : result?.stdout ?? '';
        resolve({ error, stdout: String(stdout) });
      },
    );
  });
}

export async function ensureProjectLocal(
  projectPath: string,
  notify: (text: string) => void,
  deps: ProjectTierDeps = {},
): Promise<EnsureProjectLocalResult> {
  if (process.env.NEO3_T7_TIER === 'off' || !projectPath || !isProjectLink(projectPath)) {
    return { ok: true };
  }
  const execFileImpl = deps.execFileImpl ?? (execFile as unknown as ExecFileImpl);
  notify('Проект на T7 — возвращаю на мак…');
  const { error, stdout } = await runRestore(execFileImpl, projectPath);

  let parsed: { restored?: unknown; seconds?: unknown; message?: unknown } = {};
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // No verdict from the script: the generic texts below apply.
  }
  const scriptMessage = typeof parsed.message === 'string' && parsed.message ? parsed.message : null;

  if (error) {
    const info = error as { code?: unknown; killed?: boolean; signal?: unknown };
    if (info.code === EXIT_T7_NOT_MOUNTED) return { ok: false, message: T7_NOT_MOUNTED_MESSAGE };
    if (info.killed || info.signal) {
      return { ok: false, message: 'Возврат проекта с T7 не уложился в 15 мин — проверь диск и повтори' };
    }
    return { ok: false, message: scriptMessage ?? 'Не удалось вернуть проект с T7 — проверь диск и повтори' };
  }

  // Exit 0 without `restored`: the folder was already back (a race since lstat) — not a failure.
  if (parsed.restored !== true) return { ok: true };
  const seconds = Math.round(Number(parsed.seconds) || 0);
  notify(`Проект был на T7 — вернул на мак (${seconds} с). Зависимости (node_modules и т. п.) поставь заново перед сборкой.`);
  return { ok: true };
}

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getFilePreviewService } from '../file-preview/index.js';

import { createFileOpenRoutes } from './file-open.routes.js';
import { createFileOpenService } from './file-open.service.js';
import { createWindowsFileSource, type WindowsExec } from './windows-source.js';

/** Real `ssh`: an array of arguments, no shell; a timeout kills it and rejects. */
const execSsh: WindowsExec = (file, args, { timeoutMs, maxBuffer }) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: timeoutMs, maxBuffer, encoding: 'buffer', windowsHide: true }, (error, stdout, stderr) => {
    const failure = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; code?: unknown }) | null;
    if (failure && (failure.killed || failure.signal || typeof failure.code !== 'number')) {
      reject(failure);
      return;
    }
    resolve({ stdout: stdout as Buffer, stderr: String(stderr ?? ''), code: failure ? Number(failure.code) : 0 });
  });
});

/**
 * Production wiring of «открыть файл где угодно»: the shared preview grant
 * table (served by `/api/file-preview`), `ssh windows` with a cache in
 * `~/.cloudcli/file-open-cache`, `/Volumes/<name>` as the mount check.
 * `searchRoots` is the chat path resolver's `getSearchRoots`.
 */
export function createFileOpenRouter({ searchRoots }: { searchRoots: (user: { id: number; role?: string }, projectRoot: string) => Promise<string[]> | string[] }) {
  const home = os.homedir();
  const windows = createWindowsFileSource({ exec: execSsh, cacheDir: path.join(home, '.cloudcli', 'file-open-cache') });
  // Periodically sweep Windows preview cache (>24h) even if no new file is fetched.
  setTimeout(() => { void windows.prune(); }, 30_000).unref();
  setInterval(() => { void windows.prune(); }, 6 * 60 * 60_000).unref();
  const service = createFileOpenService({
    searchRoots,
    isMounted: (volume) => existsSync(path.join('/Volumes', volume)),
    windows,
    previews: getFilePreviewService(),
    home,
  });
  return createFileOpenRoutes({ service });
}

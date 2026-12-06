import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { FILE_OPEN_WINDOWS_LIMIT_BYTES } from '../../../shared/file-open.js';

/**
 * Files on Windows (`ssh windows`): a stat first, then — only if the file is
 * within the limit — its bytes as base64, cached on the Mac by path + mtime.
 * PowerShell goes through `-EncodedCommand` (UTF-16LE base64), so Cyrillic and
 * spaces in paths reach Windows intact and no shell ever sees the path.
 */
export type WindowsFetch =
  | { ok: true; localPath: string; size: number; mtime: number }
  | { ok: false; reason: 'offline' | 'not_found' | 'too_large' | 'error'; size?: number; message?: string };

export type WindowsExec = (file: string, args: string[], opts: { timeoutMs: number; maxBuffer: number }) => Promise<{ stdout: Buffer; stderr: string; code: number }>;

const CACHE_MAX_AGE_MS = 24 * 60 * 60_000;
const STAT_TIMEOUT_MS = 20_000;
const BYTES_TIMEOUT_MS = 180_000;
/** ssh exits 255 when it cannot reach or authenticate to the host. */
const SSH_UNREACHABLE = 255;
const BYTES_BEGIN = 'NEO3B64:';
const BYTES_END = ':NEO3END';

/**
 * PowerShell single-quoted literal. PowerShell ends it on any of five single
 * quotes — `'` and the typographic U+2018–U+201B — so each is doubled; nothing
 * else is special inside such a literal.
 */
const psLiteral = (value: string) => `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, (quote) => quote + quote)}'`;
const encodeCommand = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

const statScript = (winPath: string) => [
  `$p = ${psLiteral(winPath)}`,
  'if (Test-Path -LiteralPath $p -PathType Leaf) {',
  '  $i = Get-Item -LiteralPath $p',
  '  $m = [DateTimeOffset]::new($i.LastWriteTimeUtc).ToUnixTimeMilliseconds()',
  '  [Console]::Out.Write((@{ exists = $true; size = $i.Length; mtime = $m } | ConvertTo-Json -Compress))',
  '} else { [Console]::Out.Write(\'{"exists":false}\') }',
].join('\n');

const bytesScript = (winPath: string) => [
  `$p = ${psLiteral(winPath)}`,
  `[Console]::Out.Write('${BYTES_BEGIN}' + [Convert]::ToBase64String([IO.File]::ReadAllBytes($p)) + '${BYTES_END}')`,
].join('\n');

/** `C:\Neo3 Файлы\a\b` → `<home>/Neo3 Файлы/a/b` (Syncthing mirror); other paths → null. */
export function windowsMirrorOnMac(winPath: string, home: string): string | null {
  const match = /^[A-Za-z]:[\\/]+([^\\/]+)((?:[\\/]+[^\\/]*)*)$/.exec(String(winPath ?? '').normalize('NFC'));
  if (!match || match[1].toLowerCase() !== 'neo3 файлы') return null;
  const parts = match[2].split(/[\\/]+/).filter(Boolean);
  if (parts.some((part) => part === '..' || part === '.')) return null;
  return path.join(home, 'Neo3 Файлы', ...parts);
}

const windowsName = (winPath: string) => winPath.split(/[\\/]/).filter(Boolean).pop() || 'file';

export function createWindowsFileSource(deps: {
  exec: WindowsExec;
  cacheDir: string;
  host?: string;
  limitBytes?: number;
  now?: () => number;
}): { fetch(winPath: string): Promise<WindowsFetch> } {
  const host = deps.host ?? 'windows';
  const limitBytes = deps.limitBytes ?? FILE_OPEN_WINDOWS_LIMIT_BYTES;
  const now = deps.now ?? Date.now;

  const run = async (script: string, timeoutMs: number, maxBuffer: number): Promise<{ ok: true; stdout: string } | { ok: false; failure: WindowsFetch }> => {
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host, 'powershell', '-NoProfile', '-EncodedCommand', encodeCommand(script)];
    let result: { stdout: Buffer; stderr: string; code: number };
    try {
      result = await deps.exec('ssh', args, { timeoutMs, maxBuffer });
    } catch (error) {
      const failure = error as { killed?: boolean; signal?: string | null; code?: unknown; message?: string };
      const timedOut = failure?.killed === true || Boolean(failure?.signal) || failure?.code === 'ETIMEDOUT';
      return { ok: false, failure: timedOut ? { ok: false, reason: 'offline' } : { ok: false, reason: 'error', message: String(failure?.message ?? error) } };
    }
    if (result.code === SSH_UNREACHABLE) return { ok: false, failure: { ok: false, reason: 'offline' } };
    if (result.code !== 0) return { ok: false, failure: { ok: false, reason: 'error', message: result.stderr.trim().slice(0, 300) || `код ${result.code}` } };
    return { ok: true, stdout: result.stdout.toString('utf8') };
  };

  /** Drops cache folders older than a day; a busy or vanished folder is skipped. */
  const pruneCache = async () => {
    let entries: string[];
    try {
      entries = await fs.readdir(deps.cacheDir);
    } catch {
      return;
    }
    await Promise.all(entries.map(async (entry) => {
      const folder = path.join(deps.cacheDir, entry);
      try {
        const stats = await fs.stat(folder);
        if (stats.isDirectory() && now() - stats.mtimeMs > CACHE_MAX_AGE_MS) await fs.rm(folder, { recursive: true, force: true });
      } catch {
        // Another request removed it first.
      }
    }));
  };

  return {
    async fetch(winPath) {
      const stat = await run(statScript(winPath), STAT_TIMEOUT_MS, 64 * 1024);
      if (!stat.ok) return stat.failure;
      const json = /\{[^{}]*\}/.exec(stat.stdout)?.[0];
      let info: { exists?: boolean; size?: unknown; mtime?: unknown };
      try {
        info = json ? JSON.parse(json) : {};
      } catch {
        info = {};
      }
      if (info.exists === false) return { ok: false, reason: 'not_found' };
      const size = Number(info.size);
      const mtime = Number(info.mtime);
      if (info.exists !== true || !Number.isFinite(size) || !Number.isFinite(mtime)) return { ok: false, reason: 'error', message: 'Windows ответила непонятно' };
      if (size > limitBytes) return { ok: false, reason: 'too_large', size };

      const folder = path.join(deps.cacheDir, createHash('sha1').update(`${winPath}\0${mtime}`).digest('hex'));
      const localPath = path.join(folder, windowsName(winPath));
      try {
        if ((await fs.stat(localPath)).size === size) return { ok: true, localPath, size, mtime };
      } catch {
        // Not cached yet.
      }

      const bytes = await run(bytesScript(winPath), BYTES_TIMEOUT_MS, Math.ceil(size * 4 / 3) + 64 * 1024);
      if (!bytes.ok) return bytes.failure;
      const begin = bytes.stdout.indexOf(BYTES_BEGIN);
      const end = bytes.stdout.indexOf(BYTES_END, begin + BYTES_BEGIN.length);
      if (begin < 0 || end < 0) return { ok: false, reason: 'error', message: 'Файл с Windows пришёл не целиком' };
      const content = Buffer.from(bytes.stdout.slice(begin + BYTES_BEGIN.length, end), 'base64');
      if (content.length !== size) return { ok: false, reason: 'error', message: 'Файл с Windows пришёл не целиком' };

      await pruneCache();
      await fs.mkdir(folder, { recursive: true });
      const temporary = `${localPath}.${process.pid}.${now()}.part`;
      await fs.writeFile(temporary, content);
      await fs.rename(temporary, localPath);
      return { ok: true, localPath, size, mtime };
    },
  };
}

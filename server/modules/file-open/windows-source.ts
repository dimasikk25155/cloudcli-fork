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
/** A row of a Windows folder listing (hidden and system items are not listed). */
export type WindowsFolderEntry = { name: string; isDir: boolean; size: number | null; mtime: number | null };

/** A file found by basename in Windows user folders (`Downloads`, `Neo3 Файлы`). */
export type WindowsSearchHit = { path: string; size: number; mtime: number };

export type WindowsFetch =
  | { ok: true; localPath: string; size: number; mtime: number; folder?: undefined }
  /** The path is a folder: its listing instead of bytes. */
  | { ok: true; folder: { entries: WindowsFolderEntry[]; truncated: boolean } }
  | { ok: false; reason: 'offline' | 'not_found' | 'too_large' | 'error'; size?: number; message?: string };

export type WindowsExec = (file: string, args: string[], opts: { timeoutMs: number; maxBuffer: number }) => Promise<{ stdout: Buffer; stderr: string; code: number }>;

const CACHE_MAX_AGE_MS = 24 * 60 * 60_000;
const STAT_TIMEOUT_MS = 20_000;
const SEARCH_TIMEOUT_MS = 12_000;
const BYTES_TIMEOUT_MS = 180_000;
/** ssh exits 255 when it cannot reach or authenticate to the host. */
const SSH_UNREACHABLE = 255;
const BYTES_BEGIN = 'NEO3B64:';
const BYTES_END = ':NEO3END';
const FOLDER_BEGIN = 'NEO3DIR:';
const SEARCH_BEGIN = 'NEO3FIND:';
/** A folder lists at most this many items; the rest is reported as truncated. */
export const WINDOWS_FOLDER_LIMIT = 500;
const WINDOWS_SEARCH_LIMIT = 20;
const WINDOWS_SEARCH_DEPTH = 4;
const WINDOWS_SEARCH_ROOTS = ['C:\\Users\\Администратор\\Downloads', 'C:\\Neo3 Файлы'];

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
  '} elseif (Test-Path -LiteralPath $p -PathType Container) {',
  // Hidden/system items (desktop.ini and the like) stay out: Get-ChildItem without -Force.
  '  $all = @(Get-ChildItem -LiteralPath $p -ErrorAction SilentlyContinue)',
  `  $rows = @($all | Sort-Object @{ e = { -not $_.PSIsContainer } }, Name | Select-Object -First ${WINDOWS_FOLDER_LIMIT} | ForEach-Object {`,
  '    $d = [bool]$_.PSIsContainer',
  '    @{ n = $_.Name; d = $d; s = $(if ($d) { $null } else { $_.Length }); m = [DateTimeOffset]::new($_.LastWriteTimeUtc).ToUnixTimeMilliseconds() }',
  '  })',
  '  $j = ConvertTo-Json -InputObject @{ total = $all.Count; entries = $rows } -Compress -Depth 4',
  // Names are Cyrillic: UTF-8 bytes as base64, so the console code page never touches them.
  `  [Console]::Out.Write('${FOLDER_BEGIN}' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)) + '${BYTES_END}')`,
  '} else { [Console]::Out.Write(\'{"exists":false}\') }',
].join('\n');

/** The listing part of the stat answer; null — not a listing or a broken one. */
function parseFolder(stdout: string): { entries: WindowsFolderEntry[]; truncated: boolean } | null {
  const begin = stdout.indexOf(FOLDER_BEGIN);
  if (begin < 0) return null;
  const end = stdout.indexOf(BYTES_END, begin + FOLDER_BEGIN.length);
  if (end < 0) return null;
  let data: { total?: unknown; entries?: unknown };
  try {
    data = JSON.parse(Buffer.from(stdout.slice(begin + FOLDER_BEGIN.length, end), 'base64').toString('utf8'));
  } catch {
    return null;
  }
  // PowerShell 5.1 may write a one-item array as the item itself, and none as null.
  const raw = data?.entries == null ? [] : Array.isArray(data.entries) ? data.entries : [data.entries];
  const entries: WindowsFolderEntry[] = [];
  for (const row of raw as Array<{ n?: unknown; d?: unknown; s?: unknown; m?: unknown }>) {
    if (!row || typeof row.n !== 'string' || !row.n || /[\\/]/.test(row.n)) continue;
    const size = Number(row.s);
    const mtime = Number(row.m);
    entries.push({
      name: row.n,
      isDir: row.d === true,
      size: row.d === true || row.s == null || !Number.isFinite(size) ? null : size,
      mtime: row.m == null || !Number.isFinite(mtime) ? null : mtime,
    });
  }
  const total = Number(data?.total);
  return { entries, truncated: Number.isFinite(total) && total > raw.length };
}

const bytesScript = (winPath: string) => [
  `$p = ${psLiteral(winPath)}`,
  `[Console]::Out.Write('${BYTES_BEGIN}' + [Convert]::ToBase64String([IO.File]::ReadAllBytes($p)) + '${BYTES_END}')`,
].join('\n');

const searchScript = (fileName: string, roots: string[]) => [
  `$target = ${psLiteral(fileName)}`,
  `$roots = @(${roots.map(psLiteral).join(', ')})`,
  '$hits = [System.Collections.Generic.List[object]]::new()',
  'function Walk([string]$dir, [int]$depth) {',
  `  if ($hits.Count -ge ${WINDOWS_SEARCH_LIMIT} -or -not (Test-Path -LiteralPath $dir -PathType Container)) { return }`,
  '  foreach ($item in @(Get-ChildItem -LiteralPath $dir -ErrorAction SilentlyContinue)) {',
  "    if ($item.Name.StartsWith('.') -or $item.Name -match '^(?i)(secret|credential)') { continue }",
  '    if ($item.PSIsContainer) {',
  `      if ($depth -lt ${WINDOWS_SEARCH_DEPTH}) { Walk $item.FullName ($depth + 1) }`,
  '    } elseif ($item.Name -ieq $target) {',
  '      $hits.Add(@{ p = $item.FullName; s = $item.Length; m = [DateTimeOffset]::new($item.LastWriteTimeUtc).ToUnixTimeMilliseconds() })',
  `      if ($hits.Count -ge ${WINDOWS_SEARCH_LIMIT}) { return }`,
  '    }',
  '  }',
  '}',
  'foreach ($r in $roots) { Walk $r 0 }',
  '$j = ConvertTo-Json -InputObject @{ hits = @($hits) } -Compress -Depth 4',
  `[Console]::Out.Write('${SEARCH_BEGIN}' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)) + '${BYTES_END}')`,
].join('\n');

function parseSearchHits(stdout: string, roots: string[]): WindowsSearchHit[] {
  const begin = stdout.indexOf(SEARCH_BEGIN);
  if (begin < 0) return [];
  const end = stdout.indexOf(BYTES_END, begin + SEARCH_BEGIN.length);
  if (end < 0) return [];
  let data: { hits?: unknown };
  try {
    data = JSON.parse(Buffer.from(stdout.slice(begin + SEARCH_BEGIN.length, end), 'base64').toString('utf8'));
  } catch {
    return [];
  }
  const raw = data?.hits == null ? [] : Array.isArray(data.hits) ? data.hits : [data.hits];
  const seenKeys = new Set<string>();
  const hits: WindowsSearchHit[] = [];
  for (const row of raw as Array<{ p?: unknown; s?: unknown; m?: unknown }>) {
    if (!row || typeof row.p !== 'string' || !row.p) continue;
    const size = Number(row.s);
    const mtime = Number(row.m);
    if (!Number.isFinite(size) || !Number.isFinite(mtime)) continue;
    const normalized = row.p.normalize('NFC');
    // Deduplicate identical subpaths between `Downloads\<folder>\<file>` and `C:\Neo3 Файлы\<folder>\<file>`.
    const lower = normalized.toLowerCase();
    const matchedRoot = roots.find((root) => {
      const r = root.normalize('NFC').toLowerCase();
      return lower.startsWith(`${r}\\`) || lower.startsWith(`${r}/`);
    });
    const relKey = matchedRoot
      ? `${lower.slice(matchedRoot.normalize('NFC').length + 1).replace(/\//g, '\\')}|${size}`
      : `${lower}|${size}`;
    if (seenKeys.has(relKey)) continue;
    seenKeys.add(relKey);
    hits.push({ path: normalized, size, mtime });
  }
  return hits;
}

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
  searchRoots?: string[];
  now?: () => number;
}): {
  fetch(winPath: string): Promise<WindowsFetch>;
  search(fileName: string): Promise<WindowsSearchHit[]>;
  prune(): Promise<void>;
} {
  const host = deps.host ?? 'windows';
  const limitBytes = deps.limitBytes ?? FILE_OPEN_WINDOWS_LIMIT_BYTES;
  const searchRoots = deps.searchRoots ?? WINDOWS_SEARCH_ROOTS;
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
      const stat = await run(statScript(winPath), STAT_TIMEOUT_MS, 4 * 1024 * 1024);
      if (!stat.ok) return stat.failure;
      if (stat.stdout.includes(FOLDER_BEGIN)) {
        const folder = parseFolder(stat.stdout);
        return folder ? { ok: true, folder } : { ok: false, reason: 'error', message: 'Windows ответила непонятно' };
      }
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
    async search(fileName) {
      const clean = String(fileName ?? '').trim();
      if (!clean || /[\\/\0]/.test(clean) || clean.startsWith('.') || /^(?:secret|credential)/i.test(clean)) {
        return [];
      }
      const out = await run(searchScript(clean, searchRoots), SEARCH_TIMEOUT_MS, 2 * 1024 * 1024);
      if (!out.ok) return [];
      return parseSearchHits(out.stdout, searchRoots);
    },
    prune: pruneCache,
  };
}

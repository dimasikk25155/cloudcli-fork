/**
 * «Открыть файл где угодно»: контракт `POST /api/projects/:projectId/file-open`
 * и вкладки рабочего стола вида `file`. Сервер (`server/modules/file-open`) и
 * клиент (`src/components/workbench/file-view`) берут типы и чистые функции
 * только отсюда.
 */

/** Где лежит найденный файл: на маке, на архивном диске (T7) или на Windows. */
export type FileOrigin = 'mac' | 'archive' | 'windows';

/** Как вкладка показывает файл. */
export type FileViewKind = 'html' | 'image' | 'pdf' | 'video' | 'audio' | 'markdown' | 'text' | 'binary';

export type FileOpenCandidate = {
  /** Как показать человеку: путь мака или Windows-путь `C:\…`. */
  path: string;
  name: string;
  /** Папка для подписи. */
  dir: string;
  origin: FileOrigin;
  size: number | null;
  /** ms */
  mtime: number | null;
  /** Внутри проекта чата (по realpath). */
  inProject: boolean;
};

export type FileOpenView = {
  kind: FileViewKind;
  /** `/api/file-preview/<token>/<rel>` — без авторизации, токен = доступ. */
  url: string;
  /** Тот же url + `?download=1`. */
  downloadUrl: string;
  expiresAt: number;
  /** Можно открыть в прежнем редакторе (мак/архив + текстовый вид). */
  editable: boolean;
};

/** Строка списка папки (пока — только папки Windows). */
export type FileFolderEntry = {
  name: string;
  /** Полный путь — его вкладка и спрашивает по клику. */
  path: string;
  isDir: boolean;
  size: number | null;
  /** ms */
  mtime: number | null;
};

export type FileFolderListing = {
  /** Путь папки, как его показать. */
  path: string;
  name: string;
  origin: FileOrigin;
  /** Папка выше; null — корень диска. */
  parent: string | null;
  /** Сначала папки, потом файлы, по имени. */
  entries: FileFolderEntry[];
  /** В папке больше строк, чем пришло. */
  truncated: boolean;
};

export type FileOpenResult =
  | { status: 'found'; requested: string; exact: boolean; file: FileOpenCandidate; view: FileOpenView; others: FileOpenCandidate[] }
  | { status: 'choose'; requested: string; candidates: FileOpenCandidate[] }
  | { status: 'folder'; requested: string; folder: FileFolderListing }
  | { status: 'not_found'; requested: string }
  | { status: 'archive_offline'; requested: string; volume: string }
  | { status: 'windows_offline'; requested: string }
  | { status: 'too_large'; requested: string; file: FileOpenCandidate; limitBytes: number }
  | { status: 'forbidden'; requested: string; message: string };

export const FILE_OPEN_WINDOWS_LIMIT_BYTES = 100 * 1024 * 1024;
export const FILE_OPEN_TEXT_LIMIT_BYTES = 2 * 1024 * 1024;

const KIND_BY_EXTENSION: Record<string, FileViewKind> = {};
const register = (kind: FileViewKind, extensions: string) => {
  for (const extension of extensions.split(',')) KIND_BY_EXTENSION[extension] = kind;
};
register('html', 'html,htm');
register('image', 'png,jpg,jpeg,gif,webp,avif,svg,ico,bmp');
register('pdf', 'pdf');
register('video', 'mp4,webm,mov,m4v');
register('audio', 'mp3,wav,ogg,oga,m4a,flac,aac,opus');
register('markdown', 'md,markdown');
register('text', 'txt,log,csv,tsv,json,jsonl,yaml,yml,toml,ini,xml,ts,tsx,js,jsx,mjs,cjs,py,rb,go,rs,java,kt,swift,c,h,cpp,hpp,cs,php,sh,zsh,bash,ps1,sql,css,scss,less,vue,svelte,conf,cfg');

/** Files known by their whole name rather than an extension. */
const TEXT_NAMES = new Set(['env.example', '.env.example', 'gitignore', '.gitignore', 'dockerfile', 'makefile']);

/** Вид просмотра по имени файла; неизвестное → `binary`. Принимает и путь мака, и Windows-путь. */
export function fileViewKindForPath(filePath: string): FileViewKind {
  const name = String(filePath ?? '').split(/[\\/]/).pop()!.toLowerCase();
  if (TEXT_NAMES.has(name) || name.endsWith('.env.example')) return 'text';
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return 'binary';
  return KIND_BY_EXTENSION[name.slice(dot + 1)] ?? 'binary';
}

/** `C:\…`, `c:/…` (любая буква диска) или UNC `\\server\…`. */
export function isWindowsPath(value: string): boolean {
  return typeof value === 'string' && (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value));
}

const FILE_LINE_SUFFIX = /(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)$/i;

/** Strips `:line(:col)` or `#L10(-L20)` line anchors from the end of a file reference. */
export function stripFileLineSuffix(value: string): string {
  return String(value ?? '').replace(FILE_LINE_SUFFIX, '');
}

/**
 * Unwraps a `file://` URI (`file:///Users/…`, `file://localhost/Users/…`,
 * `file:///C:/Users/…`, `file://C:/…`) into an ordinary Mac or Windows path.
 * Non-`file://` strings are returned untouched so literal `%20` in raw paths is preserved.
 */
export function unwrapFileUri(value: string, options?: { decode?: boolean }): string {
  const raw = String(value ?? '');
  const trimmed = raw.trim();
  const match = /^file:\/\/(?:localhost(?=\/|$))?(.*)$/i.exec(trimmed);
  if (!match) return raw;
  let rest = match[1];
  if (!rest || rest === '/') return raw;
  if (options?.decode !== false) {
    try {
      rest = decodeURIComponent(rest);
    } catch {
      // Keep raw tail if the URI mixed literal `%` characters.
    }
  }
  if (/^\/+[A-Za-z]:[\\/]/.test(rest)) return rest.replace(/^\/+/, '');
  if (/^[A-Za-z]:[\\/]/.test(rest)) return rest;
  return rest.startsWith('/') ? rest : `/${rest}`;
}

const WINDOWS_DRIVE = /^[A-Za-z]:$/;
const windowsSeparator = (winPath: string) => (winPath.includes('\\') || !winPath.includes('/') ? '\\' : '/');

/** Путь внутри папки Windows тем же разделителем, что и у папки: `C:\a\` + `b` → `C:\a\b`. */
export function windowsChildPath(dir: string, name: string): string {
  const trimmed = String(dir ?? '').replace(/[\\/]+$/, '');
  return `${trimmed}${windowsSeparator(dir)}${name}`;
}

/** Папка выше по Windows-пути: `C:\a\b` → `C:\a`, `C:\a` → `C:\`; корень диска или UNC-шары → null. */
export function windowsParentOf(winPath: string): string | null {
  const value = String(winPath ?? '');
  const trimmed = value.replace(/[\\/]+$/, '');
  if (!trimmed || WINDOWS_DRIVE.test(trimmed)) return null;
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (cut <= 0) return null;
  const parent = trimmed.slice(0, cut);
  if (WINDOWS_DRIVE.test(parent)) return `${parent}${windowsSeparator(value)}`;
  // `\\server\share` — выше только `\\server`, это не папка.
  if (/^[\\/]{2}[^\\/]+$/.test(parent) || /^[\\/]*$/.test(parent)) return null;
  return parent;
}

/** `ref` вкладки `file`: одна пара «проект + путь как назван» = одна вкладка. */
export function fileTabRef(projectId: string, requestedPath: string): string {
  return `${encodeURIComponent(projectId)}|${encodeURIComponent(requestedPath)}`;
}

/** Обратное к `fileTabRef`; испорченная строка → null. */
export function parseFileTabRef(ref: string): { projectId: string; path: string } | null {
  if (typeof ref !== 'string') return null;
  const parts = ref.split('|');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    return { projectId: decodeURIComponent(parts[0]), path: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
}

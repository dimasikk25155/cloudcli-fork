/**
 * Вкладка рабочего стола вида `file`: что она показывает при каждом ответе
 * `POST /api/projects/:projectId/file-open`. Чистые функции, без React и DOM —
 * экран рисует `FileTabView`, здесь решается, какой экран.
 */
import {
  FILE_OPEN_TEXT_LIMIT_BYTES,
  fileTabRef,
  isWindowsPath,
  windowsParentOf,
  type FileFolderListing,
  type FileOpenCandidate,
  type FileOpenResult,
  type FileOpenView,
  type FileOrigin,
  type FileViewKind,
} from '../../../../shared/file-open';
import type { WorkbenchTabInput } from '../workbenchTabs';

export const FILE_TAB_KIND = 'file';

/** Имя файла из пути мака или Windows. */
export function fileNameOf(filePath: string): string {
  const trimmed = String(filePath ?? '').replace(/[\\/]+$/, '');
  return trimmed.split(/[\\/]/).pop() || trimmed;
}

/** Папка файла (для «Папка» и подписи); корень остаётся корнем. */
export function dirOf(filePath: string): string {
  const trimmed = String(filePath ?? '').replace(/[\\/]+$/, '');
  const cut = trimmed.replace(/[\\/][^\\/]*$/, '');
  if (cut === trimmed) return '';
  return cut || trimmed.slice(0, 1);
}

/** Одна пара «проект + путь как назван» = одна вкладка: повторный клик её активирует. */
export function fileTabFor(projectId: string, requestedPath: string): WorkbenchTabInput {
  return { kind: FILE_TAB_KIND, ref: fileTabRef(projectId, requestedPath), title: fileNameOf(requestedPath) };
}

export const ORIGIN_LABELS: Record<FileOrigin, string> = {
  mac: 'Мак',
  archive: 'Архив T7',
  windows: 'Windows',
};

export function formatBytes(size: number | null | undefined): string {
  if (size == null || !Number.isFinite(size)) return '';
  if (size < 1024) return `${size} Б`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} КБ`;
  if (size < 1024 * 1024 * 1024) return `${Number((size / 1024 / 1024).toFixed(1))} МБ`;
  return `${Number((size / 1024 / 1024 / 1024).toFixed(1))} ГБ`;
}

/** «сегодня, 14:05» / «06.12, 14:05» / «06.12.2025». */
export function formatWhen(mtime: number | null | undefined, now: number = Date.now()): string {
  if (mtime == null || !Number.isFinite(mtime)) return '';
  const date = new Date(mtime);
  const today = new Date(now);
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return `сегодня, ${time}`;
  if (date.getFullYear() === today.getFullYear()) {
    return `${date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}, ${time}`;
  }
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Ссылка просмотра живёт ограниченно; за полминуты до конца её уже не берём. */
const EXPIRY_MARGIN_MS = 30_000;
export function isViewExpired(view: Pick<FileOpenView, 'expiresAt'>, now: number = Date.now()): boolean {
  return now >= view.expiresAt - EXPIRY_MARGIN_MS;
}

/** Что вкладка знает о запросе: идёт, упал по сети, или ответ сервера. */
export type FileTabLoad =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'result'; result: FileOpenResult };

export type FileTabAction = 'retry' | 'ask' | 'close';
export type FileTabTone = 'missing' | 'offline' | 'large' | 'forbidden' | 'error';

export type FileTabScreen =
  | { kind: 'loading' }
  | {
    kind: 'file';
    file: FileOpenCandidate;
    view: FileOpenView;
    /** Как показать: вид сервера, но текст больше 2 МБ — карточка. */
    viewKind: FileViewKind;
    /** «Открыт отсюда: …», если показан не названный путь. */
    openedFrom: string | null;
    /** «Ещё N»: остальные найденные. */
    alternatives: FileOpenCandidate[];
  }
  | { kind: 'choose'; requested: string; name: string; candidates: FileOpenCandidate[] }
  /** Папка Windows: её список, файлы и папки открываются здесь же. */
  | { kind: 'folder'; folder: FileFolderListing }
  | {
    kind: 'notice';
    tone: FileTabTone;
    title: string;
    text: string;
    /** Названный путь — показывается моноширинно. */
    path?: string;
    primary: FileTabAction;
    secondary: FileTabAction[];
  };

export type FileTabScreenContext = {
  /** Путь, как его назвал чат (ref вкладки). */
  requested: string;
  /** Что спрашивали сейчас: тот же путь или выбранный из «Ещё N» / списка. */
  target: string;
  /** Найденные раньше в этой вкладке — чтобы выбор не терял остальных. */
  alternatives?: FileOpenCandidate[];
};

const isTextual = (kind: FileViewKind) => kind === 'text' || kind === 'markdown';

function foundScreen(result: Extract<FileOpenResult, { status: 'found' }>, context: FileTabScreenContext): FileTabScreen {
  const picked = context.target !== context.requested;
  const pool = context.alternatives && context.alternatives.length > 0 ? context.alternatives : result.others;
  const alternatives = pool.filter((item) => item.path !== result.file.path);
  const tooBig = isTextual(result.view.kind) && (result.file.size ?? 0) > FILE_OPEN_TEXT_LIMIT_BYTES;
  return {
    kind: 'file',
    file: result.file,
    view: result.view,
    viewKind: tooBig ? 'binary' : result.view.kind,
    openedFrom: picked || !result.exact ? result.file.path : null,
    alternatives,
  };
}

/** Экран вкладки по состоянию запроса. */
export function fileTabScreen(load: FileTabLoad, context: FileTabScreenContext): FileTabScreen {
  if (load.phase === 'loading') return { kind: 'loading' };
  if (load.phase === 'error') {
    return {
      kind: 'notice',
      tone: 'error',
      title: 'Не удалось открыть файл',
      text: `Neo3 не ответил: ${load.message || 'нет связи'}. Проверь связь и нажми «Повторить».`,
      path: context.target,
      primary: 'retry',
      secondary: [],
    };
  }
  const { result } = load;
  switch (result.status) {
    case 'found':
      return foundScreen(result, context);
    case 'choose':
      return { kind: 'choose', requested: result.requested, name: fileNameOf(result.requested), candidates: result.candidates };
    case 'folder':
      return { kind: 'folder', folder: result.folder };
    case 'not_found':
      return isWindowsPath(result.requested)
        ? {
          kind: 'notice',
          tone: 'missing',
          title: 'На Windows такого нет',
          text: 'Windows на связи, но по этому пути нет ни файла, ни папки. Возможно, агент назвал путь до того, как создал его.',
          path: result.requested,
          primary: 'ask',
          secondary: ['retry'],
        }
        : {
          kind: 'notice',
          tone: 'missing',
          title: 'Файл не найден',
          text: 'Ни по этому пути, ни рядом, ни в папках проектов файла с таким именем нет. Обычно агент назвал путь до того, как создал файл.',
          path: result.requested,
          primary: 'ask',
          secondary: ['retry'],
        };
    case 'archive_offline':
      return {
        kind: 'notice',
        tone: 'offline',
        title: 'Архивный диск не подключён',
        text: `Архивный диск «${result.volume}» не подключён. Подключи T7 к маку и нажми «Повторить».`,
        path: result.requested,
        primary: 'retry',
        secondary: [],
      };
    case 'windows_offline':
      return {
        kind: 'notice',
        tone: 'offline',
        title: 'Windows сейчас не на связи',
        text: 'Файл лежит на Windows, а она не отвечает. Когда компьютер снова будет в сети, нажми «Повторить».',
        path: result.requested,
        primary: 'retry',
        secondary: [],
      };
    case 'too_large':
      return {
        kind: 'notice',
        tone: 'large',
        title: 'Файл слишком большой для просмотра',
        text: `${formatBytes(result.file.size)} — больше ${formatBytes(result.limitBytes)}. Такие файлы с Windows в Neo3 не показываются.`,
        path: result.file.path,
        primary: 'ask',
        secondary: [],
      };
    case 'forbidden':
      return {
        kind: 'notice',
        tone: 'forbidden',
        title: 'Нет доступа',
        text: result.message || 'Этот файл тебе открыть нельзя.',
        path: result.requested,
        primary: 'close',
        secondary: [],
      };
    default:
      return {
        kind: 'notice',
        tone: 'error',
        title: 'Не удалось открыть файл',
        text: 'Сервер ответил непонятно. Нажми «Повторить».',
        path: context.target,
        primary: 'retry',
        secondary: [],
      };
  }
}

/** «Папка» у файла: папка мака — прежнее окно, папка Windows — её список в этой же вкладке. */
export function folderOfFile(file: Pick<FileOpenCandidate, 'path' | 'origin'>): { where: 'mac' | 'windows'; path: string } | null {
  if (file.origin === 'windows') {
    const parent = windowsParentOf(file.path);
    return parent ? { where: 'windows', path: parent } : null;
  }
  const dir = dirOf(file.path);
  return dir ? { where: 'mac', path: dir } : null;
}

/** Текст для «Спросить агента» — как в прежнем окне «Файл не найден». */
export function askAgentText(screen: Extract<FileTabScreen, { kind: 'notice' }>): string {
  if (screen.tone === 'large') {
    return `Файл слишком большой, чтобы открыть его в Neo3: ${screen.path ?? ''}\n` +
      'Помоги его посмотреть: сожми, вырежи нужную часть или скажи, как открыть иначе.';
  }
  return `Ссылка на файл не открывается: ${screen.path ?? ''}\n` +
    'Проверь, где он на самом деле лежит (или создай его, если ещё не создан), и скажи точный путь.';
}

/** «Папка» во вкладке открывает прежний `FolderModal`: событие слушает `MainContent`. */
export const FILE_TAB_FOLDER_EVENT = 'neo3:file-tab-folder';
export type FileTabFolderDetail = { path: string };

export function requestFolderView(path: string): void {
  if (typeof window === 'undefined' || !path) return;
  window.dispatchEvent(new CustomEvent<FileTabFolderDetail>(FILE_TAB_FOLDER_EVENT, { detail: { path } }));
}

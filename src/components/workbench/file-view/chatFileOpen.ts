/**
 * Клик по пути в чате при включённом рабочем столе: папка → прежнее окно папки,
 * всё остальное → вкладка `file` на холсте чата, который на экране. Второй чат
 * живёт внутри холста своего хозяина и зовёт тот же `openFileInEditor`, так что
 * его клик попадает на холст хозяина, а не плодит новый.
 */
import { isWindowsPath, stripFileLineSuffix, unwrapFileUri } from '../../../../shared/file-open';
import type { WorkbenchTabInput } from '../workbenchTabs';

import { fileTabFor } from './fileTabModel';

/** Что сказал `path-info` (только чтобы отличить папку); null — не спрашивали или не ответил. */
export type ChatPathInfo = { isDirectory?: boolean; path?: string } | null;

export type ChatFileOpenPlan =
  | { action: 'legacy' }
  | { action: 'folder'; path: string }
  | { action: 'tab'; sessionId: string | null; tab: WorkbenchTabInput };

const normalizeChatPath = (filePath: string): string => stripFileLineSuffix(unwrapFileUri(filePath.trim()));

/** Путь Windows папкой мака не бывает — `path-info` для него не спрашиваем. */
export function needsFolderProbe(filePath: string): boolean {
  return !isWindowsPath(normalizeChatPath(filePath));
}

export function planChatFileOpen(input: {
  workbenchOn: boolean;
  filePath: string;
  projectId: string;
  /** Чат, чей холст сейчас на экране (хозяин второго чата); null — новый чат без id. */
  canvasSessionId: string | null;
  info: ChatPathInfo;
}): ChatFileOpenPlan {
  if (!input.workbenchOn) return { action: 'legacy' };
  const cleaned = normalizeChatPath(input.filePath);
  if (input.info?.isDirectory) return { action: 'folder', path: input.info.path || cleaned };
  return { action: 'tab', sessionId: input.canvasSessionId, tab: fileTabFor(input.projectId, cleaned) };
}

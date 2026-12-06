/**
 * Клиент `POST /api/projects/:projectId/file-open` (таск 01). Клиент сам не
 * ищет файл и не собирает ссылки просмотра: всё решает сервер.
 */
import type { FileOpenResult } from '../../../../shared/file-open';
import { authenticatedFetch } from '../../../utils/api';

export type FileOpenFetch = (url: string, init: RequestInit) => Promise<Response>;

const STATUSES = new Set<FileOpenResult['status']>([
  'found', 'choose', 'not_found', 'archive_offline', 'windows_offline', 'too_large', 'forbidden',
]);

const isResult = (value: unknown): value is FileOpenResult =>
  !!value && typeof value === 'object' && STATUSES.has((value as { status?: FileOpenResult['status'] }).status as FileOpenResult['status']);

/** Найти файл и получить ссылку просмотра. Ответ сервера без статуса или сбой сети — исключение. */
export async function openFile(
  projectId: string,
  path: string,
  fetchImpl: FileOpenFetch = authenticatedFetch as FileOpenFetch,
): Promise<FileOpenResult> {
  const response = await fetchImpl(`/api/projects/${encodeURIComponent(projectId)}/file-open`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  const body: unknown = await response.json().catch(() => null);
  // 403 «нет доступа к проекту» приходит в форме результата — это экран, а не сбой.
  if ((response.ok || response.status === 403) && isResult(body)) return body;
  if (!response.ok) {
    const message = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `сервер ответил ${response.status}`;
    throw new Error(message);
  }
  throw new Error('сервер ответил непонятно');
}

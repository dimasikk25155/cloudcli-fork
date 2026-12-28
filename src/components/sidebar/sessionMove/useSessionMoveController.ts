import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../../auth/context/AuthContext';
import type { Project } from '../../../types/app';
import { api, authenticatedFetch } from '../../../utils/api';

import type { SessionMoveControl } from './SessionMoveContext';
import { NEW_PROJECT_TARGET, moveErrorText, moveSuccessText, newProjectPath, projectFolderName } from './sessionMoveModel';

export type MoveToast = { text: string; tone: 'ok' | 'error' };
export type NewProjectPrompt = { sessionId: string; fromProject: Project };

type ApiFailure = { error?: { code?: string; message?: string } | string; message?: string };
type ApiMoveSuccess = { data?: { movedSessionIds?: unknown } };

async function readFailure(response: Response): Promise<{ code?: string; message?: string }> {
  try {
    const body = (await response.json()) as ApiFailure;
    if (body.error && typeof body.error === 'object') return body.error;
    return { message: typeof body.error === 'string' ? body.error : body.message };
  } catch {
    return {};
  }
}

const projectName = (project: Pick<Project, 'displayName' | 'projectId'> | undefined): string =>
  project?.displayName || project?.projectId || 'проект';

/**
 * Пульт переноса чата: запрос к серверу, окно «Новый проект», сообщение
 * снизу. Список чатов обновляет сам сервер кадром `session_upserted`
 * (useProjectsState убирает чат из старой папки), открытый чат переезжает
 * за ним сам — по id в адресе.
 */
export function useSessionMoveController(projects: Project[], refreshProjects: () => Promise<unknown> | void) {
  const { user } = useAuth();
  const enabled = (user as { role?: string } | null)?.role === 'admin';
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<MoveToast | null>(null);
  const [prompt, setPrompt] = useState<NewProjectPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), toast.tone === 'error' ? 6000 : 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const moveTo = useCallback(async (sessionId: string, targetProjectId: string, targetName: string): Promise<boolean> => {
    const response = await authenticatedFetch(`/api/session-move/${encodeURIComponent(sessionId)}`, {
      method: 'POST',
      body: JSON.stringify({ targetProjectId }),
    });
    if (!response.ok) {
      const failure = await readFailure(response);
      setToast({ text: moveErrorText(failure.code, failure.message), tone: 'error' });
      return false;
    }
    let movedCount = 1;
    try {
      const body = (await response.json()) as ApiMoveSuccess;
      if (Array.isArray(body.data?.movedSessionIds) && body.data.movedSessionIds.length > 0) {
        movedCount = body.data.movedSessionIds.length;
      }
    } catch {
      // Best effort: the server already moved the session.
    }
    setToast({ text: moveSuccessText(targetName, movedCount), tone: 'ok' });
    return true;
  }, []);

  const drop = useCallback((sessionId: string, fromProject: Project, targetId: string) => {
    if (!enabled) return;
    if (targetId === NEW_PROJECT_TARGET) {
      setPrompt({ sessionId, fromProject });
      return;
    }
    const target = projectsRef.current.find((project) => project.projectId === targetId);
    void moveTo(sessionId, targetId, projectName(target)).catch(() => {
      setToast({ text: 'Нет связи с сервером — чат остался на месте.', tone: 'error' });
    });
  }, [enabled, moveTo]);

  /** «Создать и перенести»: новая папка рядом с исходным проектом. */
  const createAndMove = useCallback(async (name: string): Promise<void> => {
    if (!prompt || busy) return;
    const folder = projectFolderName(name);
    const fromPath = prompt.fromProject.fullPath || prompt.fromProject.path || '';
    const targetPath = newProjectPath(fromPath, folder);
    if (!targetPath) {
      setToast({ text: 'Введи название проекта.', tone: 'error' });
      return;
    }
    setBusy(true);
    try {
      const response = await api.createProject({ path: targetPath, customName: folder });
      if (!response.ok) {
        const failure = await readFailure(response);
        setToast({
          text: response.status === 409
            ? `Проект «${folder}» уже есть — перетащи чат прямо на него.`
            : moveErrorText(failure.code, failure.message || 'Не получилось создать проект.'),
          tone: 'error',
        });
        return;
      }
      const created = (await response.json()) as { project?: { projectId?: string } };
      const projectId = created.project?.projectId;
      if (!projectId) {
        setToast({ text: 'Проект создан, но сервер не вернул его id — перетащи чат на него.', tone: 'error' });
        await refreshProjects();
        return;
      }
      await refreshProjects();
      if (await moveTo(prompt.sessionId, projectId, folder)) {
        setPrompt(null);
      }
    } catch {
      setToast({ text: 'Нет связи с сервером — чат остался на месте.', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }, [busy, moveTo, prompt, refreshProjects]);

  const control = useMemo<SessionMoveControl>(
    () => ({ enabled, dragging, setDragging, drop }),
    [drop, dragging, enabled],
  );

  return {
    control,
    toast,
    dismissToast: () => setToast(null),
    prompt,
    busy,
    cancelPrompt: () => setPrompt(null),
    createAndMove,
  };
}

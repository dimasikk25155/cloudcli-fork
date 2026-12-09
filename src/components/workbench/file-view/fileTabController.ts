/**
 * Состояние одной вкладки `file` без React: запрос к серверу, выбор другого
 * найденного файла, «Обновить» и один автоматический перезапрос, когда
 * ссылка просмотра устарела. Холст размонтирует неактивные вкладки, поэтому
 * контроллер живёт в `fileTabControllers` по `ref` и переживает переключения.
 */
import type { FileOpenCandidate, FileOpenResult } from '../../../../shared/file-open';

import { isViewExpired, type FileTabLoad } from './fileTabModel';

export type FileTabState = {
  /** Путь, который спрашиваем сейчас: названный или выбранный из найденных. */
  target: string;
  load: FileTabLoad;
  /** Все найденные в этой вкладке (для «Ещё N» после выбора). */
  alternatives: FileOpenCandidate[];
};

export type FileTabControllerDeps = {
  projectId: string;
  requested: string;
  open: (projectId: string, path: string) => Promise<FileOpenResult>;
  now?: () => number;
};

export type FileTabController = ReturnType<typeof createFileTabController>;

const mergeCandidates = (known: FileOpenCandidate[], more: FileOpenCandidate[]): FileOpenCandidate[] => {
  const seen = new Set(known.map((item) => item.path));
  return [...known, ...more.filter((item) => !seen.has(item.path) && seen.add(item.path))];
};

export function createFileTabController(deps: FileTabControllerDeps) {
  const now = deps.now ?? Date.now;
  const listeners = new Set<() => void>();
  let state: FileTabState = { target: deps.requested, load: { phase: 'loading' }, alternatives: [] };
  let started = false;
  let seq = 0;
  // Один автоматический перезапрос на одну загрузку человеком (клик, «Обновить», выбор).
  let autoRetryUsed = false;

  const set = (next: Partial<FileTabState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };

  const remember = (result: FileOpenResult) => {
    if (result.status === 'found') return mergeCandidates(state.alternatives, [result.file, ...result.others]);
    if (result.status === 'choose') return mergeCandidates(state.alternatives, result.candidates);
    return state.alternatives;
  };

  async function fetchTarget(target: string) {
    const mine = ++seq;
    set({ target, load: { phase: 'loading' } });
    try {
      const result = await deps.open(deps.projectId, target);
      if (mine !== seq) return;
      set({ load: { phase: 'result', result }, alternatives: remember(result) });
    } catch (error) {
      if (mine !== seq) return;
      set({ load: { phase: 'error', message: error instanceof Error ? error.message : String(error) } });
    }
  }

  function start() {
    if (started) return;
    started = true;
    void fetchTarget(state.target);
  }

  function ensureFresh() {
    const { load } = state;
    if (load.phase === 'result' && load.result.status === 'found' && isViewExpired(load.result.view, now())) {
      void fetchTarget(state.target);
    }
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: (): FileTabState => state,
    /** Первый показ вкладки; повторные вызовы ничего не делают. */
    start,
    /** «Обновить» / «Повторить». */
    refresh() {
      started = true;
      autoRetryUsed = false;
      void fetchTarget(state.target);
    },
    /** Выбор из «Ещё N» или из списка: содержимое вкладки меняется, вкладка та же. */
    pick(path: string) {
      started = true;
      autoRetryUsed = false;
      void fetchTarget(path);
    },
    /** Просмотр не загрузился (403 у ссылки, сломанная картинка): один тихий перезапрос. */
    viewFailed() {
      if (state.load.phase !== 'result' || state.load.result.status !== 'found') return;
      if (!autoRetryUsed) {
        autoRetryUsed = true;
        void fetchTarget(state.target);
        return;
      }
      set({ load: { phase: 'error', message: 'файл не показался даже по новой ссылке' } });
    },
    /**
     * Вкладку показали (первый раз, после переключения или повторного клика в
     * чате). Найденный файл и список папки остаются (ссылку обновляем, если устарела); промах
     * спрашиваем заново — агент мог уже создать файл или подключить диск.
     */
    show() {
      if (!started) {
        start();
        return;
      }
      const { load } = state;
      if (load.phase === 'loading') return;
      if (load.phase === 'result' && load.result.status === 'found') {
        ensureFresh();
        return;
      }
      // Список папки остаётся как был: свежий — по «Обновить».
      if (load.phase === 'result' && load.result.status === 'folder') return;
      void fetchTarget(state.target);
    },
    /** Просроченную ссылку перевыпускаем сами. */
    ensureFresh,
  };
}

const controllers = new Map<string, FileTabController>();

/** Контроллер вкладки по её `ref`: один на вкладку на всю страницу. */
export function fileTabControllerFor(ref: string, make: () => FileTabController): FileTabController {
  let controller = controllers.get(ref);
  if (!controller) {
    controller = make();
    controllers.set(ref, controller);
  }
  return controller;
}

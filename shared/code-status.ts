/**
 * «Где мой код»: контракт `GET /api/projects/:projectId/code-status`.
 * Единственное место типа — сервер (`server/modules/code-status`) и клиент
 * (`src/components/code-status`) импортируют его отсюда.
 */
export type CodeStatusGit = {
  branch: string;
  /** Фактическая основная ветка (`main`, `master` или цель `origin/HEAD`); null — не нашлась. */
  mainBranch: string | null;
  uncommitted: number;
  notInMain: number;
  unpushed: number;
  hasRemote: boolean;
  lists?: { files: string[]; notInMain: string[]; unpushed: string[] };
};

export type CodeStatusSite = {
  kind: 'vercel' | 'registry';
  url: string | null;
  state: 'fresh' | 'stale' | 'up' | 'down' | 'unknown';
  deployedAt?: string;
  sha?: string;
  previewUrl?: string | null;
};

/**
 * «Не доехало»: правки самого Neo3, которых ещё нет в работающем Neo3.
 * Только админу и только в проекте, где лежит работающий форк.
 */
export type CodeStatusNeo3Side = {
  /** Сколько файлов изменено после того, что сейчас работает. */
  pending: number;
  /** Первые из них — пути от корня форка. */
  files: string[];
};

export type CodeStatusNeo3 = {
  /** Сколько разных файлов не доехало (общий `shared/` считается один раз). */
  total: number;
  /** Сервер: нужны сборка и перезапуск. */
  server: CodeStatusNeo3Side;
  /** Сервер уже пересобран, но процесс старый — нужен только перезапуск. */
  restartPending: boolean;
  /** Интерфейс: нужна сборка клиента (без перезапуска). */
  client: CodeStatusNeo3Side;
  /** Когда запущен работающий сервер и собран работающий интерфейс (ISO). */
  serverStartedAt: string;
  clientBuiltAt: string | null;
};

export type CodeStatus = {
  git: null | CodeStatusGit;
  site: null | CodeStatusSite;
  /** Нет — проект не форк Neo3 или смотрит не админ. */
  neo3?: null | CodeStatusNeo3;
  checkedAt: string;
};

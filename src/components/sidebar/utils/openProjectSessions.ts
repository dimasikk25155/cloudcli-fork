// «Домой» на телефоне: тап по значку проекта открывает шторку со списком чатов
// этого проекта, а не новый чат (29.11, просьба Димы). «Домой» и шторка живут
// в разных ветках дерева, поэтому связь — событие окна, как у сортировки.

export const OPEN_PROJECT_SESSIONS_EVENT = 'neo3:open-project-sessions';

type OpenProjectSessionsDetail = { projectId: string };

/** Ask the phone drawer to open with this project unfolded. */
export const requestProjectSessions = (projectId: string): void => {
  if (typeof window === 'undefined' || !projectId) return;
  window.dispatchEvent(new CustomEvent<OpenProjectSessionsDetail>(OPEN_PROJECT_SESSIONS_EVENT, { detail: { projectId } }));
};

/** The project id carried by the event, or null for anything malformed. */
export const readProjectSessionsRequest = (event: Event): string | null => {
  const detail = (event as CustomEvent<unknown>).detail;
  if (!detail || typeof detail !== 'object') return null;
  const projectId = (detail as { projectId?: unknown }).projectId;
  return typeof projectId === 'string' && projectId.length > 0 ? projectId : null;
};

/** Listen for drawer requests; returns the unsubscribe function. */
export const onProjectSessionsRequest = (handler: (projectId: string) => void): (() => void) => {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const projectId = readProjectSessionsRequest(event);
    if (projectId) handler(projectId);
  };
  window.addEventListener(OPEN_PROJECT_SESSIONS_EVENT, listener);
  return () => window.removeEventListener(OPEN_PROJECT_SESSIONS_EVENT, listener);
};

// Какой проект сейчас раскрыт в шторке. Шторка держит это в своём состоянии,
// а оранжевая «новый чат» нижней панели живёт в AppContent — читает отсюда
// в момент нажатия (03.12, просьба Димы: чат — в открытом проекте, не в прошлом).
let openSidebarProjectId: string | null = null;

export const setOpenSidebarProject = (projectId: string | null): void => {
  openSidebarProjectId = projectId || null;
};

export const getOpenSidebarProject = (): string | null => openSidebarProjectId;

import { createContext, useContext } from 'react';

import type { Project } from '../../../types/app';

/**
 * Перенос чата между проектами (см. sessionMoveModel.ts). Контекст, а не
 * пропсы: действие нужно глубоко в списке (SidebarProjectSessions), а зона
 * «＋ В новый проект» — в корне панели.
 */
export type SessionMoveControl = {
  /** Перенос доступен (админ). Иначе перетаскивание — только перестановка. */
  enabled: boolean;
  /** Сейчас несут чат — показать зону «＋ В новый проект». */
  dragging: boolean;
  setDragging: (dragging: boolean) => void;
  /** Отпустили чат над целью: id проекта или NEW_PROJECT_TARGET. */
  drop: (sessionId: string, fromProject: Project, targetId: string) => void;
};

const INACTIVE: SessionMoveControl = {
  enabled: false,
  dragging: false,
  setDragging: () => {},
  drop: () => {},
};

export const SessionMoveContext = createContext<SessionMoveControl>(INACTIVE);

export const useSessionMoveControl = (): SessionMoveControl => useContext(SessionMoveContext);

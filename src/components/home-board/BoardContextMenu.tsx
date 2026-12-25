import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Ban,
  Copy,
  ExternalLink,
  EyeOff,
  FolderOpen,
  Loader2,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
} from 'lucide-react';

import { useActionPending } from '../../hooks/useActionQueue';
import type { Project } from '../../types/app';
import { actionKeys, reliableActionQueue } from '../../utils/reliableActionQueue';
import type { RecentChatRow } from '../sidebar/utils/recentChats';

export type BoardContextMenuTarget =
  | {
      kind: 'session';
      x: number;
      y: number;
      row: RecentChatRow;
      pinned: boolean;
    }
  | {
      kind: 'project';
      x: number;
      y: number;
      projectId: string;
      projectName: string;
      project: Project | null;
      pinned: boolean;
      hasCustomRect: boolean;
    };

export type BoardContextMenuProps = {
  target: BoardContextMenuTarget | null;
  onClose: () => void;
  onOpenSession: (row: RecentChatRow) => void;
  onRequestRename: (row: RecentChatRow) => void;
  onTogglePinSession: (sessionId: string) => void;
  onHideSession?: (row: RecentChatRow) => void;
  onArchiveSession: (row: RecentChatRow) => void;
  onNewSession?: (project: Project) => void;
  onOpenProject?: (project: Project) => void;
  onTogglePinProject?: (projectId: string) => void;
  onResetCardRect?: (projectId: string) => void;
  onExcludeProject?: (projectId: string) => void;
};

export default function BoardContextMenu({
  target,
  onClose,
  onOpenSession,
  onRequestRename,
  onTogglePinSession,
  onHideSession,
  onArchiveSession,
  onNewSession,
  onOpenProject,
  onTogglePinProject,
  onResetCardRect,
  onExcludeProject,
}: BoardContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const sessionSidebarPinKey = target?.kind === 'session' ? actionKeys.sidebarPin(target.row.sessionId) : null;
  const sessionBoardPinKey = target?.kind === 'session' ? actionKeys.boardPinSession(target.row.sessionId) : null;
  const sessionRenameKey = target?.kind === 'session' ? actionKeys.sessionRename(target.row.sessionId) : null;
  const projectPinKey = target?.kind === 'project' ? actionKeys.boardPinProject(target.projectId) : null;
  const isSessionSidebarPinPending = useActionPending(sessionSidebarPinKey);
  const isSessionBoardPinPending = useActionPending(sessionBoardPinKey);
  const isSessionPinPending = isSessionSidebarPinPending || isSessionBoardPinPending;
  const isSessionRenamePending = useActionPending(sessionRenameKey);
  const isProjectPinPending = useActionPending(projectPinKey);

  useLayoutEffect(() => {
    if (!target || typeof window === 'undefined') return;
    const rect = menuRef.current?.getBoundingClientRect();
    const menuW = rect?.width ?? 220;
    const menuH = rect?.height ?? 220;
    const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, target.x));
    const top = Math.max(8, Math.min(window.innerHeight - menuH - 8, target.y));
    setPos({ left, top });
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onScroll = () => onClose();

    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [target, onClose]);

  if (!target || typeof document === 'undefined') return null;

  const itemCls =
    'flex w-full items-center gap-2.5 rounded-ui px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-accent';

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      data-board-context-menu={target.kind}
      style={{ left: pos.left, top: pos.top }}
      className="glass-surface glass-dense fixed z-[80] min-w-[210px] rounded-ui-lg border border-border p-1.5 shadow-2xl"
    >
      {target.kind === 'session' ? (
        <>
          <div className="mb-1 truncate border-b border-border/60 px-2.5 pb-1.5 pt-1 text-[11px] font-semibold text-muted-foreground">
            {target.row.title || 'Новая сессия'}
          </div>
          <button
            type="button"
            role="menuitem"
            className={itemCls}
            onClick={() => {
              onOpenSession(target.row);
              onClose();
            }}
          >
            <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
            <span>Открыть чат</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isSessionRenamePending}
            className={`${itemCls} disabled:cursor-wait disabled:opacity-60`}
            onClick={() => {
              if (isSessionRenamePending && sessionRenameKey) {
                reliableActionQueue.nudge(sessionRenameKey);
                onClose();
                return;
              }
              onRequestRename(target.row);
              onClose();
            }}
          >
            {isSessionRenamePending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            ) : (
              <Pencil className="h-3.5 w-3.5 text-primary" />
            )}
            <span>{isSessionRenamePending ? 'Переименовываю…' : 'Переименовать…'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isSessionPinPending}
            className={`${itemCls} disabled:cursor-wait disabled:opacity-60`}
            onClick={() => {
              if (isSessionPinPending) {
                if (isSessionSidebarPinPending && sessionSidebarPinKey) {
                  reliableActionQueue.nudge(sessionSidebarPinKey);
                }
                if (isSessionBoardPinPending && sessionBoardPinKey) {
                  reliableActionQueue.nudge(sessionBoardPinKey);
                }
                onClose();
                return;
              }
              onTogglePinSession(target.row.sessionId);
              onClose();
            }}
          >
            {isSessionPinPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            ) : (
              <Pin className="h-3.5 w-3.5 text-muted-foreground" />
            )}
            <span>
              {isSessionPinPending
                ? 'Запрос отправлен, ожидайте…'
                : target.pinned
                  ? 'Открепить сессию'
                  : 'Закрепить сессию'}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={itemCls}
            onClick={() => {
              const title = target.row.title || 'Новая сессия';
              void navigator.clipboard?.writeText(title).catch(() => undefined);
              onClose();
            }}
          >
            <Copy className="h-3.5 w-3.5 text-muted-foreground" />
            <span>Скопировать название</span>
          </button>
          {onHideSession && (
            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => {
                onHideSession(target.row);
                onClose();
              }}
            >
              <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Скрыть с доски</span>
            </button>
          )}
          <div className="my-1 border-t border-border/60" />
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2.5 rounded-ui px-2.5 py-2 text-left text-xs text-destructive transition-colors hover:bg-destructive/15"
            onClick={() => {
              onArchiveSession(target.row);
              onClose();
            }}
          >
            <Archive className="h-3.5 w-3.5" />
            <span>В архив</span>
          </button>
        </>
      ) : (
        <>
          <div className="mb-1 truncate border-b border-border/60 px-2.5 pb-1.5 pt-1 text-[11px] font-semibold text-muted-foreground">
            {target.projectName}
          </div>
          {target.project && onNewSession && (
            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => {
                onNewSession(target.project!);
                onClose();
              }}
            >
              <Plus className="h-3.5 w-3.5 text-primary" />
              <span>Новая сессия</span>
            </button>
          )}
          {target.project && onOpenProject && (
            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => {
                onOpenProject(target.project!);
                onClose();
              }}
            >
              <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Открыть проект</span>
            </button>
          )}
          {onTogglePinProject && (
            <button
              type="button"
              role="menuitem"
              disabled={isProjectPinPending}
              className={`${itemCls} disabled:cursor-wait disabled:opacity-60`}
              onClick={() => {
                if (isProjectPinPending && projectPinKey) {
                  reliableActionQueue.nudge(projectPinKey);
                  onClose();
                  return;
                }
                onTogglePinProject(target.projectId);
                onClose();
              }}
            >
              {isProjectPinPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <Pin className="h-3.5 w-3.5 text-muted-foreground" />
              )}
              <span>
                {isProjectPinPending
                  ? 'Запрос отправлен, ожидайте…'
                  : target.pinned
                    ? 'Открепить блок'
                    : 'Закрепить блок'}
              </span>
            </button>
          )}
          {target.hasCustomRect && onResetCardRect && (
            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => {
                onResetCardRect(target.projectId);
                onClose();
              }}
            >
              <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Сбросить размер и позицию</span>
            </button>
          )}
          {onExcludeProject && (
            <>
              <div className="my-1 border-t border-border/60" />
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2.5 rounded-ui px-2.5 py-2 text-left text-xs text-warning transition-colors hover:bg-warning/15"
                onClick={() => {
                  onExcludeProject(target.projectId);
                  onClose();
                }}
              >
                <Ban className="h-3.5 w-3.5" />
                <span>Исключить с доски</span>
              </button>
            </>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

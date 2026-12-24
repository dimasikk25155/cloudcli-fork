import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { Check, Edit2, Loader2, Star, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '../../../../../lib/utils';
import { useActionPending } from '../../../../../hooks/useActionQueue';
import type { LLMProvider, Project, ProjectSession } from '../../../../../types/app';
import { actionKeys, reliableActionQueue } from '../../../../../utils/reliableActionQueue';
import type { AttentionItem } from '../../../../attention/types';
import { attentionGroupOf } from '../../../../attention/utils/attentionModel';
import SessionProviderLogo from '../../../../llm-logo-provider/SessionProviderLogo';
import { sidebarGroupsStore } from '../../../groups/useSidebarGroups';
import type { SessionWithProvider } from '../../../types/types';
import { buildInboxSessionPreview, inboxSessionTimestamp } from '../../../utils/inboxModel';
import { createSessionViewModel, getSessionLinkLines } from '../../../utils/utils';

export type SidebarInboxSessionRowProps = {
  project: Project;
  session: SessionWithProvider;
  selectedSession: ProjectSession | null;
  isProcessing: boolean;
  isPinned: boolean;
  attention: AttentionItem | undefined;
  attentionOn: boolean;
  currentTime: Date;
  showProjectName?: boolean;
  editingSession: string | null;
  editingSessionName: string;
  onEditingSessionNameChange: (value: string) => void;
  onStartEditingSession: (sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectId: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (session: SessionWithProvider, sessionName: string) => void;
  onQuickArchive?: (session: SessionWithProvider, sessionName: string) => void;
  onSelectSession: (session: SessionWithProvider, project: Project) => void;
  t: TFunction;
};

export default function SidebarInboxSessionRow({
  project,
  session,
  selectedSession,
  isProcessing,
  isPinned,
  attention,
  attentionOn,
  currentTime,
  showProjectName = false,
  editingSession,
  editingSessionName,
  onEditingSessionNameChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onDeleteSession,
  onQuickArchive,
  onSelectSession,
  t,
}: SidebarInboxSessionRowProps) {
  const sessionView = createSessionViewModel(session, currentTime, t);
  const isSelected = selectedSession?.id === session.id;
  const isEditing = editingSession === session.id;
  const editingRef = useRef<HTMLDivElement>(null);
  const pinKey = actionKeys.sidebarPin(session.id);
  const renameKey = actionKeys.sessionRename(session.id);
  const isPinPending = useActionPending(pinKey);
  const isRenamePending = useActionPending(renameKey);

  const effectiveAttention = attentionOn ? attention : undefined;
  const attentionGroup = effectiveAttention ? attentionGroupOf(effectiveAttention) : null;
  const isWaiting = attentionGroup === 'waiting';
  const isFailed = attentionGroup === 'failed';
  const isUnreadDone = attentionGroup === 'done';
  const isUnreadOrActive = isProcessing || isWaiting || isFailed || isUnreadDone;

  const linkLines = getSessionLinkLines(session.links, t('projects.newSession'));
  const previewText = buildInboxSessionPreview(session, effectiveAttention, linkLines);
  const timestamp = inboxSessionTimestamp(session, currentTime);
  const providerLabel = t(`projects.providers.${session.__provider}`, session.__provider);
  const modelTag = typeof session.model === 'string' && session.model.trim() ? session.model.trim() : null;
  const providerTooltip = modelTag ? `${providerLabel} · ${modelTag}` : providerLabel;
  const subtitleText = showProjectName
    ? (previewText ? `${project.displayName} · ${previewText}` : project.displayName)
    : previewText;

  const saveEdit = () => {
    if (isRenamePending) {
      reliableActionQueue.nudge(renameKey);
      return;
    }
    onSaveEditingSession(project.projectId, session.id, editingSessionName, session.__provider);
  };

  useEffect(() => {
    if (!isEditing) {
      return;
    }

    const handleOutside = (event: Event) => {
      if (editingRef.current && editingRef.current.contains(event.target as Node)) {
        return;
      }
      if (editingSessionName.trim()) {
        saveEdit();
      } else {
        onCancelEditingSession();
      }
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  });

  const handleTogglePin = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (isPinPending) {
      reliableActionQueue.nudge(pinKey);
      return;
    }
    if (isPinned) {
      void sidebarGroupsStore.unpin(session.id);
    } else {
      void sidebarGroupsStore.pin(session.id);
    }
  };

  return (
    <div
      data-inbox-session-row={session.id}
      aria-current={isSelected ? 'true' : undefined}
      className={cn(
        'group relative flex border-b border-border/60 transition-colors',
        isSelected ? 'bg-accent' : 'hover:bg-accent/50',
      )}
      style={isSelected ? { backgroundColor: 'var(--inbox-active-row, hsl(var(--accent)))' } : undefined}
    >
      {/* Vertical mint bar for the selected session, matching Firstmail's active row. */}
      <span
        aria-hidden
        className={cn(
          'w-[3px] flex-shrink-0 transition-colors',
          isSelected ? 'bg-primary' : 'bg-transparent',
        )}
      />

      <div className="min-w-0 flex-1">
        <a
          href={`/session/${session.id}`}
          draggable={false}
          onClick={(event) => {
            if (isEditing) {
              event.preventDefault();
              return;
            }
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              return;
            }
            event.preventDefault();
            onSelectSession(session, project);
          }}
          className="block min-w-0 px-2.5 py-2 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {/* Line 1: Star + status (when active/unread) + provider icon + title + timestamp */}
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              role="button"
              tabIndex={0}
              aria-pressed={isPinned}
              aria-busy={isPinPending || undefined}
              aria-disabled={isPinPending || undefined}
              aria-label={isPinPending ? 'Запрос отправлен, пожалуйста, ожидайте' : (isPinned ? 'Убрать из избранного' : 'В избранное')}
              title={isPinPending ? 'Запрос отправлен, пожалуйста, ожидайте…' : (isPinned ? 'Убрать из избранного' : 'В избранное')}
              onClick={handleTogglePin}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  handleTogglePin(event);
                }
              }}
              className={cn(
                'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded transition-colors hover:text-warning',
                isPinPending
                  ? 'cursor-wait text-primary opacity-100'
                  : isPinned
                    ? 'text-warning'
                    : 'text-muted-foreground/45 opacity-60 group-hover:opacity-100',
              )}
            >
              {isPinPending ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              ) : (
                <Star className={cn('h-3 w-3', isPinned && 'fill-current')} aria-hidden />
              )}
            </span>

            {isProcessing ? (
              <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-primary" aria-label="Работает" />
            ) : isFailed ? (
              <span className="h-2 w-2 flex-shrink-0 rounded-full bg-destructive" aria-label="Ошибка" />
            ) : (isWaiting || isUnreadDone) ? (
              <span className="h-2 w-2 flex-shrink-0 rounded-full bg-primary" aria-label="Ждёт ответа" />
            ) : null}

            <span
              title={providerTooltip}
              aria-label={providerTooltip}
              className="flex h-4 w-4 flex-shrink-0 items-center justify-center text-muted-foreground"
            >
              <SessionProviderLogo provider={session.__provider} model={session.model} className="h-3.5 w-3.5" />
            </span>

            {isEditing ? (
              <div
                ref={editingRef}
                className="flex min-w-0 flex-1 items-center gap-1"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
              >
                <input
                  type="text"
                  value={editingSessionName}
                  onChange={(event) => onEditingSessionNameChange(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') {
                      saveEdit();
                    } else if (event.key === 'Escape') {
                      onCancelEditingSession();
                    }
                  }}
                  className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-[0.92em] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={saveEdit}
                  title={t('tooltips.save')}
                  className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-success/15 text-success hover:bg-success/25"
                >
                  <Check className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={onCancelEditingSession}
                  title={t('tooltips.cancel')}
                  className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-secondary text-muted-foreground hover:bg-secondary/80"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-[0.95em] leading-snug',
                  isUnreadOrActive ? 'font-semibold text-foreground' : 'font-normal text-foreground/90',
                )}
              >
                {sessionView.sessionName}
              </span>
            )}

            {timestamp && (
              <span
                className={cn(
                  'ml-auto flex-shrink-0 font-mono text-[0.78em] tabular-nums text-muted-foreground transition-opacity',
                  !isEditing && 'group-hover:opacity-0',
                  isEditing && 'opacity-0',
                )}
              >
                {timestamp}
              </span>
            )}
          </div>

          {/* Line 2 (optional): meaningful context only (links / subagent / question / project) */}
          {subtitleText && (
            <p className="mt-0.5 truncate pl-6 text-[0.82em] leading-snug text-muted-foreground">
              {subtitleText}
            </p>
          )}
        </a>
      </div>

      {/* Hover actions on the right (rename / archive) */}
      {!isEditing && (
        <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
          <button
            type="button"
            disabled={isRenamePending}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (isRenamePending) {
                reliableActionQueue.nudge(renameKey);
                return;
              }
              onStartEditingSession(session.id, sessionView.sessionName);
            }}
            title={isRenamePending ? 'Запрос отправлен, пожалуйста, ожидайте…' : t('tooltips.editSessionName')}
            className={cn(
              'flex h-6 w-6 items-center justify-center rounded bg-card text-muted-foreground shadow-sm ring-1 ring-border hover:text-foreground',
              isRenamePending && 'cursor-wait text-primary',
            )}
          >
            {isRenamePending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Edit2 className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (onQuickArchive) {
                onQuickArchive(session, sessionView.sessionName);
              } else {
                onDeleteSession(session, sessionView.sessionName);
              }
            }}
            aria-label={onQuickArchive ? 'Архивировать чат' : t('tooltips.closeSession', 'Архивировать или удалить')}
            title={onQuickArchive ? 'В архив' : t('tooltips.closeSession', 'Архивировать или удалить')}
            className="flex h-6 w-6 items-center justify-center rounded bg-card text-muted-foreground shadow-sm ring-1 ring-border hover:text-destructive"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}

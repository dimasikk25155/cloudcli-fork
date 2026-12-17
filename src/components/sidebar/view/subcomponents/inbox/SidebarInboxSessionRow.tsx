import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { Check, Edit2, Loader2, Star, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '../../../../../lib/utils';
import type { LLMProvider, Project, ProjectSession } from '../../../../../types/app';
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

  const saveEdit = () => {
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
          className="block min-w-0 px-3 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {/* Line 1: Star + provider/model + project badge (optional) + timestamp */}
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              role="button"
              tabIndex={0}
              aria-pressed={isPinned}
              aria-label={isPinned ? 'Убрать из избранного' : 'В избранное'}
              title={isPinned ? 'Убрать из избранного' : 'В избранное'}
              onClick={handleTogglePin}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  handleTogglePin(event);
                }
              }}
              className={cn(
                'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded transition-colors hover:text-warning',
                isPinned ? 'text-warning' : 'text-muted-foreground/60',
              )}
            >
              <Star className={cn('h-3.5 w-3.5', isPinned && 'fill-current')} aria-hidden />
            </span>

            <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center text-muted-foreground">
              <SessionProviderLogo provider={session.__provider} className="h-3.5 w-3.5" />
            </span>

            <span
              className={cn(
                'min-w-0 truncate text-[0.82em] leading-tight',
                isUnreadOrActive ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground',
              )}
            >
              {providerLabel}
              {modelTag ? ` · ${modelTag}` : ''}
              {showProjectName ? ` · ${project.displayName}` : ''}
            </span>

            {timestamp && (
              <span
                className={cn(
                  'ml-auto flex-shrink-0 font-mono text-[0.82em] tabular-nums text-muted-foreground transition-opacity',
                  !isEditing && 'group-hover:opacity-0',
                  isEditing && 'opacity-0',
                )}
              >
                {timestamp}
              </span>
            )}
          </div>

          {/* Line 2: Unread/attention dot + session title (or inline rename input) */}
          <div className="mt-1 flex min-w-0 items-center gap-1.5 pl-0.5">
            {isProcessing ? (
              <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-primary" aria-label="Работает" />
            ) : isFailed ? (
              <span className="h-2 w-2 flex-shrink-0 rounded-full bg-destructive" aria-label="Ошибка" />
            ) : (isWaiting || isUnreadDone) ? (
              <span className="h-2 w-2 flex-shrink-0 rounded-full bg-primary" aria-label="Ждёт ответа" />
            ) : (
              <span className="h-2 w-2 flex-shrink-0" aria-hidden />
            )}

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
                  'min-w-0 flex-1 truncate text-[1em] leading-snug',
                  isUnreadOrActive ? 'font-semibold text-foreground' : 'font-normal text-foreground/85',
                )}
              >
                {sessionView.sessionName}
              </span>
            )}
          </div>

          {/* Line 3: Concise 1-line preview */}
          {previewText && (
            <p className="mt-0.5 truncate pl-4 text-[0.88em] leading-snug text-muted-foreground">
              {previewText}
            </p>
          )}
        </a>
      </div>

      {/* Hover actions in top-right (rename / archive) */}
      {!isEditing && (
        <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onStartEditingSession(session.id, sessionView.sessionName);
            }}
            title={t('tooltips.editSessionName')}
            className="flex h-6 w-6 items-center justify-center rounded bg-card text-muted-foreground shadow-sm ring-1 ring-border hover:text-foreground"
          >
            <Edit2 className="h-3 w-3" />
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

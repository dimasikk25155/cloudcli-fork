import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, TouchEvent as ReactTouchEvent } from 'react';
import { Check, Edit2, Loader2, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Badge, Tooltip, buttonVariants } from '../../../../shared/view/ui';
import { cn } from '../../../../lib/utils';
import type { Project, ProjectSession, LLMProvider } from '../../../../types/app';
import type { SessionWithProvider } from '../../types/types';
import { agentLabel } from '../../utils/agentLabel';
import type { SessionLinkRef } from '../../../../../shared/session-links';
import { createSessionViewModel, getSessionLinkLines } from '../../utils/utils';
import SessionProviderLogo, { isQwenModel, resolveLogoProvider } from '../../../llm-logo-provider/SessionProviderLogo';
import { useModEnabled } from '../../../../hooks/useModEnabled';
import { useActionPending } from '../../../../hooks/useActionQueue';
import { actionKeys, reliableActionQueue } from '../../../../utils/reliableActionQueue';
import { useAttentionItem } from '../../../attention/useAttention';
import { attentionGroupOf } from '../../../attention/utils/attentionModel';
import AttentionStatusDot from '../../../attention/view/AttentionStatusDot';

type SidebarSessionItemProps = {
  project: Project;
  session: SessionWithProvider;
  /** Pinned position in the list — shown as the rank badge. */
  index: number;
  /** «Закрепить наверху» toggle, drawn left of the rank badge. */
  pinControl?: ReactNode;
  isDragging: boolean;
  dragOffsetY: number;
  onDragPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragTouchStart: (event: ReactTouchEvent<HTMLElement>) => void;
  shouldSuppressClick: () => boolean;
  selectedSession: ProjectSession | null;
  isProcessing: boolean;
  currentTime: Date;
  editingSession: string | null;
  editingSessionName: string;
  onEditingSessionNameChange: (value: string) => void;
  onStartEditingSession: (sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (session: SessionWithProvider, sessionName: string) => void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  t: TFunction;
};

/**
 * Compact relative time for sidebar rows:
 * <1m, Xm, Xhr, Xd.
 */
const formatCompactSessionAge = (dateString: string, currentTime: Date): string => {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const diffInMinutes = Math.floor(Math.max(0, currentTime.getTime() - date.getTime()) / (1000 * 60));
  if (diffInMinutes < 1) {
    return '<1m';
  }

  if (diffInMinutes < 60) {
    return `${diffInMinutes}m`;
  }

  const diffInHours = Math.floor(diffInMinutes / 60);
  if (diffInHours < 24) {
    return `${diffInHours}hr`;
  }

  const diffInDays = Math.floor(diffInHours / 24);
  return `${diffInDays}d`;
};

export default function SidebarSessionItem({
  project,
  session,
  index,
  pinControl,
  isDragging,
  dragOffsetY,
  onDragPointerDown,
  onDragTouchStart,
  shouldSuppressClick,
  selectedSession,
  isProcessing,
  currentTime,
  editingSession,
  editingSessionName,
  onEditingSessionNameChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onDeleteSession,
  onProjectSelect,
  onSessionSelect,
  t,
}: SidebarSessionItemProps) {
  const sessionView = createSessionViewModel(session, currentTime, t);
  const isSelected = selectedSession?.id === session.id;
  const isEditing = editingSession === session.id;
  const renameKey = actionKeys.sessionRename(session.id);
  const isRenaming = useActionPending(renameKey);
  const compactSessionAge = formatCompactSessionAge(sessionView.sessionTime, currentTime);
  const editingContainerRef = useRef<HTMLDivElement>(null);
  const mobileEditingContainerRef = useRef<HTMLDivElement>(null);
  // Server-side status: waiting / unread done / unread failed get their own
  // coloured dot with a caption; working is already shown by the spinner.
  // «Ждут тебя» off in «Встроенные моды» → no status dot (the recent-activity dot stays).
  const attentionOn = useModEnabled('modAttention');
  const attentionItem = useAttentionItem(session.id);
  const attention = attentionOn ? attentionItem : undefined;
  const attentionGroup = attention ? attentionGroupOf(attention) : null;
  const showAttentionIndicator = Boolean(attention && attentionGroup && attentionGroup !== 'working' && !isSelected);
  const showRecentIndicator = !showAttentionIndicator && !isProcessing && sessionView.isActive;
  const providerLabel = session.__provider === 'claude' && isQwenModel(session.model)
    ? 'Qwen'
    : t(`projects.providers.${session.__provider}`, session.__provider);

  const logoProvider = resolveLogoProvider(session.__provider, session.model);
  const isTiledProviderLogo = logoProvider === 'claude' || logoProvider === 'qwen';

  const ProviderMark = () => (
    <Tooltip content={providerLabel} position="top">
      <span
        className={cn(
          'flex h-4 w-4 flex-shrink-0 items-center justify-center',
          isSelected
            ? isTiledProviderLogo
              ? 'rounded-[4px] ring-1 ring-primary-foreground/30'
              : 'text-primary-foreground'
            : 'text-muted-foreground',
        )}
        aria-label={providerLabel}
      >
        <SessionProviderLogo provider={session.__provider} model={session.model} className="h-3.5 w-3.5" />
      </span>
    </Tooltip>
  );

  // Chat links: «↳ прежний чат / тред от» on a child, «→ продолжен в / треды: N» on a parent.
  const linkLines = getSessionLinkLines(session.links, t('projects.newSession'));
  const [openLinkList, setOpenLinkList] = useState<string | null>(null);

  const openLinkedSession = (ref: SessionLinkRef, alsoSelectProject: boolean) => {
    const loaded = (project.sessions ?? []).find((candidate) => String(candidate.id) === ref.sessionId);
    const target: SessionWithProvider = {
      ...(loaded ?? { id: ref.sessionId, summary: ref.name ?? undefined }),
      __provider: (loaded?.__provider ?? loaded?.provider ?? ref.provider) as LLMProvider,
    };
    if (alsoSelectProject) {
      onProjectSelect(project);
    }
    onSessionSelect(target, project.projectId);
  };

  // A caption or list row that opens on click / Enter / Space and never starts
  // a card drag or the card's own navigation.
  const linkProps = (onActivate: () => void) => ({
    role: 'link' as const,
    tabIndex: 0,
    className: cn(
      'block min-w-0 cursor-pointer truncate py-0.5 text-[11px] leading-tight hover:underline',
      isSelected
        ? 'text-primary-foreground/80 hover:text-primary-foreground'
        : 'text-muted-foreground hover:text-foreground',
    ),
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => event.stopPropagation(),
    onTouchStart: (event: ReactTouchEvent<HTMLElement>) => event.stopPropagation(),
    onClick: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
      event.preventDefault();
      event.stopPropagation();
      onActivate();
    },
    onKeyDown: (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      }
    },
  });

  // Called as a function (not <Component/>) so the captions keep their DOM between renders.
  const renderSessionLinks = (alsoSelectProject: boolean) => {
    const agentCaption = agentLabel(session.agentName);
    if (linkLines.length === 0 && !agentCaption) {
      return null;
    }
    const expanded = linkLines.find((line) => line.key === openLinkList && line.targets.length > 1);
    return (
      <div className="mt-0.5 flex min-w-0 flex-col gap-0.5">
        {agentCaption && (
          <span
            data-session-agent
            className={cn(
              'block min-w-0 truncate py-0.5 text-[11px] leading-tight',
              isSelected ? 'font-medium text-primary-foreground/90' : 'text-primary',
            )}
          >
            {agentCaption}
          </span>
        )}
        {linkLines.map((line) => (
          <span
            key={line.key}
            data-session-link={line.key}
            {...linkProps(() => {
              if (line.targets.length === 1) {
                openLinkedSession(line.targets[0], alsoSelectProject);
              } else {
                setOpenLinkList((current) => (current === line.key ? null : line.key));
              }
            })}
          >
            {line.text}
          </span>
        ))}
        {expanded && (
          <div className="ml-3 flex min-w-0 flex-col">
            {expanded.targets.map((ref) => (
              <span key={ref.sessionId} {...linkProps(() => openLinkedSession(ref, alsoSelectProject))}>
                ↳ {ref.name?.trim() || t('projects.newSession')}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  };

  const saveEditedSession = () => {
    if (isRenaming) {
      reliableActionQueue.nudge(renameKey);
      return;
    }
    onSaveEditingSession(project.projectId, session.id, editingSessionName, session.__provider);
  };

  // The rank is the card's pinned position, not a live activity ranking — it
  // only moves when a session is created or the user drags the card.
  const RankMark = () => (
    <span
      className={cn(
        'flex h-4 min-w-4 flex-shrink-0 items-center justify-center rounded-[3px] border px-0.5 text-[10px] leading-none',
        isSelected
          ? 'border-primary-foreground/35 bg-primary-foreground/15 font-semibold text-primary-foreground'
          : 'border-muted-foreground/30 text-muted-foreground',
      )}
    >
      {index + 1}
    </span>
  );

  // While editing, a tap/click outside the rename panel SAVES the typed name
  // (or cancels when it is empty). Silently discarding the edit here was the
  // "rename does not stick" trap: users typed a name and tapped away expecting
  // it to persist. Explicit cancel stays available via Escape / the ✗ button.
  useEffect(() => {
    if (!isEditing) {
      return;
    }

    const handlePointerDown = (event: Event) => {
      const target = event.target as Node;
      const desktop = editingContainerRef.current;
      const mobile = mobileEditingContainerRef.current;
      if ((desktop && desktop.contains(target)) || (mobile && mobile.contains(target))) {
        return;
      }
      if (editingSessionName.trim()) {
        saveEditedSession();
      } else {
        onCancelEditingSession();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  });

  // Sessions are owned by a project identified by `projectId` (DB primary key)
  // after the projectName → projectId migration.
  const selectMobileSession = () => {
    onProjectSelect(project);
    onSessionSelect(session, project.projectId);
  };

  return (
    <div
      data-session-row
      className={cn(
        // `touch-pan-y` keeps the sidebar scrollable while reserving horizontal
        // gestures; the callout reset stops iOS from popping its link preview
        // on the press-and-hold that starts a reorder.
        'group relative select-none touch-pan-y [-webkit-touch-callout:none]',
        isDragging && 'z-30 opacity-95',
        // While a card is carried, the browser must not also scroll or start a
        // native text/link drag under the finger.
        isDragging && 'touch-none select-none',
      )}
      style={isDragging ? { transform: `translateY(${dragOffsetY}px) scale(1.02)` } : undefined}
      onPointerDown={onDragPointerDown}
      onTouchStart={onDragTouchStart}
      onClickCapture={(event) => {
        if (shouldSuppressClick()) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {showAttentionIndicator && attention ? (
        <div className="absolute left-0 top-1/2 flex -translate-x-1 -translate-y-1/2 transform">
          <AttentionStatusDot item={attention} />
        </div>
      ) : showRecentIndicator && (
        <div className="absolute left-0 top-1/2 -translate-x-1 -translate-y-1/2 transform">
          <Tooltip content={t('tooltips.activeSessionIndicator')} position="right">
            <div
              role="status"
              aria-label={t('tooltips.activeSessionIndicator')}
              className="h-2 w-2 animate-pulse rounded-full bg-success ring-2 ring-background"
            />
          </Tooltip>
        </div>
      )}

      <div className="md:hidden">
        <div
          aria-current={isSelected ? 'page' : undefined}
          data-selected={isSelected ? 'true' : undefined}
          className={cn(
            // Phone rows: taller card (23.11); 15 px name and narrow margins (29.11)
            // so a longer part of the chat name fits on a full-width drawer.
            'px-2 py-3 ml-1.5 mr-1 my-1 rounded-ui-md border transition-all duration-fast ease-ui relative select-none [-webkit-touch-callout:none]',
            isDragging ? 'ring-2 ring-primary/80 shadow-xl' : 'active:scale-[0.98]',
            isSelected
              ? 'border-primary bg-primary text-primary-foreground shadow-sm'
              : isProcessing
                ? 'border-border/60 bg-muted/20'
                : sessionView.isActive
                  ? 'border-success/30 bg-success/5'
                  : 'border-border/30 bg-card',
          )}
          onContextMenu={(event) => event.preventDefault()}
          onClick={selectMobileSession}
        >
          <div className="flex items-center gap-2">
            {!isEditing && pinControl}
            {!isEditing && <RankMark />}

            {isEditing ? (
              <div
                ref={mobileEditingContainerRef}
                className="flex min-w-0 flex-1 items-center gap-1"
                onClick={(event) => event.stopPropagation()}
              >
                <input
                  type="text"
                  value={editingSessionName}
                  onChange={(event) => onEditingSessionNameChange(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') {
                      saveEditedSession();
                    } else if (event.key === 'Escape') {
                      onCancelEditingSession();
                    }
                  }}
                  className="min-w-0 flex-1 rounded-ui-sm border border-border bg-background px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  autoFocus
                />
                <button
                  className={cn(
                    'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui-sm active:scale-95',
                    isSelected ? 'bg-background/90' : 'bg-success/10',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    saveEditedSession();
                  }}
                  title={t('tooltips.save')}
                >
                  <Check className="h-3.5 w-3.5 text-success" />
                </button>
                <button
                  className={cn(
                    'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui-sm active:scale-95',
                    isSelected ? 'bg-background/90' : 'bg-secondary',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCancelEditingSession();
                  }}
                  title={t('tooltips.cancel')}
                >
                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              </div>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <ProviderMark />
                    <div
                      className={cn(
                        'min-w-0 flex-1 truncate text-[15px] leading-snug',
                        isSelected ? 'font-semibold text-primary-foreground' : 'font-normal text-foreground',
                      )}
                    >
                      {sessionView.sessionName}
                    </div>
                    {isProcessing ? (
                      <span className="ml-auto flex-shrink-0">
                        <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
                          <span
                            className={cn(
                              'flex h-5 w-5 items-center justify-center rounded-md',
                              isSelected ? 'text-primary-foreground/85' : 'text-muted-foreground',
                            )}
                          >
                            <Loader2 className="h-3 w-3 animate-spin" />
                          </span>
                        </Tooltip>
                      </span>
                    ) : compactSessionAge && (
                      <span
                        className={cn(
                          'ml-auto flex-shrink-0 text-xs',
                          isSelected ? 'text-primary-foreground/80' : 'text-muted-foreground',
                        )}
                      >
                        {compactSessionAge}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center">
                    {sessionView.messageCount > 0 && (
                      <Badge
                        variant="secondary"
                        className={cn(
                          'px-1 py-0 text-xs',
                          isSelected && 'border-transparent bg-primary-foreground/15 text-primary-foreground',
                        )}
                      >
                        {sessionView.messageCount}
                      </Badge>
                    )}
                  </div>
                  {renderSessionLinks(true)}
                </div>

                <button
                  disabled={isRenaming}
                  className={cn(
                    'ml-1 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui-md transition-transform active:scale-95',
                    isSelected ? 'bg-primary-foreground/15' : 'bg-muted/50',
                    isRenaming ? 'cursor-wait opacity-100' : isSelected ? 'opacity-90' : 'opacity-70',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isRenaming) {
                      reliableActionQueue.nudge(renameKey);
                      return;
                    }
                    onStartEditingSession(session.id, sessionView.sessionName);
                  }}
                  title={isRenaming ? 'Запрос отправлен, пожалуйста, ожидайте…' : t('tooltips.editSessionName')}
                >
                  {isRenaming ? (
                    <Loader2 className={cn('h-3.5 w-3.5 animate-spin', isSelected ? 'text-primary-foreground' : 'text-primary')} />
                  ) : (
                    <Edit2 className={cn('h-3.5 w-3.5', isSelected ? 'text-primary-foreground' : 'text-muted-foreground')} />
                  )}
                </button>

                <button
                  className={cn(
                    'ml-1 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-ui-md transition-transform active:scale-95',
                    isSelected ? 'bg-primary-foreground/15 opacity-90' : 'bg-muted/50 opacity-70',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteSession(session, sessionView.sessionName);
                  }}
                  title={t('tooltips.closeSession', 'Архивировать или удалить')}
                >
                  {/* ✕ opens «Архивировать / Удалить навсегда»; a red bin read as instant deletion (23.11). */}
                  <X className={cn('h-3.5 w-3.5', isSelected ? 'text-primary-foreground' : 'text-muted-foreground')} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="hidden md:block">
        <a
          href={`/session/${session.id}`}
          aria-current={isSelected ? 'page' : undefined}
          data-selected={isSelected ? 'true' : undefined}
          // Native link dragging would hijack the reorder gesture.
          draggable={false}
          className={cn(
            buttonVariants({ variant: 'ghost' }),
            'h-auto w-full justify-start rounded-ui-md border p-2 text-left font-normal transition-all duration-fast ease-ui',
            isDragging && 'ring-2 ring-primary/80 shadow-xl',
            isSelected
              ? 'border-primary bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 hover:text-primary-foreground'
              : isProcessing
                ? 'border-border/60 bg-muted/20 hover:bg-muted/25'
                : sessionView.isActive
                  ? 'border-success/30 bg-success/5 hover:bg-success/10'
                  : 'border-border/30 bg-card hover:bg-accent/50',
          )}
          // Left-click keeps in-app navigation; Ctrl/Cmd/middle-click and the
          // native right-click menu use the href to open a new tab/window.
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onSessionSelect(session, project.projectId);
          }}
        >
          <div className="flex w-full min-w-0 items-center gap-2">
            {pinControl}
            <RankMark />
            <ProviderMark />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <div
                  className={cn(
                    'min-w-0 flex-1 truncate text-sm',
                    isSelected ? 'font-semibold text-primary-foreground' : 'font-normal text-foreground',
                  )}
                >
                  {sessionView.sessionName}
                </div>
                {isProcessing ? (
                  <span
                    className={cn(
                      'ml-auto flex-shrink-0 transition-opacity duration-200',
                      isEditing ? 'opacity-0' : 'group-hover:opacity-0',
                    )}
                  >
                    <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
                      <span
                        className={cn(
                          'flex h-5 w-5 items-center justify-center rounded-md',
                          isSelected ? 'text-primary-foreground/85' : 'text-muted-foreground',
                        )}
                      >
                        <Loader2 className="h-3 w-3 animate-spin" />
                      </span>
                    </Tooltip>
                  </span>
                ) : compactSessionAge && (
                  <span
                    className={cn(
                      'ml-auto flex-shrink-0 text-[11px] transition-opacity duration-200',
                      isSelected ? 'text-primary-foreground/80' : 'text-muted-foreground',
                      isEditing ? 'opacity-0' : 'group-hover:opacity-0',
                    )}
                  >
                    {compactSessionAge}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex items-center">
                {sessionView.messageCount > 0 && (
                  <Badge
                    variant="secondary"
                    className={cn(
                      'px-1 py-0 text-xs',
                      isSelected && 'border-transparent bg-primary-foreground/15 text-primary-foreground hover:bg-primary-foreground/20',
                    )}
                  >
                    {sessionView.messageCount}
                  </Badge>
                )}
              </div>
              {renderSessionLinks(false)}
            </div>
          </div>
        </a>

        <div
          ref={editingContainerRef}
          className={cn(
            'absolute right-2 top-1/2 flex -translate-y-1/2 transform items-center gap-1 transition-all duration-200',
            isEditing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
            {isEditing ? (
              <>
                <input
                  type="text"
                  value={editingSessionName}
                  onChange={(event) => onEditingSessionNameChange(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') {
                      saveEditedSession();
                    } else if (event.key === 'Escape') {
                      onCancelEditingSession();
                    }
                  }}
                  onClick={(event) => event.stopPropagation()}
                  className="w-32 rounded-ui-sm border border-border bg-background px-2 py-1 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  autoFocus
                />
                <button
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-ui-sm transition-colors duration-fast ease-ui',
                    isSelected ? 'bg-background/90 hover:bg-background' : 'bg-success/10 hover:bg-success/20',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    saveEditedSession();
                  }}
                  title={t('tooltips.save')}
                >
                  <Check className="h-3 w-3 text-success" />
                </button>
                <button
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-ui-sm transition-colors duration-fast ease-ui',
                    isSelected ? 'bg-background/90 hover:bg-background' : 'bg-secondary hover:bg-secondary/70',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCancelEditingSession();
                  }}
                  title={t('tooltips.cancel')}
                >
                  <X className="h-3 w-3 text-muted-foreground" />
                </button>
              </>
            ) : (
              <>
                <button
                  disabled={isRenaming}
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-ui-sm transition-colors duration-fast ease-ui',
                    isSelected
                      ? 'bg-primary-foreground/15 hover:bg-primary-foreground/25'
                      : 'bg-secondary hover:bg-secondary/70',
                    isRenaming && 'cursor-wait opacity-100',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isRenaming) {
                      reliableActionQueue.nudge(renameKey);
                      return;
                    }
                    onStartEditingSession(session.id, sessionView.sessionName);
                  }}
                  title={isRenaming ? 'Запрос отправлен, пожалуйста, ожидайте…' : t('tooltips.editSessionName')}
                >
                  {isRenaming ? (
                    <Loader2 className={cn('h-3 w-3 animate-spin', isSelected ? 'text-primary-foreground' : 'text-primary')} />
                  ) : (
                    <Edit2 className={cn('h-3 w-3', isSelected ? 'text-primary-foreground' : 'text-muted-foreground')} />
                  )}
                </button>
                <button
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-ui-sm transition-colors duration-fast ease-ui',
                    isSelected
                      ? 'bg-primary-foreground/15 hover:bg-primary-foreground/25'
                      : 'bg-secondary hover:bg-secondary/70',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteSession(session, sessionView.sessionName);
                  }}
                  title={t('tooltips.closeSession', 'Архивировать или удалить')}
                >
                  <X className={cn('h-3 w-3', isSelected ? 'text-primary-foreground' : 'text-muted-foreground')} />
                </button>
              </>
            )}
          </div>
      </div>
    </div>
  );
}

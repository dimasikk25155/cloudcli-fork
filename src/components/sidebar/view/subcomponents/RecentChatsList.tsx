import React, { useEffect, useMemo, useState } from 'react';
import { Check, Eye, EyeOff, History, RotateCcw, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '../../../../lib/utils';
import type { Project } from '../../../../types/app';
import ProjectIcon from '../../../app-icon/ProjectIcon';
import AttentionStatusDot from '../../../attention/view/AttentionStatusDot';
import {
  RECENT_CHATS_PAGE_SIZE,
  type RecentChatRow,
  type RecentChatsUndo,
} from '../../utils/recentChats';

type RecentChatsListProps = {
  rows: RecentChatRow[];
  /** Rows before the search, for the empty state. */
  total: number;
  query: string;
  selectedSessionId: string | null;
  isMobile: boolean;
  /** Show the status dot («Ждут тебя» mod is on). */
  showStatus: boolean;
  undo: RecentChatsUndo | null;
  /** «Вернуть» request in flight: the button is busy. */
  restoring?: boolean;
  /** 'archive' / 'restore' — which server call failed (kept for compatibility). */
  error: 'archive' | 'restore' | null;
  projects?: Project[];
  excludedProjectIds?: string[];
  onToggleExcludeProject?: (projectId: string) => void;
  dismissedRows?: RecentChatRow[];
  onRestoreDismissed?: (sessionId: string) => void;
  onResetFeed?: () => void;
  /** True when clicking ✕ archives the session globally (synced with projects and board). */
  archiveOnClose?: boolean;
  onOpen: (row: RecentChatRow) => void;
  onClose: (row: RecentChatRow) => void;
  onUndo: () => void;
  t: TFunction;
};

/**
 * «Все сессии»: live feed of sessions starting from zero (`sinceAt`) with project
 * exclusions and tab-local dismiss (`✕` hides the chat ONLY inside this tab).
 */
export default function RecentChatsList({
  rows,
  total,
  query,
  selectedSessionId,
  isMobile,
  showStatus,
  undo,
  restoring = false,
  error,
  projects = [],
  excludedProjectIds = [],
  onToggleExcludeProject,
  dismissedRows = [],
  onRestoreDismissed,
  onResetFeed,
  archiveOnClose = false,
  onOpen,
  onClose,
  onUndo,
  t,
}: RecentChatsListProps) {
  const [pages, setPages] = useState(1);
  const [showExclusions, setShowExclusions] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);

  useEffect(() => setPages(1), [query]);
  useEffect(() => {
    if (dismissedRows.length === 0) {
      setShowDismissed(false);
    }
  }, [dismissedRows.length]);

  const excludedSet = useMemo(() => new Set(excludedProjectIds), [excludedProjectIds]);
  const sortedProjects = useMemo(() => {
    if (projects.length === 0) return [];
    return [...projects].sort((a, b) => {
      const aExcluded = excludedSet.has(a.projectId) ? 0 : 1;
      const bExcluded = excludedSet.has(b.projectId) ? 0 : 1;
      if (aExcluded !== bExcluded) return aExcluded - bExcluded;
      return (a.displayName || '').localeCompare(b.displayName || '', undefined, { sensitivity: 'base' });
    });
  }, [excludedSet, projects]);

  const limit = RECENT_CHATS_PAGE_SIZE * pages;
  const shown = rows.slice(0, limit);
  const showControls = Boolean(onToggleExcludeProject || onResetFeed || dismissedRows.length > 0);

  // Sticks to the top of the scroll area: the bar must be seen from any
  // scroll position, so its background is an opaque theme token.
  const bar = (undo || error) ? (
    <div data-recent-bar className="sticky top-0 z-10 space-y-1 bg-background pb-1">
      {undo && (
        <div
          role="status"
          data-recent-undo={undo.kind === 'reset' ? 'reset' : undo.sessionId}
          className="mx-2 flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-foreground max-md:py-0"
        >
          <span className="min-w-0 truncate">
            {undo.kind === 'reset'
              ? t('recent.feedCleared', 'Список очищен')
              : undo.kind === 'archive'
                ? t('recent.archived', 'Чат в архиве')
                : t('recent.hiddenFromList', 'Скрыто из «Всех сессий»')}
          </span>
          <button
            type="button"
            onClick={onUndo}
            disabled={restoring}
            aria-busy={restoring ? 'true' : undefined}
            data-recent-undo-button
            className="flex flex-shrink-0 touch-manipulation items-center justify-center font-medium text-primary hover:underline disabled:opacity-60 max-md:min-h-[44px] max-md:min-w-[44px] max-md:px-2"
          >
            {t('recent.undo', 'Вернуть')}
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="mx-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error === 'restore'
            ? t('recent.restoreFailed', 'Не удалось вернуть чат. Попробуйте снова.')
            : t('messages.deleteSessionFailed', 'Не удалось скрыть чат. Попробуйте снова.')}
        </div>
      )}
    </div>
  ) : null;

  const controls = showControls ? (
    <div data-recent-controls className="space-y-1.5 px-2 pb-1.5 pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {onToggleExcludeProject && (
          <button
            type="button"
            data-recent-exclusions-toggle
            aria-expanded={showExclusions}
            onClick={() => setShowExclusions((prev) => !prev)}
            className={cn(
              'inline-flex h-7 touch-manipulation items-center gap-1.5 rounded-ui-md border px-2 text-xs font-medium transition-colors',
              showExclusions || excludedProjectIds.length > 0
                ? 'border-primary/40 bg-accent text-foreground'
                : 'border-border/70 bg-muted/40 text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <EyeOff className="h-3.5 w-3.5 flex-shrink-0 text-primary" aria-hidden />
            <span>{t('recent.exclusions', 'Исключения')}</span>
            {excludedProjectIds.length > 0 && (
              <span
                data-recent-exclusions-count
                className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground"
              >
                {excludedProjectIds.length}
              </span>
            )}
          </button>
        )}

        {dismissedRows.length > 0 && (
          <button
            type="button"
            data-recent-dismissed-toggle
            aria-pressed={showDismissed}
            onClick={() => setShowDismissed((prev) => !prev)}
            className={cn(
              'inline-flex h-7 touch-manipulation items-center gap-1.5 rounded-ui-md border px-2 text-xs font-medium transition-colors',
              showDismissed
                ? 'border-primary/40 bg-accent text-foreground'
                : 'border-border/70 bg-muted/40 text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <Eye className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
            <span>{t('recent.hiddenTab', 'Скрытые')}</span>
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-foreground">
              {dismissedRows.length}
            </span>
          </button>
        )}

        {onResetFeed && total > 0 && !showDismissed && (
          <button
            type="button"
            data-recent-reset-button
            onClick={onResetFeed}
            title={t('recent.resetTooltip', 'Скрыть текущие и вести список с нуля')}
            className="ml-auto inline-flex h-7 touch-manipulation items-center gap-1 rounded-ui-md border border-border/70 bg-muted/40 px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          >
            <RotateCcw className="h-3 w-3 flex-shrink-0" aria-hidden />
            <span>{t('recent.resetFeed', 'Очистить')}</span>
          </button>
        )}
      </div>

      {showExclusions && onToggleExcludeProject && (
        <div
          data-recent-exclusions-panel
          className="rounded-ui-md border border-border bg-card p-1.5"
        >
          <p className="px-1.5 pb-1 text-[11px] text-muted-foreground">
            {t('recent.exclusionsHint', 'Исключённые проекты не появляются во «Всех сессиях».')}
          </p>
          {sortedProjects.length === 0 ? (
            <p className="px-1.5 py-2 text-xs text-muted-foreground">
              {t('recent.noProjectsToExclude', 'Проекты ещё не загружены')}
            </p>
          ) : (
            <div className="max-h-52 space-y-0.5 overflow-y-auto">
              {sortedProjects.map((project) => {
                const excluded = excludedSet.has(project.projectId);
                return (
                  <button
                    key={project.projectId}
                    type="button"
                    data-recent-exclude-project={project.projectId}
                    aria-pressed={excluded}
                    onClick={() => onToggleExcludeProject(project.projectId)}
                    className={cn(
                      'flex w-full touch-manipulation items-center gap-2 rounded-ui-sm px-2 py-1.5 text-left text-xs transition-colors',
                      excluded
                        ? 'bg-accent text-foreground'
                        : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                    )}
                  >
                    <ProjectIcon project={project} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{project.displayName}</span>
                    {excluded && (
                      <span className="inline-flex items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                        <Check className="h-3 w-3" aria-hidden />
                        Скрыт
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  ) : null;

  if (showDismissed && dismissedRows.length > 0) {
    return (
      <div data-recent-list className="space-y-0.5 px-1 md:px-0">
        {bar}
        {controls}
        <div data-recent-dismissed-list className="space-y-0.5">
          <p className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
            {t('recent.dismissedHeader', 'Скрыты из этой вкладки')}
          </p>
          {dismissedRows.map((row) => {
            const title = row.title || t('recent.untitled', 'Новая сессия');
            return (
              <div
                key={row.sessionId}
                data-recent-dismissed-chat={row.sessionId}
                className="flex items-center gap-1 rounded-ui-md hover:bg-accent/50"
              >
                <button
                  type="button"
                  onClick={() => onOpen(row)}
                  className={cn(
                    'flex min-w-0 flex-1 touch-manipulation items-center gap-2.5 px-2 text-left',
                    isMobile ? 'min-h-[48px] py-1.5' : 'min-h-[44px] py-1',
                  )}
                >
                  <ProjectIcon
                    project={{
                      projectId: row.projectId,
                      displayName: row.projectName,
                      fullPath: row.project?.fullPath ?? '',
                    }}
                    size="sm"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] leading-tight text-muted-foreground">
                      {row.projectName}
                    </span>
                    <span className="block truncate text-[13px] leading-snug text-foreground">
                      {title}
                    </span>
                  </span>
                </button>
                {onRestoreDismissed && (
                  <button
                    type="button"
                    data-recent-restore-dismissed={row.sessionId}
                    onClick={() => onRestoreDismissed(row.sessionId)}
                    title={t('recent.restoreToList', 'Вернуть в список')}
                    aria-label={t('recent.restoreToList', 'Вернуть в список')}
                    className={cn(
                      'mr-1 flex flex-shrink-0 touch-manipulation items-center gap-1 rounded-ui-md px-2 text-xs font-medium text-primary transition-colors hover:bg-accent',
                      isMobile ? 'h-11' : 'h-7',
                    )}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    <span>{t('recent.undo', 'Вернуть')}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div data-recent-list>
        {bar}
        {controls}
        <div className="px-4 py-12 text-center md:py-8" data-recent-empty={total > 0 ? 'search' : 'none'}>
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border/70 bg-muted/50 md:mb-3">
            <History className="h-6 w-6 text-muted-foreground" />
          </div>
          <p className="text-sm text-muted-foreground">
            {total > 0
              ? t('recent.noMatchingSessions', 'Ничего не нашлось')
              : t('recent.emptyHint', 'Пока пусто — здесь появятся новые и обновлённые чаты. ✕ скрывает чат только из этой вкладки.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div data-recent-list className="space-y-0.5 px-1 md:px-0">
      {bar}
      {controls}
      {shown.map((row) => {
        const isSelected = row.sessionId === selectedSessionId;
        const title = row.title || t('recent.untitled', 'Новая сессия');
        return (
          <div
            key={row.sessionId}
            data-recent-chat={row.sessionId}
            aria-current={isSelected ? 'true' : undefined}
            className={cn(
              'group flex items-center gap-1 rounded-ui-md transition-colors',
              isSelected ? 'bg-primary text-primary-foreground shadow-sm' : 'hover:bg-accent/50',
            )}
          >
            <button
              type="button"
              onClick={() => onOpen(row)}
              className={cn(
                'flex min-w-0 flex-1 touch-manipulation items-center gap-2.5 px-2 text-left',
                isMobile ? 'min-h-[48px] py-1.5' : 'min-h-[44px] py-1',
              )}
            >
              <ProjectIcon
                project={{
                  projectId: row.projectId,
                  displayName: row.projectName,
                  fullPath: row.project?.fullPath ?? '',
                }}
                size="sm"
              />
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block truncate text-[11px] leading-tight',
                    isSelected ? 'text-primary-foreground/75' : 'text-muted-foreground',
                  )}
                  data-recent-project
                >
                  {row.projectName}
                </span>
                <span
                  className={cn(
                    'block truncate text-[13px] leading-snug',
                    isSelected
                      ? 'font-semibold text-primary-foreground'
                      : cn('text-foreground', row.unread ? 'font-semibold' : 'font-normal'),
                  )}
                  data-recent-title
                >
                  {title}
                </span>
              </span>
              {showStatus && <AttentionStatusDot item={row.item} />}
            </button>
            <button
              type="button"
              onClick={() => onClose(row)}
              aria-label={archiveOnClose
                ? t('recent.closeChat', 'Архивировать чат')
                : t('recent.hideFromList', 'Скрыть из «Всех сессий»')}
              title={archiveOnClose
                ? t('recent.closeChat', 'Архивировать чат')
                : t('recent.hideFromList', 'Скрыть из «Всех сессий»')}
              className={cn(
                'relative mr-1 flex flex-shrink-0 touch-manipulation items-center justify-center rounded-ui-md transition-colors',
                isSelected
                  ? 'text-primary-foreground/80 hover:bg-primary-foreground/15 hover:text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                isMobile ? 'h-11 w-11' : 'h-7 w-7 opacity-60 group-hover:opacity-100',
              )}
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        );
      })}
      {rows.length > limit && (
        <button
          type="button"
          onClick={() => setPages((current) => current + 1)}
          className="mt-1 w-full rounded-ui-md px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground max-md:min-h-[44px]"
        >
          {t('recent.showMore', 'Показать ещё')}
        </button>
      )}
    </div>
  );
}

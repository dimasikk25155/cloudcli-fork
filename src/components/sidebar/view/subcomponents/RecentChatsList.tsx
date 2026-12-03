import React, { useEffect, useState } from 'react';
import { History, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '../../../../lib/utils';
import ProjectIcon from '../../../app-icon/ProjectIcon';
import AttentionStatusDot from '../../../attention/view/AttentionStatusDot';
import { RECENT_CHATS_PAGE_SIZE, type RecentChatRow } from '../../utils/recentChats';

type RecentChatsListProps = {
  rows: RecentChatRow[];
  /** Rows before the search, for the empty state. */
  total: number;
  query: string;
  selectedSessionId: string | null;
  isMobile: boolean;
  /** Show the status dot («Ждут тебя» mod is on). */
  showStatus: boolean;
  undo: { sessionId: string; title: string } | null;
  /** «Вернуть» request in flight: the button is busy. */
  restoring?: boolean;
  /** 'archive' / 'restore' — which server call failed. */
  error: 'archive' | 'restore' | null;
  onOpen: (row: RecentChatRow) => void;
  onClose: (row: RecentChatRow) => void;
  onUndo: () => void;
  t: TFunction;
};

/**
 * «Недавние»: one flat list of chats of every project, newest event first.
 * A row is the project (icon + name, small) over the chat title; no ages —
 * the order itself says what is fresher. ✕ archives at once, «Вернуть» for 6 s.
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
  onOpen,
  onClose,
  onUndo,
  t,
}: RecentChatsListProps) {
  const [pages, setPages] = useState(1);
  useEffect(() => setPages(1), [query]);
  const limit = RECENT_CHATS_PAGE_SIZE * pages;
  const shown = rows.slice(0, limit);

  // Sticks to the top of the scroll area: the bar must be seen from any
  // scroll position, so its background is an opaque theme token.
  const bar = (undo || error) ? (
    <div data-recent-bar className="sticky top-0 z-10 space-y-1 bg-background pb-1">
      {undo && (
        <div
          role="status"
          data-recent-undo={undo.sessionId}
          className="mx-2 flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-foreground max-md:py-0"
        >
          <span className="min-w-0 truncate">{t('recent.archived', 'Чат в архиве')}</span>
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
            : t('messages.deleteSessionFailed', 'Не удалось архивировать чат. Попробуйте снова.')}
        </div>
      )}
    </div>
  ) : null;

  if (rows.length === 0) {
    return (
      <div data-recent-list>
        {bar}
        <div className="px-4 py-12 text-center md:py-8" data-recent-empty={total > 0 ? 'search' : 'none'}>
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border/70 bg-muted/50 md:mb-3">
            <History className="h-6 w-6 text-muted-foreground" />
          </div>
          <p className="text-sm text-muted-foreground">
            {total > 0
              ? t('recent.noMatchingSessions', 'Ничего не нашлось')
              : t('recent.emptyHint', 'Здесь появятся чаты, где ты писал или агент ответил. ✕ — в архив.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div data-recent-list className="space-y-0.5 px-1 md:px-0">
      {bar}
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
              isSelected ? 'bg-primary/10' : 'hover:bg-accent/50',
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
                <span className="block truncate text-[11px] leading-tight text-muted-foreground" data-recent-project>
                  {row.projectName}
                </span>
                <span
                  className={cn(
                    'block truncate text-[13px] leading-snug text-foreground',
                    row.unread ? 'font-semibold' : 'font-normal',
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
              aria-label={t('recent.closeChat', 'Архивировать чат')}
              title={t('recent.closeChat', 'Архивировать чат')}
              className={cn(
                'relative mr-1 flex flex-shrink-0 touch-manipulation items-center justify-center rounded-ui-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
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

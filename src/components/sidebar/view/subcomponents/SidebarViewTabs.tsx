import React from 'react';
import type { TFunction } from 'i18next';

import { cn } from '../../../../lib/utils';
import type { SidebarView } from '../../utils/recentChats';

/**
 * «Проекты | Все сессии» — the two views of the sidebar: folders, or one flat
 * list of chats of every project. Same 24 px pill as the other header
 * switches, 44 px to the finger on a phone.
 */
export default function SidebarViewTabs({
  view,
  onChange,
  t,
}: {
  view: SidebarView;
  onChange: (view: SidebarView) => void;
  t: TFunction;
}) {
  const segment = (active: boolean, side: 'left' | 'right') => cn(
    'relative flex h-6 min-w-0 touch-manipulation items-center justify-center rounded-full px-2.5 text-[11px] font-medium leading-none transition-colors',
    'max-md:before:absolute max-md:before:-inset-y-2.5',
    side === 'left' ? 'max-md:before:-left-3 max-md:before:right-0' : 'max-md:before:-right-3 max-md:before:left-0',
    active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
  );

  return (
    <div
      role="group"
      aria-label={t('search.viewLabel', 'Вид списка')}
      // May shrink: on a 220 px panel or a 320 px phone the words are cut with
      // «…» instead of pushing the order switches and ⚡N past the edge.
      className="flex min-w-0 items-center rounded-full bg-muted/60 p-0.5"
      data-sidebar-view={view}
    >
      <button
        type="button"
        onClick={() => onChange('projects')}
        aria-pressed={view === 'projects'}
        className={segment(view === 'projects', 'left')}
      >
        <span className="truncate">{t('search.modeProjects', 'Проекты')}</span>
      </button>
      <button
        type="button"
        onClick={() => onChange('recent')}
        aria-pressed={view === 'recent'}
        className={segment(view === 'recent', 'right')}
      >
        <span className="truncate">{t('search.modeRecent', 'Все сессии')}</span>
      </button>
    </div>
  );
}

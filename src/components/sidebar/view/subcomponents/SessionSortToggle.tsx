import React from 'react';
import { CalendarPlus, MessageSquareText } from 'lucide-react';
import type { TFunction } from 'i18next';

import type { SessionSortOrder } from '../../types/types';

/**
 * Order of chats inside every project, one round icon button: it flips
 * creation order (calendar) and «by my last message» order (message). Not a
 * clock: the project order switch next to it is already one. The icon
 * shows the order that is on now; the hint says what a tap does.
 */
export default function SessionSortToggle({
  order,
  onChange,
  t,
}: {
  order: SessionSortOrder;
  onChange: (order: SessionSortOrder) => void;
  t: TFunction;
}) {
  const next: SessionSortOrder = order === 'prompt' ? 'created' : 'prompt';
  const label = order === 'prompt'
    ? t('sessionSort.promptHint', 'Сверху чат, где ты писал последним')
    : t('sessionSort.createdHint', 'Чаты по дате создания — новые сверху');
  const Icon = order === 'prompt' ? MessageSquareText : CalendarPlus;

  return (
    <button
      type="button"
      onClick={() => onChange(next)}
      title={label}
      aria-label={label}
      data-session-sort={order}
      // 24 px to the eye, 44 px to the finger on a phone.
      className="relative flex h-6 w-6 flex-shrink-0 touch-manipulation items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-colors hover:text-foreground max-md:before:absolute max-md:before:-inset-2.5 max-md:before:content-['']"
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

import React from 'react';

import { cn } from '../../../lib/utils';
import type { AttentionItem } from '../types';
import { describeAttention, type AttentionTone } from '../utils/attentionModel';
import { ATTENTION_DOT_COLOR } from '../utils/attentionColors';

/**
 * Theme-token colour per status. Waiting pulses (it blocks the agent);
 * finished states stay still so the eye goes to the blocker first.
 */
const ATTENTION_TONE_DOT: Record<AttentionTone, string> = {
  waiting: `${ATTENTION_DOT_COLOR.waiting} animate-pulse`,
  failed: ATTENTION_DOT_COLOR.failed,
  done: ATTENTION_DOT_COLOR.done,
  working: ATTENTION_DOT_COLOR.working,
};

type AttentionStatusDotProps = {
  item: AttentionItem;
  className?: string;
};

/** Small coloured status dot with the status caption as aria-label and title. */
export default function AttentionStatusDot({ item, className }: AttentionStatusDotProps) {
  const { tone, statusLabel } = describeAttention(item);
  return (
    <span
      role="img"
      aria-label={statusLabel}
      title={statusLabel}
      data-attention-state={item.state}
      className={cn('inline-block h-2 w-2 flex-shrink-0 rounded-full', ATTENTION_TONE_DOT[tone], className)}
    />
  );
}

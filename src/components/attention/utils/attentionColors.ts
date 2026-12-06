/**
 * Цвета состояний сессии — одни на все места (точки сайдбара, «Ждут тебя»,
 * полоса «работают · ждут · готово · упали», треды).
 * Привычная «светофорная» логика по просьбе Димы (06.12):
 * жёлтый — процесс идёт, оранжевый — ждёт тебя, зелёный — готово, красный — упало.
 * Цвета фиксированные, не токены темы: `--warning` в разных темах то жёлтый, то оранжевый.
 */
export type AttentionColorState = 'working' | 'waiting' | 'done' | 'failed';

export const ATTENTION_DOT_COLOR: Record<AttentionColorState, string> = {
  working: 'bg-yellow-400',
  waiting: 'bg-orange-500',
  done: 'bg-emerald-500',
  failed: 'bg-destructive',
};

export const ATTENTION_TEXT_COLOR: Record<AttentionColorState, string> = {
  working: 'text-yellow-500',
  waiting: 'text-orange-500',
  done: 'text-emerald-500',
  failed: 'text-destructive',
};

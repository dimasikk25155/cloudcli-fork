import React from 'react';
import { Bot, CalendarClock, ChevronDown, ChevronRight, Target } from 'lucide-react';

import { cn } from '../../lib/utils';
import { useBotsHealth } from '../consigliere/useBotsHealth';
import { usePlannerAttention } from '../consigliere/usePlannerAttention';
import GoalsBoardPanel from '../goals-board/GoalsBoardPanel';
import { goalsBoardStore, useGoalsBoard } from '../goals-board/useGoalsBoard';
import { requestHubPanel } from '../hub/hubPanels';

import type { PulseSpoilerKey } from './pulseSpoilers';

export type PulseSpoilerTone = 'default' | 'warning' | 'danger' | 'accent';

export type PulseSpoilerSectionProps = {
  id: PulseSpoilerKey;
  title: string;
  icon: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  badge?: React.ReactNode;
  tone?: PulseSpoilerTone;
  children: React.ReactNode;
};

const TONE_BORDER_CLASS: Record<PulseSpoilerTone, string> = {
  default: 'border-border',
  warning: 'border-warning/40',
  danger: 'border-rose-500/40',
  accent: 'border-primary/35',
};

export function PulseSpoilerSection({
  id,
  title,
  icon,
  open,
  onToggle,
  badge,
  tone = 'default',
  children,
}: PulseSpoilerSectionProps) {
  return (
    <section
      data-pulse-spoiler={id}
      data-pulse-spoiler-open={open ? 'true' : 'false'}
      className={cn(
        'overflow-hidden rounded-lg border bg-background/50 transition-colors',
        TONE_BORDER_CLASS[tone],
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-muted/45"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
        )}
        <span className="flex flex-shrink-0 items-center">{icon}</span>
        <span className="min-w-0 truncate text-[11px] font-bold uppercase tracking-wider text-foreground/85">
          {title}
        </span>
        {badge !== undefined && badge !== null && (
          <span className="ml-auto flex-shrink-0">{badge}</span>
        )}
      </button>
      {open && <div className="border-t border-border/55">{children}</div>}
    </section>
  );
}

type PulseGoalsSectionProps = {
  open: boolean;
  onToggle: () => void;
  onOpenChat?: (sessionId: string) => void;
};

export function PulseGoalsSection({ open, onToggle, onOpenChat }: PulseGoalsSectionProps) {
  const { enabled, board } = useGoalsBoard();
  if (!enabled) return null;

  const openCount = board.open.length;

  return (
    <PulseSpoilerSection
      id="goals"
      title="Цели"
      icon={<Target className="h-3.5 w-3.5 text-sky-500" />}
      open={open}
      onToggle={onToggle}
      tone={openCount > 0 ? 'accent' : 'default'}
      badge={(
        <span
          className={cn(
            'rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none',
            openCount > 0
              ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
              : 'text-muted-foreground',
          )}
        >
          {openCount}
        </span>
      )}
    >
      <GoalsBoardPanel
        board={board}
        actions={goalsBoardStore}
        onOpenChat={onOpenChat}
        variant="popover"
      />
    </PulseSpoilerSection>
  );
}

type PulseWidgetProps = {
  enabled: boolean;
  open: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
};

function kindTag(kind: 'event' | 'card' | 'sub'): string {
  if (kind === 'card') return 'Платёж';
  if (kind === 'sub') return 'Подписка';
  return 'Событие';
}

export function PulseDeadlinesSection({ enabled, open, onToggle, onNavigate }: PulseWidgetProps) {
  const { items, allItems } = usePlannerAttention(enabled);
  const near30 = allItems.filter((item) => item.within30Days);
  const totalCount = allItems.length;
  const preview = (near30.length > 0 ? near30 : allItems).slice(0, 6);
  const heading = near30.length > 0 ? 'Ближайшие 30 дней' : totalCount > 0 ? 'Позже 30 дней' : 'Ближайшие 30 дней';

  const openPlanner = () => {
    onNavigate?.();
    requestHubPanel('consigliere');
  };

  return (
    <PulseSpoilerSection
      id="deadlines"
      title={heading}
      icon={<CalendarClock className={cn('h-3.5 w-3.5', items.length > 0 ? 'text-rose-500' : 'text-muted-foreground')} />}
      open={open}
      onToggle={onToggle}
      tone={items.length > 0 ? 'danger' : near30.length > 0 ? 'warning' : 'default'}
      badge={(
        <span
          className={cn(
            'rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none',
            items.length > 0
              ? 'bg-rose-500/15 text-rose-500'
              : near30.length > 0
                ? 'bg-warning/15 text-warning'
                : 'text-muted-foreground',
          )}
        >
          {near30.length}
        </span>
      )}
    >
      {preview.length === 0 ? (
        <div className="px-2.5 py-2 text-[11.2px] text-muted-foreground">
          В ближайшие 30 дней чисто.
        </div>
      ) : (
        <div>
          <div className="divide-y divide-border/50">
            {preview.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={openPlanner}
                className="flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-muted/50"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-medium text-foreground">{item.title}</div>
                  <div className="truncate text-[10.5px] text-muted-foreground">
                    {kindTag(item.kind)}
                    {item.detail ? ` · ${item.detail}` : ''}
                  </div>
                </div>
                {item.whenBadge && (
                  <span
                    className={cn(
                      'mt-0.5 flex-shrink-0 text-[10.5px]',
                      item.urgency === 'overdue'
                        ? 'font-semibold text-rose-500'
                        : item.inWindow
                          ? 'font-semibold text-warning'
                          : 'text-muted-foreground',
                    )}
                  >
                    {item.whenBadge}
                  </span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={openPlanner}
            className="flex w-full items-center justify-between border-t border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <span>Открыть весь список дедлайнов</span>
            <span className="font-mono">{totalCount} →</span>
          </button>
        </div>
      )}
    </PulseSpoilerSection>
  );
}

export function PulseBotsSection({ enabled, open, onToggle, onNavigate }: PulseWidgetProps) {
  const { bots, ok, loading } = useBotsHealth(enabled);
  const downCount = bots.filter((b) => !b.ok).length;
  const outdatedCount = bots.filter((b) => b.ok && b.outdated).length;

  const openServer = () => {
    onNavigate?.();
    requestHubPanel('server');
  };

  const badgeLabel =
    bots.length === 0
      ? ok === false
        ? 'ошибка'
        : ''
      : downCount > 0
        ? `${downCount} не на связи`
        : outdatedCount > 0
          ? `${outdatedCount} старая`
          : `${bots.length} ок`;

  const badgeColor =
    downCount > 0 || (bots.length === 0 && ok === false)
      ? 'bg-rose-500/15 text-rose-500'
      : outdatedCount > 0
        ? 'bg-amber-500/15 text-amber-500'
        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';

  const tone: PulseSpoilerTone =
    downCount > 0 || (bots.length === 0 && ok === false)
      ? 'danger'
      : outdatedCount > 0
        ? 'warning'
        : 'default';

  return (
    <PulseSpoilerSection
      id="bots"
      title="Боты"
      icon={
        <Bot
          className={cn(
            'h-3.5 w-3.5',
            downCount > 0 ? 'text-rose-500' : outdatedCount > 0 ? 'text-amber-500' : 'text-muted-foreground',
          )}
        />
      }
      open={open}
      onToggle={onToggle}
      tone={tone}
      badge={badgeLabel ? (
        <span className={cn('rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none', badgeColor)}>
          {badgeLabel}
        </span>
      ) : null}
    >
      {loading && bots.length === 0 ? (
        <div className="px-2.5 py-2 text-[11.2px] text-muted-foreground">
          Проверяю ботов…
        </div>
      ) : bots.length === 0 ? (
        <div className="px-2.5 py-2 text-[11.2px] text-muted-foreground">
          Пока нет данных.
        </div>
      ) : (
        <div className="divide-y divide-border/50">
          {bots.map((bot) => (
            <button
              key={bot.id}
              type="button"
              onClick={openServer}
              className="flex w-full items-start gap-2 px-2.5 py-2 text-left transition-colors hover:bg-muted/50"
            >
              <span
                className={cn(
                  'mt-1.5 h-2 w-2 flex-shrink-0 rounded-full',
                  !bot.ok ? 'bg-rose-500' : bot.outdated ? 'bg-amber-500' : 'bg-emerald-500',
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-foreground">{bot.label}</div>
                <div className="truncate text-[10.5px] text-muted-foreground">{bot.detail}</div>
                {bot.version && (
                  <div
                    className={cn(
                      'truncate text-[10.5px]',
                      bot.outdated ? 'text-amber-500' : 'text-muted-foreground',
                    )}
                  >
                    {bot.outdated ? `старая версия: ${bot.version}` : `версия ${bot.version}`}
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </PulseSpoilerSection>
  );
}

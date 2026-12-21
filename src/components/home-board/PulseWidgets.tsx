import React from 'react';

import { cn } from '../../lib/utils';
import { useBotsHealth } from '../consigliere/useBotsHealth';
import { usePlannerAttention } from '../consigliere/usePlannerAttention';
import { requestHubPanel } from '../hub/hubPanels';

type PulseWidgetProps = {
  enabled: boolean;
  onNavigate?: () => void;
};

function kindTag(kind: 'event' | 'card' | 'sub'): string {
  if (kind === 'card') return 'Платёж';
  if (kind === 'sub') return 'Подписка';
  return 'Событие';
}

export function PulseDeadlinesSection({ enabled, onNavigate }: PulseWidgetProps) {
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
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">
        <span>{heading}</span>
        <span
          className={cn(
            'font-mono',
            items.length > 0 ? 'text-rose-500' : near30.length > 0 ? 'text-warning' : 'text-muted-foreground',
          )}
        >
          {near30.length}
        </span>
      </div>
      {preview.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.2px] text-muted-foreground">
          В ближайшие 30 дней чисто.
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border border-border bg-background/50">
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
    </div>
  );
}

export function PulseBotsSection({ enabled, onNavigate }: PulseWidgetProps) {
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
      ? 'text-rose-500'
      : outdatedCount > 0
        ? 'text-amber-500'
        : 'text-emerald-500';

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">
        <span>Боты</span>
        {badgeLabel && <span className={cn('font-mono normal-case', badgeColor)}>{badgeLabel}</span>}
      </div>
      {loading && bots.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.2px] text-muted-foreground">
          Проверяю ботов…
        </div>
      ) : bots.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.2px] text-muted-foreground">
          Пока нет данных.
        </div>
      ) : (
        <div className="divide-y divide-border/50 overflow-hidden rounded-md border border-border bg-background/50">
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
    </div>
  );
}

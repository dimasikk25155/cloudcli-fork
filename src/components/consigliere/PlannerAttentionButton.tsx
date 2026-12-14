import { Bell } from 'lucide-react';
import { useState } from 'react';

import { requestHubPanel } from '../hub/hubPanels';
import { usePlannerAttention } from './usePlannerAttention';

export function CountDot({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1 -top-1 z-[2] flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-semibold leading-none text-white">
      {count > 9 ? '9+' : count}
    </span>
  );
}

export default function PlannerAttentionButton() {
  const { items, allItems } = usePlannerAttention();
  const [open, setOpen] = useState(false);
  const count = items.length;
  const near30 = allItems.filter((item) => item.within30Days);
  const totalCount = allItems.length;
  const hot = count > 0;
  const preview = (near30.length > 0 ? near30 : allItems).slice(0, 8);

  function openPlanner() {
    setOpen(false);
    requestHubPanel('consigliere');
  }

  const summary = hot
    ? items.map((item) => item.label).join('\n')
    : near30.length > 0
      ? `Дедлайнов в ближайшие 30 дней: ${near30.length}`
      : 'В ближайшие 30 дней чисто';

  function kindTag(kind: 'event' | 'card' | 'sub'): string {
    if (kind === 'card') return 'Платёж';
    if (kind === 'sub') return 'Подписка';
    return 'Событие';
  }

  return (
    <div
      className="relative flex-shrink-0"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={openPlanner}
        title={summary}
        aria-label={hot ? `Канцелярия: ${count} на глазах` : `Канцелярия: дедлайнов за 30 дней ${near30.length}`}
        className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
          hot
            ? 'text-rose-600 hover:bg-rose-500/15 dark:text-rose-400'
            : 'text-foreground/70 hover:bg-accent hover:text-foreground'
        }`}
      >
        <Bell className="h-4 w-4" strokeWidth={hot ? 2.4 : 1.8} />
        <CountDot count={count} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-80 overflow-hidden rounded-xl border border-border bg-popover py-1.5 text-popover-foreground shadow-lg">
          <div className="flex items-center justify-between px-3 pb-1.5">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
              {near30.length > 0 ? 'Ближайшие 30 дней' : totalCount > 0 ? 'Позже 30 дней' : 'Чисто'}
            </p>
            {near30.length > 0 && (
              <span className="text-[11px] text-muted-foreground">{near30.length}</span>
            )}
          </div>
          {preview.length > 0 ? (
            <>
              <div className="max-h-80 overflow-y-auto">
                {preview.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={openPlanner}
                    className="flex w-full items-start justify-between gap-2 px-3 py-1.5 text-left hover:bg-accent"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm text-foreground">{item.title}</div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {kindTag(item.kind)}
                        {item.detail ? ` · ${item.detail}` : ''}
                      </div>
                    </div>
                    <span
                      className={`mt-0.5 flex-shrink-0 text-[11px] ${
                        item.urgency === 'overdue'
                          ? 'font-medium text-rose-600 dark:text-rose-400'
                          : item.inWindow
                            ? 'font-medium text-amber-700 dark:text-amber-300'
                            : 'text-muted-foreground'
                      }`}
                    >
                      {item.whenBadge || ''}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={openPlanner}
                className="mt-1 flex w-full items-center justify-between border-t border-border/60 px-3 pt-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <span>Открыть весь список дедлайнов</span>
                <span>{totalCount} →</span>
              </button>
            </>
          ) : (
            <p className="px-3 py-1.5 text-sm text-muted-foreground">Дедлайнов в списке пока нет.</p>
          )}
        </div>
      )}
    </div>
  );
}

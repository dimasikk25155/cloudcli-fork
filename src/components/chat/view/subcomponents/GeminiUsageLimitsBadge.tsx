import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { GaugeIcon, RefreshCwIcon } from 'lucide-react';

import {
  getGeminiLimits,
  refreshGeminiLimits,
  selectGeminiLimitPool,
  subscribeGeminiLimits,
  type GeminiLimitPool,
  type GeminiUsageLimits,
} from '../../../../utils/geminiUsageLimits';
import { formatResetMoscow } from '../../../../utils/usageLimits';

import { CHIP_METER, CHIP_METER_ICON } from './composerChips';

const POLL_INTERVAL_MS = 60_000;
const CHIP_CLASS = CHIP_METER;

function pctTone(pct: number | null): string {
  if (pct === null) return 'text-muted-foreground';
  if (pct >= 90) return 'text-destructive';
  if (pct >= 70) return 'text-warning';
  return 'text-foreground';
}

function pctLabel(pct: number | null): string {
  return pct === null ? '—' : `${Math.round(pct)}%`;
}

function poolTitle(pool: GeminiLimitPool, fallback: string): string {
  if (/gemini/i.test(pool.name)) return 'Модели Gemini';
  if (/claude|gpt/i.test(pool.name)) return 'Claude и GPT в Antigravity';
  return pool.name || fallback;
}

function WindowDetails({
  label,
  utilization,
  remainingPct,
  resetsAt,
  withDay,
}: {
  label: string;
  utilization: number | null;
  remainingPct: number | null;
  resetsAt: string | null;
  withDay?: boolean;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">{label}</span>
        <span className={`font-medium tabular-nums ${pctTone(utilization)}`}>
          {utilization === null
            ? '—'
            : `${Math.round(utilization)}%${remainingPct !== null ? ` (ост. ${Math.round(remainingPct)}%)` : ''}`}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">сброс</span>
        <span className="tabular-nums">{formatResetMoscow(resetsAt, withDay)}</span>
      </div>
    </div>
  );
}

export function GeminiLimitsContent({
  usage,
  model,
  refreshing,
  onRefresh,
}: {
  usage: GeminiUsageLimits | null;
  model?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const { active, secondary } = selectGeminiLimitPool(usage, model);

  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-semibold">Лимиты Antigravity</span>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            title="Обновить лимиты"
            aria-label="Обновить лимиты Antigravity"
          >
            <RefreshCwIcon className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
            <span>Обновить</span>
          </button>
        )}
      </div>

      {active ? (
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-muted-foreground">{poolTitle(active, 'Активный пул')}</div>
          <WindowDetails
            label="5-часовое окно"
            utilization={active.fiveHour?.utilization ?? null}
            remainingPct={active.fiveHour?.remainingPct ?? null}
            resetsAt={active.fiveHour?.resetsAt ?? null}
          />
          <div className="border-t border-border/60" />
          <WindowDetails
            label="Неделя (7 дней)"
            utilization={active.sevenDay?.utilization ?? null}
            remainingPct={active.sevenDay?.remainingPct ?? null}
            resetsAt={active.sevenDay?.resetsAt ?? null}
            withDay
          />
          {secondary && (
            <>
              <div className="border-t border-border/60" />
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {poolTitle(secondary, 'Другой пул')}
                </div>
                <div className="flex items-center justify-between gap-3 text-muted-foreground">
                  <span>5ч / 7д</span>
                  <span className="tabular-nums text-foreground">
                    {pctLabel(secondary.fiveHour?.utilization ?? null)} · {pctLabel(secondary.sevenDay?.utilization ?? null)}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="mb-2 text-muted-foreground">Данные о лимитах Antigravity недоступны.</div>
      )}

      {usage && (
        <div className="mt-2 border-t border-border/60 pt-2 text-muted-foreground">
          Обновлено: {formatResetMoscow(usage.fetchedAt)}
        </div>
      )}
    </>
  );
}

export default function GeminiUsageLimitsBadge({ model }: { model?: string }) {
  const usage = useSyncExternalStore(subscribeGeminiLimits, getGeminiLimits, getGeminiLimits);
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [position, setPosition] = useState({ left: 16, bottom: 16 });
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const positionPanel = useCallback(() => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({
      left: Math.max(16, Math.min(rect.left, window.innerWidth - 304)),
      bottom: window.innerHeight - rect.top + 8,
    });
  }, []);

  useEffect(() => {
    void refreshGeminiLimits();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshGeminiLimits();
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', pointer);
    document.addEventListener('keydown', keyboard);
    window.addEventListener('resize', positionPanel);
    document.addEventListener('scroll', positionPanel, true);
    return () => {
      document.removeEventListener('pointerdown', pointer);
      document.removeEventListener('keydown', keyboard);
      window.removeEventListener('resize', positionPanel);
      document.removeEventListener('scroll', positionPanel, true);
    };
  }, [open, positionPanel]);

  const { active } = selectGeminiLimitPool(usage, model);
  const fiveHourPct = active?.fiveHour?.utilization ?? null;
  const sevenDayPct = active?.sevenDay?.utilization ?? null;
  const fiveHourResetsAt = active?.fiveHour?.resetsAt ?? null;
  const sevenDayResetsAt = active?.sevenDay?.resetsAt ?? null;

  const tooltip = [
    `Лимиты Antigravity${active ? ` (${poolTitle(active, 'Gemini')})` : ''}`,
    `5-часовое окно: ${pctLabel(fiveHourPct)}${active?.fiveHour ? ` (осталось ${Math.round(active.fiveHour.remainingPct)}%)` : ''}, сброс ${formatResetMoscow(fiveHourResetsAt)}`,
    `Неделя (7 дней): ${pctLabel(sevenDayPct)}${active?.sevenDay ? ` (осталось ${Math.round(active.sevenDay.remainingPct)}%)` : ''}, сброс ${formatResetMoscow(sevenDayResetsAt, true)}`,
  ].join('\n');

  const handleRefresh = () => {
    setRefreshing(true);
    void refreshGeminiLimits({ force: true }).finally(() => setRefreshing(false));
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        className={CHIP_CLASS}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`Лимиты Antigravity: 5ч ${pctLabel(fiveHourPct)}, 7д ${pctLabel(sevenDayPct)}. Показать подробности`}
        title={tooltip}
        onClick={() => {
          positionPanel();
          setOpen((value) => !value);
        }}
      >
        <GaugeIcon className={CHIP_METER_ICON} aria-hidden />
        <span className={`font-medium tabular-nums ${pctTone(fiveHourPct)}`}>5ч {pctLabel(fiveHourPct)}</span>
        <span aria-hidden className="text-muted-foreground/60">·</span>
        <span className={`font-medium tabular-nums ${pctTone(sevenDayPct)}`}>7д {pctLabel(sevenDayPct)}</span>
      </button>

      {open && createPortal(
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label="Лимиты Antigravity"
          style={position}
          className="fixed z-50 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-lg"
        >
          <GeminiLimitsContent usage={usage} model={model} refreshing={refreshing} onRefresh={handleRefresh} />
        </div>,
        document.body,
      )}
    </div>
  );
}

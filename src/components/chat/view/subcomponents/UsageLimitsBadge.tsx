import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GaugeIcon } from 'lucide-react';

import {
  formatResetMoscow,
  getUsageLimits,
  refreshUsageLimits,
  subscribeUsageLimits,
} from '../../../../utils/usageLimits';

import CodexUsageLimitsBadge from './CodexUsageLimitsBadge';
import GeminiUsageLimitsBadge from './GeminiUsageLimitsBadge';
import { CHIP_METER, CHIP_METER_ICON } from './composerChips';

const POLL_INTERVAL_MS = 60_000;

/** Official usage page of the Claude subscription — the badge links straight to it. */
const CLAUDE_USAGE_URL = 'https://claude.ai/new#settings/usage';

/** SuperGrok weekly pool — xAI does not expose this number to the CLI token. */
const GROK_USAGE_URL = 'https://grok.com/?_s=usage';

const CHIP_CLASS = CHIP_METER;

function pctTone(pct: number | null): string {
  if (pct === null) {
    return 'text-muted-foreground';
  }
  if (pct >= 90) {
    return 'text-destructive';
  }
  if (pct >= 70) {
    return 'text-warning';
  }
  return 'text-foreground';
}

function pctLabel(pct: number | null): string {
  return pct === null ? '—' : `${Math.round(pct)}%`;
}

/** Kimi models run either through the Claude provider (kimi-k3 etc.) or the
 * native Kimi engine (kimi-code/k3) — both carry "kimi" in the model id. */
function isKimiModel(model: string | undefined): boolean {
  return (model ?? '').toLowerCase().includes('kimi');
}

/** Local models run on our own GPU and consume no subscription at all, so the
 * badge must not show Claude's percentages next to them — that would read as
 * "you are burning your Max limit" when nothing is being spent. */
function isLocalModel(model: string | undefined): boolean {
  return (model ?? '').startsWith('local-');
}

/** Third-party subscriptions (see BYO_MODEL_MAP in claude-sdk.js) bill on their
 * own flat monthly plan, so Claude's percentages must not appear next to them
 * for the same reason as local models. Unlike Kimi, neither provider exposes a
 * usage endpoint we could poll, so this is a plain label rather than numbers. */
function ownPlanLabel(model: string | undefined): string | null {
  const id = (model ?? '').toLowerCase();
  if (id.startsWith('minimax')) {
    return 'MiniMax';
  }
  if (id.startsWith('glm-')) {
    return 'GLM';
  }
  return null;
}

function isGrokModel(model: string | undefined): boolean {
  return (model ?? '').toLowerCase().startsWith('grok');
}

type Props = {
  provider?: string;
  /** Currently selected model id — decides which subscription's limits to show. */
  model?: string;
};

/**
 * Compact subscription-limits badge for the composer toolbar: "5ч 16% · 7д 36%"
 * ("4ч …" for Kimi — its rolling window is 4 hours, not 5).
 * Routes Codex to its own limits store and RPC. Other subscriptions retain their
 * existing model-specific badge. Each store polls its endpoint once a minute.
 * On Claude it is a link to the official usage page (reset times live in the
 * hover tooltip); on Kimi — which has no such page — tapping still opens the
 * local panel with reset times (Moscow).
 */
export default function UsageLimitsBadge({ model, provider }: Props) {
  if (provider === 'codex' || (!provider && /^(gpt-|o\d)/i.test(model ?? ''))) return <CodexUsageLimitsBadge />;
  if (provider === 'gemini' || (!provider && /^gemini-/i.test(model ?? ''))) return <GeminiUsageLimitsBadge model={model} />;
  return <OtherUsageLimitsBadge model={model} provider={provider} />;
}

function OtherUsageLimitsBadge({ model, provider }: Props) {
  const usage = useSyncExternalStore(subscribeUsageLimits, getUsageLimits, getUsageLimits);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    refreshUsageLimits();
    const timer = setInterval(refreshUsageLimits, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  if (provider === 'grok' || isGrokModel(model)) {
    return (
      <a
        href={GROK_USAGE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={CHIP_CLASS}
        title="Расход SuperGrok — открыть на grok.com"
        aria-label="Расход SuperGrok — открыть на grok.com"
      >
        <GaugeIcon className={CHIP_METER_ICON} aria-hidden />
        <span className="font-medium">SuperGrok</span>
      </a>
    );
  }

  if (isLocalModel(model)) {
    return (
      <span
        className={CHIP_CLASS}
        title="Локальная модель на своей видеокарте — подписка не расходуется"
        aria-label="Локальная модель — лимиты подписки не расходуются"
      >
        <GaugeIcon className={CHIP_METER_ICON} aria-hidden />
        <span className="font-medium">Локально · без лимита</span>
      </span>
    );
  }

  const ownPlan = ownPlanLabel(model);
  if (ownPlan) {
    const ownPlanTitle = `${ownPlan} — своя подписка, лимит Claude не расходуется`;
    return (
      <span className={CHIP_CLASS} title={ownPlanTitle} aria-label={ownPlanTitle}>
        <GaugeIcon className={CHIP_METER_ICON} aria-hidden />
        <span className="font-medium">{ownPlan} · без лимита Claude</span>
      </span>
    );
  }

  const kimi = isKimiModel(model);

  const fiveHourPct = kimi ? (usage?.kimiFiveHourPct ?? null) : (usage?.fiveHourPct ?? null);
  const sevenDayPct = kimi ? (usage?.kimiSevenDayPct ?? null) : (usage?.sevenDayPct ?? null);
  const fiveHourResetsAt = kimi ? (usage?.kimiFiveHourResetsAt ?? null) : (usage?.fiveHourResetsAt ?? null);
  const sevenDayResetsAt = kimi ? (usage?.kimiSevenDayResetsAt ?? null) : (usage?.sevenDayResetsAt ?? null);

  const chipBody = (
    <>
      <GaugeIcon className={CHIP_METER_ICON} aria-hidden />
      <span className={`font-medium ${pctTone(fiveHourPct)}`}>{kimi ? '4ч' : '5ч'} {pctLabel(fiveHourPct)}</span>
      {/* Оба окна видны и на телефоне: показания стоят своей строкой. */}
      <span aria-hidden className="text-muted-foreground/60">·</span>
      <span className={`font-medium ${pctTone(sevenDayPct)}`}>7д {pctLabel(sevenDayPct)}</span>
    </>
  );

  if (!kimi) {
    const tooltip = [
      'Лимиты подписки Claude — открыть на claude.ai',
      `5-часовое окно: ${pctLabel(fiveHourPct)}, сброс ${formatResetMoscow(fiveHourResetsAt)}`,
      `Неделя (7 дней): ${pctLabel(sevenDayPct)}, сброс ${formatResetMoscow(sevenDayResetsAt, true)}`,
      `При ≥${usage?.threshold ?? 90}% пятичасового окна новые прогоны придерживаются — остаток зарезервирован под личные вопросы.`,
    ].join('\n');

    return (
      <a
        href={CLAUDE_USAGE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={CHIP_CLASS}
        title={tooltip}
        aria-label="Лимиты подписки Claude — открыть страницу расхода на claude.ai"
      >
        {chipBody}
      </a>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={CHIP_CLASS}
        title="Лимиты подписки Kimi"
        aria-label="Показать лимиты подписки Kimi"
      >
        {chipBody}
      </button>

      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-2 w-64 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-lg">
          <div className="mb-2 font-semibold">Лимиты подписки Kimi</div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">4-часовое окно</span>
              <span className={`font-medium ${pctTone(fiveHourPct)}`}>{pctLabel(fiveHourPct)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">сброс</span>
              <span>{formatResetMoscow(fiveHourResetsAt)}</span>
            </div>
            <div className="my-1.5 border-t border-border/60" />
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Неделя (7 дней)</span>
              <span className={`font-medium ${pctTone(sevenDayPct)}`}>{pctLabel(sevenDayPct)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">сброс</span>
              <span>{formatResetMoscow(sevenDayResetsAt, true)}</span>
            </div>
            <div className="my-1.5 border-t border-border/60" />
            <div className="text-muted-foreground">
              Отдельная подписка Kimi Code — модели Kimi не тратят лимит Claude. Показаны лимиты активной модели.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

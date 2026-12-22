import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../utils/api';

export type BillingItemKind = 'charge' | 'upcoming' | 'failed' | 'refund';

export type BillingFeedItem = {
  id: string;
  ts: number;
  date: string;
  kind: BillingItemKind;
  service: string;
  senderAddr: string;
  senderDomain: string;
  senderKey: string;
  subject: string;
  amount: number | null;
  currency: string | null;
  amountDisplay: string;
  invoiceNumber?: string;
  nextRenewalDate?: string | null;
  accountId: string;
  accountLabel: string;
  accountEmoji: string;
  accountEmail: string;
  uid?: number | null;
  gmailUrl?: string;
  pochtaUrl?: string;
};

export type UpcomingRenewalItem = {
  key: string;
  service: string;
  senderKey: string;
  amount: number | null;
  currency: string | null;
  amountDisplay: string;
  renewalDate: string;
  daysLeft: number;
  accountLabel: string;
  accountEmoji: string;
  gmailUrl?: string;
  pochtaUrl?: string;
};

export type MonthlyCurrencyTotal = {
  currency: string;
  amount: number;
  display: string;
};

export type BillingFeedSnapshot = {
  available: boolean;
  updatedAt: string;
  monthLabel: string;
  items: BillingFeedItem[];
  upcomingRenewals: UpcomingRenewalItem[];
  monthlyTotals: MonthlyCurrencyTotal[];
  mutedSenders: string[];
};

type BillingHookState = BillingFeedSnapshot & {
  loading: boolean;
  busy: boolean;
};

const POLL_MS = 60_000;

const EMPTY_SNAPSHOT: BillingFeedSnapshot = {
  available: false,
  updatedAt: '',
  monthLabel: '',
  items: [],
  upcomingRenewals: [],
  monthlyTotals: [],
  mutedSenders: [],
};

let state: BillingHookState = { ...EMPTY_SNAPSHOT, loading: true, busy: false };
const listeners = new Set<() => void>();
let timer: number | null = null;
let inFlight = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function applySnapshot(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const p = payload as Partial<BillingFeedSnapshot>;
  state = {
    available: Boolean(p.available),
    updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : '',
    monthLabel: typeof p.monthLabel === 'string' ? p.monthLabel : '',
    items: Array.isArray(p.items) ? p.items : [],
    upcomingRenewals: Array.isArray(p.upcomingRenewals) ? p.upcomingRenewals : [],
    monthlyTotals: Array.isArray(p.monthlyTotals) ? p.monthlyTotals : [],
    mutedSenders: Array.isArray(p.mutedSenders) ? p.mutedSenders : [],
    loading: false,
    busy: false,
  };
  emit();
}

async function refresh(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await authenticatedFetch('/api/billing-feed');
    if (!response.ok) {
      state = { ...state, loading: false };
      emit();
      return;
    }
    const json = await response.json().catch(() => ({}));
    applySnapshot(json?.data ?? json);
  } catch {
    state = { ...state, loading: false };
    emit();
  } finally {
    inFlight = false;
  }
}

async function mutate(endpoint: string, body: Record<string, string>): Promise<void> {
  state = { ...state, busy: true };
  emit();
  try {
    const response = await authenticatedFetch(`/api/billing-feed/${endpoint}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (response.ok) {
      const json = await response.json().catch(() => ({}));
      applySnapshot(json?.data ?? json);
      return;
    }
  } catch {
    // Keep existing snapshot; next poll refreshes.
  }
  state = { ...state, busy: false };
  emit();
}

export function dismissBillingItem(id: string): Promise<void> {
  return mutate('dismiss', { id });
}

export function dismissBillingRenewal(key: string): Promise<void> {
  return mutate('dismiss-renewal', { key });
}

export function muteBillingSender(senderKey: string): Promise<void> {
  return mutate('mute', { senderKey });
}

export function unmuteBillingSender(senderKey: string): Promise<void> {
  return mutate('unmute', { senderKey });
}

function start(): void {
  if (timer != null) return;
  void refresh();
  timer = window.setInterval(() => {
    void refresh();
  }, POLL_MS);
}

function stop(): void {
  if (timer == null) return;
  window.clearInterval(timer);
  timer = null;
}

const DISABLED_STATE: BillingHookState = { ...EMPTY_SNAPSHOT, loading: false, busy: false };

export function useBillingFeed(enabled = true): BillingHookState {
  const [, bump] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const onChange = () => bump((n) => n + 1);
    listeners.add(onChange);
    start();
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      if (listeners.size === 0) stop();
    };
  }, [enabled]);

  return enabled ? state : DISABLED_STATE;
}

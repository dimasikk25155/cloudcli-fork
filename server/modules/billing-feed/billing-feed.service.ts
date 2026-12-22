import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type BillingItemKind = 'charge' | 'upcoming' | 'failed' | 'refund';

export type RawBillingItem = {
  id: string;
  ts: number;
  date: string;
  kind: BillingItemKind;
  service: string;
  senderAddr: string;
  senderDomain: string;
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

export type BillingFeedItem = RawBillingItem & {
  senderKey: string;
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

type BillingState = {
  dismissedIds: string[];
  mutedSenders: string[];
  dismissedRenewals: string[];
};

type RawFeedFile = {
  version?: number;
  updatedAt?: string;
  items?: unknown[];
};

const ACTIVE_WINDOW_DAYS = 30;
const RENEWAL_HORIZON_DAYS = 14;
const MAX_STATE_IDS = 500;

export function billingFeedPath(): string {
  return (
    process.env.NEO3_BILLING_FEED_FILE?.trim()
    || path.join(os.homedir(), '.local', 'share', 'pochta-bot', 'billing-feed.json')
  );
}

export function billingStatePath(): string {
  return (
    process.env.NEO3_BILLING_STATE_FILE?.trim()
    || path.join(os.homedir(), '.cloudcli', 'billing-feed-state.json')
  );
}

function moscowDateString(nowMs: number): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date(nowMs));
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 9999;
  return Math.round((to - from) / 86_400_000);
}

export function formatCurrencyAmount(amount: number, currency: string): string {
  const cur = currency.toUpperCase();
  const rounded = Math.round(amount * 100) / 100;
  if (cur === 'USD') return `$${rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (cur === 'EUR') return `€${rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (cur === 'GBP') return `£${rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (cur === 'RUB') {
    const isWhole = Math.abs(rounded - Math.round(rounded)) < 0.005;
    const text = (isWhole ? Math.round(rounded) : rounded)
      .toLocaleString('ru-RU', isWhole ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${text} ₽`;
  }
  if (cur === 'KZT') {
    return `${Math.round(rounded).toLocaleString('ru-RU')} ₸`;
  }
  return `${rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
}

export function normalizeSenderKey(item: Pick<RawBillingItem, 'senderAddr' | 'service'>): string {
  const addr = (item.senderAddr || '').trim().toLowerCase();
  // Stripe sends per-merchant addresses like invoice+statements+acct_xxx@stripe.com —
  // key by service name for shared processors so muting one merchant never silences all Stripe receipts.
  if (addr && !addr.endsWith('@stripe.com') && !addr.endsWith('@paddle.com')) {
    return addr;
  }
  const svc = (item.service || '').trim().toLowerCase();
  return svc ? `service:${svc}` : addr || 'unknown';
}

function readState(file = billingStatePath()): BillingState {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BillingState>;
    return {
      dismissedIds: Array.isArray(raw.dismissedIds) ? raw.dismissedIds.filter((x): x is string => typeof x === 'string') : [],
      mutedSenders: Array.isArray(raw.mutedSenders) ? raw.mutedSenders.filter((x): x is string => typeof x === 'string') : [],
      dismissedRenewals: Array.isArray(raw.dismissedRenewals) ? raw.dismissedRenewals.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return { dismissedIds: [], mutedSenders: [], dismissedRenewals: [] };
  }
}

function writeState(state: BillingState, file = billingStatePath()): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const trimmed: BillingState = {
    dismissedIds: state.dismissedIds.slice(-MAX_STATE_IDS),
    mutedSenders: Array.from(new Set(state.mutedSenders.map((s) => s.trim().toLowerCase()).filter(Boolean))).slice(-200),
    dismissedRenewals: state.dismissedRenewals.slice(-MAX_STATE_IDS),
  };
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function isValidKind(value: unknown): value is BillingItemKind {
  return value === 'charge' || value === 'upcoming' || value === 'failed' || value === 'refund';
}

function parseRawItem(raw: unknown): BillingFeedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (!isValidKind(obj.kind)) return null;
  const ts = Number(obj.ts);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const item: RawBillingItem = {
    id: obj.id,
    ts,
    date: typeof obj.date === 'string' ? obj.date : '',
    kind: obj.kind,
    service: typeof obj.service === 'string' && obj.service.trim() ? obj.service.trim() : 'Сервис',
    senderAddr: typeof obj.senderAddr === 'string' ? obj.senderAddr.trim().toLowerCase() : '',
    senderDomain: typeof obj.senderDomain === 'string' ? obj.senderDomain.trim().toLowerCase() : '',
    subject: typeof obj.subject === 'string' ? obj.subject : '',
    amount: typeof obj.amount === 'number' && Number.isFinite(obj.amount) ? obj.amount : null,
    currency: typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim().toUpperCase() : null,
    amountDisplay: typeof obj.amountDisplay === 'string' ? obj.amountDisplay : '',
    invoiceNumber: typeof obj.invoiceNumber === 'string' ? obj.invoiceNumber : '',
    nextRenewalDate: typeof obj.nextRenewalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.nextRenewalDate)
      ? obj.nextRenewalDate
      : null,
    accountId: typeof obj.accountId === 'string' ? obj.accountId : '',
    accountLabel: typeof obj.accountLabel === 'string' ? obj.accountLabel : '',
    accountEmoji: typeof obj.accountEmoji === 'string' ? obj.accountEmoji : '✉️',
    accountEmail: typeof obj.accountEmail === 'string' ? obj.accountEmail : '',
    uid: typeof obj.uid === 'number' ? obj.uid : null,
    gmailUrl: typeof obj.gmailUrl === 'string' ? obj.gmailUrl : '',
    pochtaUrl: typeof obj.pochtaUrl === 'string' ? obj.pochtaUrl : '',
  };
  return {
    ...item,
    senderKey: normalizeSenderKey(item),
  };
}

export function getBillingFeedSnapshot(options: {
  feedFile?: string;
  stateFile?: string;
  nowMs?: number;
} = {}): BillingFeedSnapshot {
  const feedFile = options.feedFile ?? billingFeedPath();
  const stateFile = options.stateFile ?? billingStatePath();
  const nowMs = options.nowMs ?? Date.now();
  const todayIso = moscowDateString(nowMs);
  const currentMonth = todayIso.slice(0, 7);
  const state = readState(stateFile);
  const dismissedSet = new Set(state.dismissedIds);
  const mutedSet = new Set(state.mutedSenders.map((s) => s.toLowerCase()));
  const dismissedRenewalsSet = new Set(state.dismissedRenewals);

  let rawFeed: RawFeedFile | null = null;
  try {
    rawFeed = JSON.parse(fs.readFileSync(feedFile, 'utf8')) as RawFeedFile;
  } catch {
    return {
      available: false,
      updatedAt: '',
      monthLabel: currentMonth,
      items: [],
      upcomingRenewals: [],
      monthlyTotals: [],
      mutedSenders: state.mutedSenders,
    };
  }

  const parsed: BillingFeedItem[] = [];
  for (const entry of Array.isArray(rawFeed?.items) ? rawFeed.items : []) {
    const item = parseRawItem(entry);
    if (item) parsed.push(item);
  }
  parsed.sort((a, b) => b.ts - a.ts);

  const nonMuted = parsed.filter((item) => !mutedSet.has(item.senderKey));

  // Monthly totals include dismissed charges so acknowledging a notification keeps the month total accurate.
  // Deduplicate same-day identical (service, account, amount, currency) charges when a vendor
  // sends both "Your invoice is available" and "Purchase confirmed" for one payment.
  const totalsByCurrency = new Map<string, number>();
  const seenChargeKeys = new Set<string>();
  for (const item of nonMuted) {
    if (item.amount === null || item.amount <= 0 || !item.currency) continue;
    const itemMonth = item.date.slice(0, 7);
    if (itemMonth !== currentMonth) continue;
    if (item.kind === 'charge') {
      const dedupeKey = `${item.service.toLowerCase()}::${item.accountId}::${item.date}::${item.currency}::${item.amount.toFixed(2)}`;
      if (seenChargeKeys.has(dedupeKey)) continue;
      seenChargeKeys.add(dedupeKey);
      totalsByCurrency.set(item.currency, (totalsByCurrency.get(item.currency) ?? 0) + item.amount);
    } else if (item.kind === 'refund') {
      totalsByCurrency.set(item.currency, (totalsByCurrency.get(item.currency) ?? 0) - item.amount);
    }
  }
  const monthlyTotals: MonthlyCurrencyTotal[] = Array.from(totalsByCurrency.entries())
    .filter(([, amount]) => amount > 0.005)
    .sort(([curA, amtA], [curB, amtB]) => {
      if (curA === 'USD' && curB !== 'USD') return -1;
      if (curB === 'USD' && curA !== 'USD') return 1;
      return amtB - amtA;
    })
    .map(([currency, amount]) => ({
      currency,
      amount: Math.round(amount * 100) / 100,
      display: formatCurrencyAmount(amount, currency),
    }));

  // Active items: last 30 days, not dismissed, not muted.
  const activeCutoffSec = nowMs / 1000 - ACTIVE_WINDOW_DAYS * 86_400;
  const items = nonMuted.filter((item) => item.ts >= activeCutoffSec && !dismissedSet.has(item.id));

  // Upcoming renewals (Variant 2): latest renewal date per (service, accountId) within next 14 days.
  const latestRefundTs = new Map<string, number>();
  for (const item of nonMuted) {
    if (item.kind === 'refund') {
      const scope = `${item.service.toLowerCase()}::${item.accountId}`;
      latestRefundTs.set(scope, Math.max(latestRefundTs.get(scope) ?? 0, item.ts));
    }
  }

  const seenRenewalScope = new Set<string>();
  const upcomingRenewals: UpcomingRenewalItem[] = [];
  for (const item of nonMuted) {
    if (!item.nextRenewalDate) continue;
    if (item.kind !== 'charge' && item.kind !== 'upcoming') continue;
    const scope = `${item.service.toLowerCase()}::${item.accountId}`;
    if (seenRenewalScope.has(scope)) continue;
    seenRenewalScope.add(scope);
    if ((latestRefundTs.get(scope) ?? 0) > item.ts) continue;

    const daysLeft = daysBetweenIso(todayIso, item.nextRenewalDate);
    if (daysLeft < -1 || daysLeft > RENEWAL_HORIZON_DAYS) continue;
    const key = `${scope}::${item.nextRenewalDate}`;
    if (dismissedRenewalsSet.has(key)) continue;

    upcomingRenewals.push({
      key,
      service: item.service,
      senderKey: item.senderKey,
      amount: item.amount,
      currency: item.currency,
      amountDisplay: item.amountDisplay,
      renewalDate: item.nextRenewalDate,
      daysLeft,
      accountLabel: item.accountLabel,
      accountEmoji: item.accountEmoji,
      gmailUrl: item.gmailUrl,
      pochtaUrl: item.pochtaUrl,
    });
  }
  upcomingRenewals.sort((a, b) => a.daysLeft - b.daysLeft);

  return {
    available: true,
    updatedAt: typeof rawFeed?.updatedAt === 'string' ? rawFeed.updatedAt : '',
    monthLabel: currentMonth,
    items,
    upcomingRenewals,
    monthlyTotals,
    mutedSenders: state.mutedSenders,
  };
}

export function dismissBillingItem(id: string, stateFile = billingStatePath()): void {
  const clean = id.trim();
  if (!clean) return;
  const state = readState(stateFile);
  if (!state.dismissedIds.includes(clean)) {
    state.dismissedIds.push(clean);
    writeState(state, stateFile);
  }
}

export function dismissRenewalItem(key: string, stateFile = billingStatePath()): void {
  const clean = key.trim();
  if (!clean) return;
  const state = readState(stateFile);
  if (!state.dismissedRenewals.includes(clean)) {
    state.dismissedRenewals.push(clean);
    writeState(state, stateFile);
  }
}

export function muteBillingSender(senderKey: string, stateFile = billingStatePath()): void {
  const clean = senderKey.trim().toLowerCase();
  if (!clean) return;
  const state = readState(stateFile);
  if (!state.mutedSenders.includes(clean)) {
    state.mutedSenders.push(clean);
    writeState(state, stateFile);
  }
}

export function unmuteBillingSender(senderKey: string, stateFile = billingStatePath()): void {
  const clean = senderKey.trim().toLowerCase();
  if (!clean) return;
  const state = readState(stateFile);
  const next = state.mutedSenders.filter((entry) => entry !== clean);
  if (next.length !== state.mutedSenders.length) {
    state.mutedSenders = next;
    writeState(state, stateFile);
  }
}

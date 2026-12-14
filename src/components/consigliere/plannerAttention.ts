export const PLANNER_CHANGED_EVENT = 'neo3:planner-changed';
export const ATTENTION_WINDOW_DAYS = 3;
export const UPCOMING_WINDOW_DAYS = 30;

export type PlannerKind = 'overdue' | 'due' | 'upcoming';

export type PlannerEvent = {
  row: number;
  title: string;
  date: string;
  time: string;
  kind: PlannerKind;
  when: string;
};

export type PlannerCard = {
  row: number;
  name?: string;
  amount?: string;
  dueDate?: string;
  daysLeft?: number | null;
  nextPayDate?: string;
  nextPayAmount?: string;
  kind?: PlannerKind;
};

export type PlannerSub = {
  row: number;
  name: string;
  day: string;
  amount: string;
  daysLeft: number | null;
  kind: PlannerKind;
};

export type PlannerPayload = {
  events?: PlannerEvent[];
  cards?: PlannerCard[];
  subs?: PlannerSub[];
};

export type AttentionKind = 'event' | 'card' | 'sub';

export type AttentionItem = {
  key: string;
  kind: AttentionKind;
  row: number;
  title: string;
  detail: string;
  label: string;
  urgency: PlannerKind;
  daysLeft: number | null;
  amountValue?: number;
  whenBadge?: string;
  inWindow: boolean;
  within30Days: boolean;
};

export function moscowToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function daysFromMoscowToday(isoDate: string, today: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const start = Date.parse(`${isoDate}T00:00:00+03:00`);
  const origin = Date.parse(`${today}T00:00:00+03:00`);
  if (!Number.isFinite(start) || !Number.isFinite(origin)) return null;
  return Math.round((start - origin) / 86_400_000);
}

export function inAttentionWindow(kind: PlannerKind | undefined, daysLeft: number | null): boolean {
  if (kind === 'overdue' || kind === 'due') return true;
  return daysLeft != null && daysLeft >= 0 && daysLeft <= ATTENTION_WINDOW_DAYS;
}

export function inUpcoming30Days(kind: PlannerKind | undefined, daysLeft: number | null): boolean {
  if (kind === 'overdue' || kind === 'due') return true;
  return daysLeft != null && daysLeft >= 0 && daysLeft <= UPCOMING_WINDOW_DAYS;
}

function kindWord(kind: PlannerKind, daysLeft: number | null): string {
  if (kind === 'overdue') return 'просрочено';
  if (kind === 'due' || daysLeft === 0) return 'сегодня';
  if (daysLeft === 1) return 'завтра';
  if (daysLeft != null && daysLeft > 1) return `через ${daysLeft} дн`;
  return 'скоро';
}

function formatShortDate(isoDate: string | undefined): string {
  if (!isoDate) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate.trim();
  return `${match[3]}.${match[2]}`;
}

function parseRubAmount(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = String(raw).replace(/[\s\u00a0₽]/g, '').replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function formatRub(amount: number): string {
  return `${amount.toLocaleString('ru-RU')} ₽`;
}

function urgencyRank(kind: PlannerKind): number {
  if (kind === 'overdue') return 0;
  if (kind === 'due') return 1;
  return 2;
}

function sortDeadlines(items: AttentionItem[]): AttentionItem[] {
  return [...items].sort((a, b) => {
    const rankDiff = urgencyRank(a.urgency) - urgencyRank(b.urgency);
    if (rankDiff !== 0) return rankDiff;
    const da = a.daysLeft ?? 9999;
    const db = b.daysLeft ?? 9999;
    if (da !== db) return da - db;
    return a.title.localeCompare(b.title, 'ru');
  });
}

export function pickAllDeadlineItems(
  planner: PlannerPayload | null | undefined,
  today: string = moscowToday(),
): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (!planner) return items;

  for (const event of planner.events ?? []) {
    const daysLeft = daysFromMoscowToday(event.date, today);
    const title = String(event.title || 'Событие');
    const urgency: PlannerKind = event.kind === 'overdue' || event.kind === 'due' ? event.kind : 'upcoming';
    const word = kindWord(urgency, daysLeft);
    const detail = event.when || formatShortDate(event.date) || word;
    items.push({
      key: `event:${event.row}`,
      kind: 'event',
      row: event.row,
      title,
      detail,
      label: `Событие «${title}» · ${word}`,
      urgency,
      daysLeft,
      whenBadge: word,
      inWindow: inAttentionWindow(event.kind, daysLeft),
      within30Days: inUpcoming30Days(event.kind, daysLeft),
    });
  }

  for (const card of planner.cards ?? []) {
    const amountValue = parseRubAmount(card.amount);
    if (amountValue <= 0 && !card.dueDate) continue;
    const daysLeft = typeof card.daysLeft === 'number'
      ? card.daysLeft
      : daysFromMoscowToday(String(card.dueDate || ''), today);
    const urgency: PlannerKind = card.kind === 'overdue' || card.kind === 'due'
      ? card.kind
      : daysLeft != null && daysLeft < 0
        ? 'overdue'
        : daysLeft === 0
          ? 'due'
          : 'upcoming';
    const word = kindWord(urgency, daysLeft);
    const title = String(card.name || 'Карта');
    const parts: string[] = [];
    if (amountValue > 0) parts.push(formatRub(amountValue));
    const shortDue = formatShortDate(card.dueDate);
    if (shortDue) parts.push(`до ${shortDue}`);
    const shortNext = formatShortDate(card.nextPayDate);
    if (shortNext && shortNext !== shortDue) {
      const nextAmt = parseRubAmount(card.nextPayAmount);
      parts.push(nextAmt > 0 ? `мин. ${formatRub(nextAmt)} к ${shortNext}` : `мин. платёж ${shortNext}`);
    }
    const detail = parts.join(' · ') || word;
    items.push({
      key: `card:${card.row}`,
      kind: 'card',
      row: card.row,
      title,
      detail,
      label: `Платёж «${title}» (${amountValue > 0 ? formatRub(amountValue) : shortDue}) · ${word}`,
      urgency,
      daysLeft,
      amountValue,
      whenBadge: word,
      inWindow: inAttentionWindow(urgency, daysLeft),
      within30Days: inUpcoming30Days(urgency, daysLeft),
    });
  }

  for (const sub of planner.subs ?? []) {
    const title = String(sub.name || 'Подписка');
    const urgency: PlannerKind = sub.kind === 'overdue' || sub.kind === 'due' ? sub.kind : 'upcoming';
    const word = kindWord(urgency, sub.daysLeft);
    const amountValue = parseRubAmount(sub.amount);
    const detailParts: string[] = [];
    if (amountValue > 0) detailParts.push(formatRub(amountValue));
    if (sub.day) detailParts.push(`${sub.day}-го числа`);
    items.push({
      key: `sub:${sub.row}`,
      kind: 'sub',
      row: sub.row,
      title,
      detail: detailParts.length ? detailParts.join(' · ') : word,
      label: `Подписка «${title}» · ${word}`,
      urgency,
      daysLeft: sub.daysLeft,
      amountValue,
      whenBadge: word,
      inWindow: inAttentionWindow(sub.kind, sub.daysLeft),
      within30Days: inUpcoming30Days(sub.kind, sub.daysLeft),
    });
  }

  return sortDeadlines(items);
}

export function pickAttentionItems(
  planner: PlannerPayload | null | undefined,
  today: string = moscowToday(),
): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (!planner) return items;

  for (const event of planner.events ?? []) {
    const daysLeft = daysFromMoscowToday(event.date, today);
    if (!inAttentionWindow(event.kind, daysLeft)) continue;
    const title = String(event.title || 'Событие');
    const urgency: PlannerKind = event.kind === 'overdue' || event.kind === 'due' ? event.kind : 'upcoming';
    const word = kindWord(urgency, daysLeft);
    const detail = event.when || event.date || word;
    items.push({
      key: `event:${event.row}`,
      kind: 'event',
      row: event.row,
      title,
      detail,
      label: `Событие «${title}» · ${word}`,
      urgency,
      daysLeft,
      whenBadge: word,
      inWindow: true,
      within30Days: true,
    });
  }

  for (const card of planner.cards ?? []) {
    if (!card.dueDate && card.daysLeft == null) continue;
    const daysLeft = typeof card.daysLeft === 'number'
      ? card.daysLeft
      : daysFromMoscowToday(String(card.dueDate || ''), today);
    const urgency: PlannerKind = card.kind === 'overdue' || card.kind === 'due'
      ? card.kind
      : daysLeft != null && daysLeft < 0
        ? 'overdue'
        : daysLeft === 0
          ? 'due'
          : 'upcoming';
    if (!inAttentionWindow(urgency, daysLeft)) continue;
    const title = String(card.name || 'Карта');
    const amountValue = parseRubAmount(card.amount);
    const word = kindWord(urgency, daysLeft);
    const shortDue = formatShortDate(card.dueDate);
    const detail = [amountValue > 0 ? formatRub(amountValue) : '', shortDue ? `до ${shortDue}` : '']
      .filter(Boolean)
      .join(' · ') || word;
    items.push({
      key: `card:${card.row}`,
      kind: 'card',
      row: card.row,
      title,
      detail,
      label: `Платёж «${title}» · ${word}`,
      urgency,
      daysLeft,
      amountValue,
      whenBadge: word,
      inWindow: true,
      within30Days: true,
    });
  }

  for (const sub of planner.subs ?? []) {
    if (!inAttentionWindow(sub.kind, sub.daysLeft)) continue;
    const title = String(sub.name || 'Подписка');
    const urgency: PlannerKind = sub.kind === 'overdue' || sub.kind === 'due' ? sub.kind : 'upcoming';
    const word = kindWord(urgency, sub.daysLeft);
    items.push({
      key: `sub:${sub.row}`,
      kind: 'sub',
      row: sub.row,
      title,
      detail: word,
      label: `Подписка «${title}» · ${word}`,
      urgency,
      daysLeft: sub.daysLeft,
      whenBadge: word,
      inWindow: true,
      within30Days: true,
    });
  }

  return items;
}

export function notifyPlannerChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(PLANNER_CHANGED_EVENT));
}

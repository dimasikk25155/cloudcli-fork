/**
 * Relay ("перенести в новый чат") — the pure rules: when the band shows,
 * how "not now" postpones it, and how the handoff path is read from the
 * agent's last reply. No React, no network. One module for both sides: the
 * relay band (client) and the auto-relay (server) decide by the same rule.
 */

/** Context is "full enough" at this share of the selected model's window… */
export const RELAY_CONTEXT_PERCENT = 50;
/** …or at this many occupied tokens, whatever the window. */
export const RELAY_CONTEXT_TOKENS = 400_000;
/** "Not now" hides the band until the context grows by this many points… */
export const RELAY_SNOOZE_PERCENT = 10;
/** …(or this many tokens when the window is unknown). */
export const RELAY_SNOOZE_TOKENS = 100_000;

/** What the chat looked like when the user pressed "Не сейчас". */
export type RelayDismissal = {
  contextPercent: number | null;
  usedTokens: number | null;
};

export type RelaySuggestionInput = {
  /** Latest occupied context (TokenUsageSummary's numerator); null = unknown. */
  usedTokens: number | null | undefined;
  /** Selected model's window (TokenUsageSummary's denominator); null = unknown. */
  contextWindow: number | null | undefined;
  dismissed?: RelayDismissal | null;
};

/**
 * Only a full context moves a chat. The chat's age is not a reason (30.11,
 * Dima): a small chat a day old is cheap to continue, and a move costs a turn.
 */
export type RelayReason = 'context';

/** The thresholds; the defaults are the constants above. */
export type RelayThresholds = {
  contextPercent: number;
  contextTokens: number;
};

export const DEFAULT_RELAY_THRESHOLDS: Readonly<RelayThresholds> = Object.freeze({
  contextPercent: RELAY_CONTEXT_PERCENT,
  contextTokens: RELAY_CONTEXT_TOKENS,
});
export type RelaySuggestionVerdict = { show: boolean; reason: RelayReason | null };

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Latest occupied context from a token-usage payload — the same `used` that
 * TokenUsageSummary divides by the model window. Cumulative billing counters
 * (inputTokens / outputTokens) and the runtime `total` are never used here.
 */
export function contextOccupancy(usage: Record<string, unknown> | null | undefined): number | null {
  return finite(usage?.used);
}

/** The numbers the rule compares; also what "Не сейчас" stores. */
export function relayMeasures(input: Omit<RelaySuggestionInput, 'dismissed'>): RelayDismissal {
  const used = finite(input.usedTokens);
  const window = finite(input.contextWindow);
  return {
    usedTokens: used,
    contextPercent: used !== null && window !== null && window > 0 ? (used / window) * 100 : null,
  };
}

function contextDue(
  measures: RelayDismissal,
  dismissed: RelayDismissal | null | undefined,
  thresholds: RelayThresholds,
): boolean {
  const { usedTokens, contextPercent } = measures;
  const reached = (contextPercent !== null && contextPercent >= thresholds.contextPercent)
    || (usedTokens !== null && usedTokens >= thresholds.contextTokens);
  if (!reached || !dismissed) {
    return reached;
  }
  if (contextPercent !== null && dismissed.contextPercent !== null) {
    return contextPercent >= dismissed.contextPercent + RELAY_SNOOZE_PERCENT;
  }
  if (usedTokens !== null && dismissed.usedTokens !== null) {
    return usedTokens >= dismissed.usedTokens + RELAY_SNOOZE_TOKENS;
  }
  return true;
}

/**
 * Shows the band (and moves an auto-relay chat) when the context is ≥50% of
 * the model window or ≥400K tokens. After "Не сейчас" it comes back only
 * past the next step (+10 points / +100K tokens from the dismissal).
 * `thresholds` replaces the defaults (the server's live-check hook only).
 */
export function relaySuggestion(
  input: RelaySuggestionInput,
  thresholds: RelayThresholds = DEFAULT_RELAY_THRESHOLDS,
): RelaySuggestionVerdict {
  const measures = relayMeasures(input);
  if (contextDue(measures, input.dismissed, thresholds)) {
    return { show: true, reason: 'context' };
  }
  return { show: false, reason: null };
}

const HANDOFF_LINE = /^[\s>*_`"']*HANDOFF_FILE[*_`]*\s*:[*_`]*\s*(.*)$/;
const DRESSING = /^[\s`"'*]+|[\s`"'*]+$/g;

/**
 * The path the agent printed as `HANDOFF_FILE: <path>` — the LAST such line
 * of the reply (a line, not a mention mid-sentence). Markdown dressing
 * (backticks, bold, quotes) around the line or the path is dropped; spaces
 * inside the path are kept. Null when there is no usable line.
 */
export function parseHandoffFile(reply: string | null | undefined): string | null {
  if (typeof reply !== 'string' || !reply) {
    return null;
  }
  const lines = reply.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = HANDOFF_LINE.exec(lines[index]);
    if (!match) {
      continue;
    }
    const value = match[1].replace(DRESSING, '');
    if (value) {
      return value;
    }
  }
  return null;
}

/** Tag that marks one relay request; the reply to it is recognised by it. */
export function relayRequestTag(nonce: string): string {
  return `эстафета ${nonce}`;
}

const RELAY_REQUEST_MARK = /Переносим работу в новый чат \(эстафета [^)\s]+\)/;

/** True when a user message is a relay request (manual or automatic). */
export function isRelayRequestText(text: unknown): boolean {
  return typeof text === 'string' && RELAY_REQUEST_MARK.test(text);
}

type HandoffMessage = { kind?: string; role?: string; content?: unknown };

const messageText = (message: HandoffMessage): string => (typeof message.content === 'string' ? message.content : '');

/**
 * User-role text nobody typed: hook follow-ups, background-task notices and
 * the CLI's own «continue» nudge. It is not a person's message.
 */
const INJECTED_USER_TEXT = [
  /^Stop hook feedback:/i,
  /^This is an automatic follow-up from a session Stop hook/i,
  /^<task-notification>/,
  /^\[Your previous response had no visible output/i,
];

/** A message a person (not a hook or the CLI) wrote into the chat. */
export function isHumanUserMessage(message: HandoffMessage): boolean {
  if (message.role !== 'user' || (message.kind && message.kind !== 'text')) {
    return false;
  }
  const text = messageText(message).trim();
  return Boolean(text) && !INJECTED_USER_TEXT.some((pattern) => pattern.test(text));
}

function requestIndexOf(messages: readonly HandoffMessage[], tag: string): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && messageText(message).includes(tag)) {
      return index;
    }
  }
  return -1;
}

/** True when a person wrote into the chat after the relay request with `tag`. */
export function hasHumanMessageAfterRequest(messages: readonly HandoffMessage[], tag: string): boolean {
  const requestIndex = requestIndexOf(messages, tag);
  return requestIndex >= 0 && messages.slice(requestIndex + 1).some(isHumanUserMessage);
}

/**
 * The note path from the answer to one relay request: the last
 * `HANDOFF_FILE:` line among the assistant texts after the user message that
 * carries `tag`. It counts only when no other person's message stands between
 * the request and that answer — otherwise the line answers something else.
 * Null when the request is not in the transcript or no answer names a note.
 */
export function findHandoffAfterRequest(messages: readonly HandoffMessage[], tag: string): string | null {
  const requestIndex = requestIndexOf(messages, tag);
  if (requestIndex < 0) {
    return null;
  }
  for (let index = messages.length - 1; index > requestIndex; index -= 1) {
    const message = messages[index];
    if (message.role !== 'assistant' || (message.kind && message.kind !== 'text')) {
      continue;
    }
    const found = parseHandoffFile(messageText(message));
    if (found) {
      return messages.slice(requestIndex + 1, index).some(isHumanUserMessage) ? null : found;
    }
  }
  return null;
}

/**
 * The plain-text request (no slash command — Claude, Codex and Grok all take
 * it the same way) sent to the current chat by «Перенести».
 */
export function buildRelayRequest(nonce: string, projectRoot?: string | null): string {
  const root = typeof projectRoot === 'string' && projectRoot.trim() ? projectRoot.trim().replace(/[\\/]+$/, '') : null;
  return [
    `Переносим работу в новый чат (${relayRequestTag(nonce)}).`,
    'Собери эстафету навыком handoff и запиши записку в файл docs/handoff/<дата>-<коротко-о-задаче>.md в корне этого проекта. Папку docs/handoff/ создай, если её нет, даже когда в проекте нет docs/ (запасной .handoff/ здесь не нужен). Не коммить и ни о чём не спрашивай.',
    ...(root ? [
      `Корень проекта: ${root}. Полный путь папки для записки: ${root}/docs/handoff/ — клади записку именно туда.`,
      'Папка уже создана: запиши записку инструментом Write, без команд терминала.',
    ] : []),
    'Последней строкой ответа выведи путь к записке в формате «HANDOFF_FILE: <путь>» — без кавычек и другого текста в этой строке.',
  ].join('\n');
}

/** First message of the continuation chat. */
export function buildRelayFirstMessage(handoffPath: string): string {
  return `Прочитай ${handoffPath} и продолжай работу с того места`;
}

/**
 * Relay continuation titles: short «Upd: <тема>», the n-th step «Upd n: <тема>».
 * The old long prefix «Продолжение: » counts as step 1, so chats named before
 * the change display and continue the same way.
 */
const RELAY_TITLE_RE = /^(?:Upd(?:\s+(\d+))?|Продолжение)\s*:\s*/i;

/** Topic and step of a chat title: «Upd 2: Сайт» → {topic:'Сайт', step:2}; plain title → step 0. */
export function parseRelayTitle(title: string): { topic: string; step: number } {
  let topic = title.trim();
  let step = 0;
  // Stacked prefixes («Продолжение: Продолжение: X» from before) add up.
  for (let match = RELAY_TITLE_RE.exec(topic); match; match = RELAY_TITLE_RE.exec(topic)) {
    step += match[1] ? Math.max(1, Number(match[1])) : 1;
    topic = topic.slice(match[0].length).trim();
  }
  return { topic, step };
}

function formatRelayTitle(topic: string, step: number): string {
  if (!topic) return step > 1 ? `Upd ${step}` : 'Upd';
  return step > 1 ? `Upd ${step}: ${topic}` : `Upd: ${topic}`;
}

/** Title of the continuation of a chat titled `parentTitle` (empty → «Upd»). */
export function relayChildTitle(parentTitle: string | null | undefined): string {
  const { topic, step } = parseRelayTitle(parentTitle ?? '');
  return formatRelayTitle(topic, step + 1);
}

/** How a stored title is shown: the old «Продолжение: X» reads as «Upd: X», others as is. */
export function displayChatTitle(title: string): string {
  if (!/Продолжение\s*:/i.test(title) || parseRelayTitle(title).step === 0) return title;
  const { topic, step } = parseRelayTitle(title);
  return formatRelayTitle(topic, step);
}

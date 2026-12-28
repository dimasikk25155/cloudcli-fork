/**
 * Merge server transcript + live websocket rows into the chat list.
 *
 * Grok's chat_history.jsonl has no per-event clocks, so the history reader
 * stamps every row with parse time (`now()`). Sorting that against the live
 * stream (which started earlier) put the answer above the user bubble.
 */

import { isStopHookFeedbackText, stripAttachmentDisplayTags } from '../components/chat/utils/chatFormatting';
import { visibleUserText } from '../components/chat/utils/catalogBrief';

import type { NormalizedMessage } from './useSessionStore';

const LOCAL_USER_DEDUPE_CLOCK_SKEW_MS = 10_000;

function userTextFingerprint(m: NormalizedMessage): string | null {
  if (m.kind !== 'text' || m.role !== 'user') return null;
  // Скрытая справка каталога уходит агенту, но в пузыре её нет: без этой
  // зачистки копия с диска («справка + текст») не узнавала свой же пузырь.
  const t = visibleUserText(stripAttachmentDisplayTags(m.content || ''));
  return t.length > 0 ? t : null;
}

export function isStopHookUserMessage(message: NormalizedMessage): boolean {
  return message.kind === 'text'
    && message.role === 'user'
    && isStopHookFeedbackText(message.content || '');
}

export function dropStopHookUserMessages(messages: NormalizedMessage[]): NormalizedMessage[] {
  return messages.filter((message) => !isStopHookUserMessage(message));
}

function readMessageTime(m: NormalizedMessage): number | null {
  const time = Date.parse(m.timestamp);
  return Number.isFinite(time) ? time : null;
}

function lastUserIndex(serverMessages: NormalizedMessage[]): number {
  for (let index = serverMessages.length - 1; index >= 0; index -= 1) {
    if (userTextFingerprint(serverMessages[index])) {
      return index;
    }
  }
  return -1;
}

/**
 * Same last-user text is an echo when the disk stamp is this send (or a
 * later Grok interpolation toward file mtime). A 5-minute cap treated a
 * long turn as a *new* prompt and appended the bubble under the answer.
 * A new send of the same text is later than the previous turn's stamp.
 */
function isLocalEchoOfServerUser(localTime: number, serverTime: number, provider: string): boolean {
  // Codex records acceptance after the browser sends the prompt. Applying
  // Grok's synthetic-clock tolerance here swallowed a second identical prompt
  // sent within ten seconds of the previous persisted user row.
  const skew = provider === 'codex' ? 0 : LOCAL_USER_DEDUPE_CLOCK_SKEW_MS;
  return serverTime >= localTime - skew;
}

function hasServerEchoForLocalUser(
  localMessage: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  const localText = userTextFingerprint(localMessage);
  const localTime = readMessageTime(localMessage);
  if (!localText || localTime === null) {
    return false;
  }

  // Only the last user turn can be an echo of the bubble we just sent.
  // Matching *any* same-text row ate a new "привет" when Grok restamped the
  // whole history with `now()` — the old greeting looked fresh, the local
  // copy vanished, and the leftover bubble sat at the top of the thread.
  const index = lastUserIndex(serverMessages);
  if (index < 0) {
    return false;
  }
  if (userTextFingerprint(serverMessages[index]) !== localText) {
    return false;
  }

  const after = serverMessages.slice(index + 1);
  const hasAnswerAfter = after.some((message) => (
    message.kind === 'text'
    && message.role === 'assistant'
    && Boolean((message.content || '').trim())
  ));
  if (!hasAnswerAfter && localMessage.provider !== 'codex') {
    return true;
  }

  // У Grok в истории нет своих часов: сервер растягивает метки равномерно по
  // всей сессии, и последний вопрос получает время на минуты раньше реальной
  // отправки. Сверка его не узнавала и дописывала копию под ответ
  // («вопрос, ответ, снова вопрос» до перезагрузки). Настоящее время у Grok
  // одно — момент последней записи файла, это метка последней строки. Если
  // файл менялся после отправки, ход на диске уже наш. Новый такой же «привет»,
  // до которого Grok ещё не дошёл, по-прежнему остаётся: файл старше отправки.
  const echoRow = localMessage.provider === 'grok'
    ? serverMessages[serverMessages.length - 1]
    : serverMessages[index];
  const serverTime = readMessageTime(echoRow);
  return serverTime !== null && isLocalEchoOfServerUser(localTime, serverTime, localMessage.provider);
}

/**
 * Providers whose persisted transcript rows carry real per-turn timestamps
 * (as opposed to Grok, whose history reader stamps parse time onto every row).
 */
const REAL_CLOCK_PROVIDERS = new Set(['claude', 'gemini', 'codex', 'opencode']);

function hasNewerRealClockServerUser(
  candidate: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  const candidateTime = readMessageTime(candidate);
  if (candidateTime === null) {
    return false;
  }
  return serverMessages.some((message) => {
    if (!REAL_CLOCK_PROVIDERS.has(message.provider) || !userTextFingerprint(message)) {
      return false;
    }
    const serverTime = readMessageTime(message);
    return serverTime !== null && serverTime > candidateTime + LOCAL_USER_DEDUPE_CLOCK_SKEW_MS;
  });
}

/**
 * Providers with real disk timestamps (Claude, Gemini/Antigravity, Codex, OpenCode):
 * if a local user bubble never reached the transcript and a newer user turn is
 * already on disk, the earlier attempt was aborted/dropped before persistence.
 * Leaving it in realtimeMessages appended old prompts (and old connection-lost
 * errors) *below* the newer server turn until a full page reload.
 */
function isAbandonedLocalUser(
  localMessage: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  if (!userTextFingerprint(localMessage)) {
    return false;
  }
  return hasNewerRealClockServerUser(localMessage, serverMessages);
}

const CLIENT_SYNTHETIC_ERROR_PREFIXES = ['run_orphaned_', 'protocol_error_', 'run_killed_background_'];

function hasNewerRealClockServerRow(
  candidate: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  const candidateTime = readMessageTime(candidate);
  if (candidateTime === null) {
    return false;
  }
  return serverMessages.some((message) => {
    if (!REAL_CLOCK_PROVIDERS.has(message.provider)) {
      return false;
    }
    const serverTime = readMessageTime(message);
    return serverTime !== null && serverTime > candidateTime + LOCAL_USER_DEDUPE_CLOCK_SKEW_MS;
  });
}

function isSupersededClientError(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  if (message.kind !== 'error') {
    return false;
  }
  if (hasNewerRealClockServerUser(message, serverMessages)) {
    return true;
  }
  return typeof message.id === 'string'
    && CLIENT_SYNTHETIC_ERROR_PREFIXES.some((prefix) => message.id.startsWith(prefix))
    && hasNewerRealClockServerRow(message, serverMessages);
}

function isSupersededLocalUser(
  localMessage: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  return typeof localMessage.id === 'string'
    && localMessage.id.startsWith('local_')
    && (hasServerEchoForLocalUser(localMessage, serverMessages)
      || isAbandonedLocalUser(localMessage, serverMessages));
}

const MIN_PREFIX_MATCH_CHARS = 20;
const MIN_SUFFIX_MATCH_CHARS = 30;
const MIN_CROSS_TURN_ECHO_CHARS = 80;

/**
 * Growing stream vs disk snapshot often differs only by a missing newline
 * (`Music.Жми` vs `Music.\nЖми`). Collapse those to one fingerprint.
 */
function assistantFingerprint(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*([.,:;!?—–-])\s*/g, '$1')
    .toLowerCase();
}

/**
 * Same chat bubble, including a growing stream vs the snapshot already on disk.
 * Short strings stay exact-match only so "Да" does not swallow the next sentence.
 * Inside the same turn (`allowSuffix`), also recognizes a truncated trailing
 * fragment (e.g. a stream cut mid-sentence) against the full persisted bubble.
 */
function isSameAssistantBubble(a: string, b: string, options: { allowSuffix?: boolean } = {}): boolean {
  const left = assistantFingerprint(a);
  const right = assistantFingerprint(b);
  if (!left || !right) {
    return false;
  }
  if (left === right) {
    return true;
  }
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length >= MIN_PREFIX_MATCH_CHARS && longer.startsWith(shorter)) {
    return true;
  }
  if (options.allowSuffix && shorter.length >= MIN_SUFFIX_MATCH_CHARS && longer.endsWith(shorter)) {
    return true;
  }
  return false;
}

/**
 * True when `corrupted` is a duplicated-prefix live stream bubble whose tail
 * is the exact persisted `clean` bubble and whose prepended prefix repeats
 * the start of `clean` (e.g. `A + A + B` vs disk `A + B`). Checking
 * `right.startsWith(extraPrefix)` avoids confusing a genuine full text with
 * a truncated suffix fragment (`full = prefix + suffix`).
 */
function isPrefixedCorruptionOf(corrupted: string, clean: string): boolean {
  const left = assistantFingerprint(corrupted);
  const right = assistantFingerprint(clean);
  if (right.length < MIN_SUFFIX_MATCH_CHARS || left.length <= right.length || !left.endsWith(right)) {
    return false;
  }
  const extraPrefix = left.slice(0, left.length - right.length).trim();
  return extraPrefix.length >= 10 && right.startsWith(extraPrefix);
}

function isLongAssistantEcho(text: string): boolean {
  return assistantFingerprint(text).length >= MIN_CROSS_TURN_ECHO_CHARS;
}

/**
 * Count how many user turns precede `message` in server-then-realtime order.
 * Used to match a realtime row to the correct turn on disk when several turns
 * share identical assistant text. Do not sort by wall clock: Grok history
 * stamps every row with parse time, which is later than the live stream.
 */
function getUserTurnOrdinalBefore(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): number {
  let userCount = 0;

  for (const candidate of [...serverMessages, ...realtimeMessages]) {
    if (candidate.id === message.id) {
      break;
    }

    if (candidate.kind === 'text' && candidate.role === 'user') {
      // Optimistic local echo or abandoned earlier prompt is not a separate
      // active turn. Counting it as one shifted later realtime rows into the
      // *next* turn so prune missed their disk matches.
      if (isSupersededLocalUser(candidate, serverMessages)) {
        continue;
      }
      userCount++;
    }
  }

  return Math.max(0, userCount - 1);
}

function findServerTurnRangeByOrdinal(
  serverMessages: NormalizedMessage[],
  turnOrdinal: number,
): { start: number; end: number } | null {
  let userCount = -1;
  let start = -1;

  for (let index = 0; index < serverMessages.length; index++) {
    const message = serverMessages[index];
    if (message.kind === 'text' && message.role === 'user') {
      userCount++;
      if (userCount === turnOrdinal) {
        start = index;
        break;
      }
    }
  }

  if (start < 0) {
    return null;
  }

  let end = serverMessages.length;
  for (let index = start + 1; index < serverMessages.length; index++) {
    if (serverMessages[index].kind === 'text' && serverMessages[index].role === 'user') {
      end = index;
      break;
    }
  }

  return { start, end };
}

function isAssistantTextEchoedInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): boolean {
  const assistantText = (message.content || '').trim();
  if (!assistantText) {
    return false;
  }

  const turnOrdinal = getUserTurnOrdinalBefore(message, serverMessages, realtimeMessages);
  const turnRange = findServerTurnRangeByOrdinal(serverMessages, turnOrdinal);
  if (!turnRange) {
    return false;
  }

  return serverMessages
    .slice(turnRange.start + 1, turnRange.end)
    .some((serverMessage) => isEqualOrShorterAssistantEcho(serverMessage, assistantText, { allowSuffix: true }));
}

/**
 * Leftover live / replayed rows of the *previous* answer often land *after*
 * the next prompt (queued send, lastSeq replay, history reread). Same-turn
 * matching misses them, so the user sees: full answer, new bubble, truncated copy.
 */
function isAssistantTextAlreadyOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  const assistantText = (message.content || '').trim();
  if (!isLongAssistantEcho(assistantText)) {
    return false;
  }

  return serverMessages.some((serverMessage) => isEqualOrShorterAssistantEcho(serverMessage, assistantText));
}

function isEqualOrShorterAssistantEcho(
  serverMessage: NormalizedMessage,
  assistantText: string,
  options: { allowSuffix?: boolean } = {},
): boolean {
  if (serverMessage.kind !== 'text' || serverMessage.role !== 'assistant') {
    return false;
  }
  const serverContent = serverMessage.content || '';
  if (isPrefixedCorruptionOf(assistantText, serverContent)) {
    return true;
  }
  if (!isSameAssistantBubble(serverContent, assistantText, options)) {
    return false;
  }
  // Disk often has a prefix while the live bubble is still growing.
  // Dropping the longer live row would freeze the answer on the snapshot.
  return assistantFingerprint(assistantText).length
    <= assistantFingerprint(serverContent).length;
}

function isAssistantLike(message: NormalizedMessage): boolean {
  return message.kind === 'stream_delta'
    || (message.kind === 'text' && message.role === 'assistant');
}

/**
 * Collapse the same assistant bubble / tool card inside one user turn.
 *
 * Adjacent-only collapse was not enough: Grok history ids never match live
 * ids (`grok_hist_*` vs stream uuids), so a mid-turn REST fetch or a
 * `chat.subscribe` replay with lastSeq=0 concatenates the whole pack again
 * *after* the disk copy. The user sees A,B,C,D then A,B,C,D then E.
 */
function isMatchingErrorText(first: string, second: string): boolean {
  const a = first.trim();
  const b = second.trim();
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 16 && b.length >= 16) {
    return a.includes(b) || b.includes(a);
  }
  return false;
}

function dedupeEchoesInTurn(merged: NormalizedMessage[]): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  let seenAssistant: Array<{ index: number; content: string }> = [];
  let seenErrors: Array<{ index: number; content: string }> = [];
  let previousTurnAssistant: string[] = [];
  const seenTools = new Set<string>();

  for (const message of merged) {
    if (message.kind === 'text' && message.role === 'user') {
      previousTurnAssistant = seenAssistant.map((seen) => seen.content);
      seenAssistant = [];
      seenErrors = [];
      out.push(message);
      continue;
    }

    if (message.kind === 'error') {
      const content = (message.content || '').trim();
      if (content) {
        const matchIndex = seenErrors.findIndex((seen) => isMatchingErrorText(seen.content, content));
        if (matchIndex >= 0) {
          const previous = seenErrors[matchIndex];
          if (content.length > previous.content.length) {
            out[previous.index] = message;
            seenErrors[matchIndex] = { index: previous.index, content };
          }
          continue;
        }
        seenErrors.push({ index: out.length, content });
      }
      out.push(message);
      continue;
    }

    if ((message.kind === 'tool_use' || message.kind === 'tool_result') && message.toolId) {
      const key = `${message.kind}:${message.toolId}`;
      if (seenTools.has(key)) {
        continue;
      }
      seenTools.add(key);
      out.push(message);
      continue;
    }

    if (isAssistantLike(message)) {
      const content = (message.content || '').trim();
      if (content) {
        const matchIndex = seenAssistant.findIndex((seen) => (
          isSameAssistantBubble(seen.content, content, { allowSuffix: true })
          || isPrefixedCorruptionOf(content, seen.content)
          || isPrefixedCorruptionOf(seen.content, content)
        ));
        if (matchIndex >= 0) {
          const previous = seenAssistant[matchIndex];
          // Never let a duplicated-prefix stream bubble (`A + A + B`) replace
          // the clean persisted copy (`A + B`), and prefer the clean copy if
          // it arrives second.
          if (isPrefixedCorruptionOf(content, previous.content)) {
            continue;
          }
          if (isPrefixedCorruptionOf(previous.content, content) || content.length > previous.content.length) {
            out[previous.index] = message;
            seenAssistant[matchIndex] = { index: previous.index, content };
          }
          continue;
        }
        // Previous turn's answer replayed after the next prompt.
        const leftover = previousTurnAssistant.find((previous) => (
          isSameAssistantBubble(previous, content) || isPrefixedCorruptionOf(content, previous)
        ));
        if (
          leftover
          && (
            isPrefixedCorruptionOf(content, leftover)
            || (isLongAssistantEcho(content) && assistantFingerprint(content).length <= assistantFingerprint(leftover).length)
          )
        ) {
          continue;
        }
        seenAssistant.push({ index: out.length, content });
      }
      out.push(message);
      continue;
    }

    out.push(message);
  }

  return out;
}

/**
 * After a server refresh, drop only the realtime rows the persisted transcript
 * already owns. Anything not yet on disk (common right after `complete`, while
 * JSONL indexing lags) stays in `realtimeMessages` so the chat pane never
 * flashes the empty "Continue your conversation" state.
 */
export function pruneRealtimeSupersededByServer(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  if (realtimeMessages.length === 0) {
    return realtimeMessages;
  }

  const serverIds = new Set(serverMessages.map((message) => message.id));
  const serverToolIds = new Set<string>();
  let serverUserCount = 0;
  for (const serverMessage of serverMessages) {
    if ((serverMessage.kind === 'tool_use' || serverMessage.kind === 'tool_result') && serverMessage.toolId) {
      serverToolIds.add(serverMessage.toolId);
    }
    if (serverMessage.kind === 'text' && serverMessage.role === 'user') {
      serverUserCount += 1;
    }
  }
  const lastServerTurnOrdinal = serverUserCount - 1;

  const turnOrdinals = realtimeMessages.map((message) => (
    getUserTurnOrdinalBefore(message, serverMessages, realtimeMessages)
  ));

  const directlySuperseded = realtimeMessages.map((message) => {
    if (serverIds.has(message.id)) {
      return true;
    }
    if (isSupersededLocalUser(message, serverMessages)) {
      return true;
    }
    if (isSupersededClientError(message, serverMessages)) {
      return true;
    }
    if (message.kind === 'text' && message.role === 'user') {
      return hasServerEchoForLocalUser(message, serverMessages);
    }
    if (message.kind === 'stream_delta' || message.id === `__streaming_${message.sessionId}`) {
      return isAssistantTextEchoedInSameTurnOnServer(message, serverMessages, realtimeMessages)
        || isAssistantTextAlreadyOnServer(message, serverMessages);
    }
    if (message.kind === 'text' && message.role === 'assistant') {
      return isAssistantTextEchoedInSameTurnOnServer(message, serverMessages, realtimeMessages)
        || isAssistantTextAlreadyOnServer(message, serverMessages);
    }
    if ((message.kind === 'tool_use' || message.kind === 'tool_result') && message.toolId) {
      return serverToolIds.has(message.toolId);
    }
    return false;
  });

  // Match live tool_use rows to server tool_use rows within the same turn by
  // toolName budget so providers whose live toolIds differ from disk history
  // (e.g. Gemini agy_tool_<conv>_<step> vs agy_tool_<conv>_<planner>_<idx>)
  // do not leave duplicate tool cards / plans below the final answer.
  const indicesByTurn = new Map<number, number[]>();
  for (let index = 0; index < realtimeMessages.length; index++) {
    const turn = turnOrdinals[index];
    const bucket = indicesByTurn.get(turn);
    if (bucket) {
      bucket.push(index);
    } else {
      indicesByTurn.set(turn, [index]);
    }
  }

  const serverThinkingByTurn = new Map<number, Set<string>>();
  const serverErrorsByTurn = new Map<number, string[]>();
  for (const [turnOrdinal, indices] of indicesByTurn) {
    const turnRange = findServerTurnRangeByOrdinal(serverMessages, turnOrdinal);
    if (!turnRange) {
      continue;
    }
    const turnSlice = serverMessages.slice(turnRange.start + 1, turnRange.end);
    const remainingByName = new Map<string, number>();
    const thinkingSet = new Set<string>();
    const errorList: string[] = [];
    for (const serverMessage of turnSlice) {
      if (serverMessage.kind === 'tool_use') {
        const key = serverMessage.toolName || '';
        remainingByName.set(key, (remainingByName.get(key) ?? 0) + 1);
      } else if (serverMessage.kind === 'thinking' && serverMessage.content?.trim()) {
        thinkingSet.add(serverMessage.content.trim());
      } else if (serverMessage.kind === 'error' && serverMessage.content?.trim()) {
        errorList.push(serverMessage.content.trim());
      }
    }
    if (thinkingSet.size > 0) {
      serverThinkingByTurn.set(turnOrdinal, thinkingSet);
    }
    if (errorList.length > 0) {
      serverErrorsByTurn.set(turnOrdinal, errorList);
    }

    for (const index of indices) {
      const message = realtimeMessages[index];
      if (message.kind === 'tool_use' && directlySuperseded[index]) {
        const key = message.toolName || '';
        const count = remainingByName.get(key) ?? 0;
        if (count > 0) {
          remainingByName.set(key, count - 1);
        }
      }
    }

    for (const index of indices) {
      const message = realtimeMessages[index];
      if (message.kind === 'tool_use' && !directlySuperseded[index]) {
        const key = message.toolName || '';
        const count = remainingByName.get(key) ?? 0;
        if (count > 0) {
          remainingByName.set(key, count - 1);
          directlySuperseded[index] = true;
        }
      }
    }
  }

  const supersededWatermarkByTurn = new Map<number, number>();
  for (let index = 0; index < realtimeMessages.length; index++) {
    if (!directlySuperseded[index]) {
      continue;
    }
    const message = realtimeMessages[index];
    const isAssistantSide = message.kind === 'stream_delta'
      || (message.kind === 'text' && message.role === 'assistant')
      || message.kind === 'tool_use'
      || message.kind === 'tool_result';
    if (isAssistantSide) {
      supersededWatermarkByTurn.set(turnOrdinals[index], index);
    }
  }

  const droppedToolIds = new Set<string>();
  for (let index = 0; index < realtimeMessages.length; index++) {
    const message = realtimeMessages[index];
    if (message.kind !== 'tool_use' || !message.toolId) {
      continue;
    }
    const turn = turnOrdinals[index];
    const watermark = supersededWatermarkByTurn.get(turn);
    const isOlderTurn = lastServerTurnOrdinal >= 0 && turn < lastServerTurnOrdinal;
    if (directlySuperseded[index] || isOlderTurn || (watermark !== undefined && index <= watermark)) {
      droppedToolIds.add(message.toolId);
    }
  }

  return realtimeMessages.filter((message, index) => {
    if (directlySuperseded[index]) {
      return false;
    }
    if (message.kind === 'text' && message.role === 'user') {
      return true;
    }

    const turn = turnOrdinals[index];
    const watermark = supersededWatermarkByTurn.get(turn);
    const isOlderTurn = (lastServerTurnOrdinal >= 0 && turn < lastServerTurnOrdinal)
      || hasNewerRealClockServerUser(message, serverMessages);

    if (message.kind === 'tool_use') {
      return !(isOlderTurn || (watermark !== undefined && index <= watermark));
    }

    if (message.kind === 'tool_result') {
      if (message.toolId && droppedToolIds.has(message.toolId)) {
        return false;
      }
      return !(isOlderTurn || (watermark !== undefined && index <= watermark));
    }

    if (message.kind === 'thinking') {
      if (isOlderTurn || (watermark !== undefined && index <= watermark)) {
        return false;
      }
      const trimmed = message.content?.trim();
      if (trimmed && serverThinkingByTurn.get(turn)?.has(trimmed)) {
        return false;
      }
    }

    if (isAssistantLike(message)) {
      if (isOlderTurn || (watermark !== undefined && index <= watermark)) {
        return false;
      }
    }

    if (message.kind === 'error') {
      if (isOlderTurn || (watermark !== undefined && index <= watermark)) {
        return false;
      }
      const trimmed = message.content?.trim();
      const serverErrors = serverErrorsByTurn.get(turn);
      if (trimmed && serverErrors?.some((serverErr) => isMatchingErrorText(serverErr, trimmed))) {
        return false;
      }
    }

    return true;
  });
}

export function computeMerged(server: NormalizedMessage[], realtime: NormalizedMessage[]): NormalizedMessage[] {
  if (realtime.length === 0) {
    return dedupeEchoesInTurn(server);
  }
  if (server.length === 0) {
    return dedupeEchoesInTurn(realtime);
  }

  const serverIds = new Set(server.map((message) => message.id));
  const extra = realtime.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }
    if (isSupersededClientError(message, server)) {
      return false;
    }
    // Optimistic user rows use `local_*` ids; once the same text exists on the
    // server-backed copy from the same send window, drop the realtime echo to
    // avoid duplicate bubbles without hiding repeated prompts from history.
    // A prompt interrupted before it reached disk is dropped once a newer turn
    // exists on disk for providers with real timestamps.
    if (isSupersededLocalUser(message, server)) {
      return false;
    }
    // Real-clock providers (Claude, Gemini, Codex, OpenCode): never append a
    // stale assistant/tool/thinking row from an earlier turn below a newer
    // persisted user turn.
    if (
      !(message.kind === 'text' && message.role === 'user')
      && hasNewerRealClockServerUser(message, server)
    ) {
      return false;
    }
    return true;
  });

  if (extra.length === 0) {
    return dedupeEchoesInTurn(server);
  }

  // Keep disk order and append live rows the transcript does not own yet.
  // Sorting by timestamp used to put the live Grok answer *before* the user
  // bubble: chat_history.jsonl has no clocks, so every history row is stamped
  // `now()` on parse — later than the stream that already started.
  const merged = [...server];
  for (const message of extra) {
    // Codex has real per-record timestamps. If an older history reader (or
    // a partial page) omits the prompt, keep the optimistic row before its
    // persisted answer. Never apply this to Grok's synthetic parse clocks.
    if (message.provider === 'codex' && message.kind === 'text' && message.role === 'user') {
      const time = readMessageTime(message);
      const nextIndex = time === null ? -1 : merged.findIndex((candidate) => {
        const candidateTime = readMessageTime(candidate);
        return candidate.provider === 'codex' && candidateTime !== null && candidateTime > time;
      });
      if (nextIndex >= 0) {
        merged.splice(nextIndex, 0, message);
        continue;
      }
    }
    merged.push(message);
  }
  return dedupeEchoesInTurn(merged);
}

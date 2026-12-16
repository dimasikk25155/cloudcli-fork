import type { LLMProvider } from '../../../types/app';

/**
 * Live stream text of a chat, buffered per session.
 *
 * One page can show two chats at once (the chat and «Второй чат» on the
 * canvas), and each ChatInterface hears every frame of the shared socket. A
 * single buffer per instance glued the deltas of both runs into one bubble and
 * let `complete` of one chat cut the other's text. Each session now has its
 * own text and its own flush timer.
 */

type TimerHandle = unknown;

export type StreamBuffers = {
  /**
   * Adds a delta; the first one schedules `onFlush(sessionId, textSoFar, startedAt)` after the delay.
   * `timestamp` is the server time of the frame; only the FIRST portion's time is kept, so a bubble
   * opened mid-stream (the buffered frames replay) is stamped when the answer began, not when the tab opened.
   */
  append: (
    sessionId: string,
    text: string,
    onFlush: (sessionId: string, text: string, startedAt?: string) => void,
    timestamp?: string,
  ) => void;
  /** Server time of the session's first buffered portion; undefined if unknown or nothing buffered. */
  startedAt: (sessionId: string) => string | undefined;
  /** Ends the session's buffer: cancels its pending flush and returns the text ('' if none). */
  take: (sessionId: string) => string;
  /** Drops one session's buffer, or all of them without an id. */
  reset: (sessionId?: string | null) => void;
};

type StreamBuffersOptions = {
  schedule?: (fn: () => void, delayMs: number) => TimerHandle;
  cancel?: (handle: TimerHandle) => void;
  delayMs?: number;
};

const STREAM_FLUSH_MS = 100;

export function createStreamBuffers({
  schedule = (fn, delayMs) => setTimeout(fn, delayMs),
  cancel = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  delayMs = STREAM_FLUSH_MS,
}: StreamBuffersOptions = {}): StreamBuffers {
  const entries = new Map<string, { text: string; timer: TimerHandle | null; startedAt?: string }>();

  const drop = (sessionId: string) => {
    const entry = entries.get(sessionId);
    if (!entry) return '';
    if (entry.timer !== null) cancel(entry.timer);
    entries.delete(sessionId);
    return entry.text;
  };

  return {
    append(sessionId, text, onFlush, timestamp) {
      let entry = entries.get(sessionId);
      if (!entry) {
        entry = { text: '', timer: null };
        entries.set(sessionId, entry);
      }
      if (entry.text === '' && entry.startedAt === undefined && timestamp) entry.startedAt = timestamp;
      entry.text += text;
      if (entry.timer === null) {
        const owner = entry;
        owner.timer = schedule(() => {
          owner.timer = null;
          onFlush(sessionId, owner.text, owner.startedAt);
        }, delayMs);
      }
    },
    startedAt: (sessionId) => entries.get(sessionId)?.startedAt,
    take: drop,
    reset(sessionId) {
      if (sessionId) {
        drop(sessionId);
        return;
      }
      [...entries.keys()].forEach(drop);
    },
  };
}

/**
 * `chat_subscribed` answers a `chat.subscribe`. Every chat on the page hears
 * every ack; only the one that sent the subscribe may act on it — otherwise
 * the other chat's idle ack switched this chat's «Стоп» off mid-run.
 */
export function shouldHandleSubscribedAck(sentAt: ReadonlyMap<string, number>, sessionId: string | null | undefined): boolean {
  return Boolean(sessionId) && sentAt.has(sessionId as string);
}

export type SubscribeDedupeEntry = {
  lastSeq: number;
  runId: string | null;
  sentAt: number;
};

const SUBSCRIBE_DEDUPE_WINDOW_MS = 1500;

/**
 * Coalesces duplicate `chat.subscribe` frames sent back-to-back on reconnect
 * (e.g. `websocket_reconnected` immediately followed by the `ws` effect in
 * `useChatSessionState`) with the exact same `(sessionId, lastSeq, runId)`.
 * Callers on explicit reconnect pass `force: true` so the newly opened socket
 * always subscribes, while the trailing effect skips the duplicate replay.
 */
export function shouldSkipDuplicateSubscribe(
  history: Map<string, SubscribeDedupeEntry>,
  sessionId: string,
  lastSeq: number,
  runId: string | null,
  options: { force?: boolean; now?: number } = {},
): boolean {
  const now = options.now ?? Date.now();
  const prev = history.get(sessionId);
  if (
    !options.force
    && prev
    && prev.lastSeq === lastSeq
    && prev.runId === runId
    && now - prev.sentAt < SUBSCRIBE_DEDUPE_WINDOW_MS
  ) {
    return true;
  }
  history.set(sessionId, { lastSeq, runId, sentAt: now });
  return false;
}

export type StreamStoreSink = {
  updateStreaming: (sessionId: string, accumulatedText: string, provider: LLMProvider, serverTimestamp?: string) => void;
  finalizeStreaming: (sessionId: string) => void;
};

export type SequencedFrameDecision = 'accept' | 'new_run' | 'duplicate';

/**
 * Tracks per-session `(runId, seq)` progress and rejects replayed frames that
 * this tab already processed for the same run.
 *
 * A `chat.subscribe` sent with `lastSeq: 0` can race with live frames from the
 * same run already arriving on the socket; without rejecting `seq <= known` for
 * the same `runId`, replayed `stream_delta` chunks append into `streamBuffers`
 * twice and duplicate text inside the bubble.
 */
export function classifySequencedFrame(
  lastSeqBySession: Map<string, number>,
  lastRunIdBySession: Map<string, string>,
  sessionId: string,
  seq: number,
  runId: string | null | undefined,
): SequencedFrameDecision {
  const msgRunId = typeof runId === 'string' && runId ? runId : null;
  const knownRunId = lastRunIdBySession.get(sessionId) ?? null;
  const knownSeq = lastSeqBySession.get(sessionId) ?? 0;

  if (msgRunId) {
    if (knownRunId === msgRunId) {
      if (seq <= knownSeq) {
        return 'duplicate';
      }
      lastSeqBySession.set(sessionId, seq);
      return 'accept';
    }
    lastRunIdBySession.set(sessionId, msgRunId);
    lastSeqBySession.set(sessionId, seq);
    return knownRunId !== null || knownSeq > 0 ? 'new_run' : 'accept';
  }

  // Legacy servers without `runId`: `seq === 1` signals a fresh run.
  if (seq === 1) {
    const isNewRun = knownSeq > 0;
    lastSeqBySession.set(sessionId, 1);
    return isNewRun ? 'new_run' : 'accept';
  }
  if (seq <= knownSeq) {
    return 'duplicate';
  }
  lastSeqBySession.set(sessionId, seq);
  return 'accept';
}

/**
 * Flushes any pending buffered deltas for `sessionId` and finalizes its
 * streaming bubble in the store so subsequent non-stream rows (`tool_use`,
 * `text`, `error`, or a new run) always land strictly after the streamed text.
 */
export function flushStreamBuffer(
  sid: string | null | undefined,
  provider: LLMProvider,
  streamBuffers: StreamBuffers,
  sink: StreamStoreSink,
): void {
  if (!sid) return;
  const startedAt = streamBuffers.startedAt(sid);
  const streamed = streamBuffers.take(sid);
  if (streamed) {
    sink.updateStreaming(sid, streamed, provider, startedAt);
  }
  sink.finalizeStreaming(sid);
}

/**
 * Routes `stream_delta` and `stream_end` frames into the per-session stream
 * buffer and store sink. Works identically for active and background sessions:
 * raw `stream_delta` chunks must never be appended individually to
 * `realtimeMessages`, otherwise each small delta renders as its own bubble.
 */
export function routeStreamFrame(
  msg: { kind?: string; content?: unknown; provider?: unknown; timestamp?: unknown },
  sid: string | null | undefined,
  fallbackProvider: LLMProvider,
  streamBuffers: StreamBuffers,
  sink: StreamStoreSink,
): boolean {
  if (msg.kind === 'stream_delta') {
    const text = typeof msg.content === 'string' ? msg.content : '';
    if (!text) return true;
    if (sid) {
      const streamProvider = (typeof msg.provider === 'string' && msg.provider ? msg.provider : fallbackProvider) as LLMProvider;
      // The frame's own (server) time: a tab opened mid-answer replays these
      // frames, and the bubble must not be stamped with the moment it opened.
      streamBuffers.append(sid, text, (sessionId, textSoFar, startedAt) => {
        sink.updateStreaming(sessionId, textSoFar, streamProvider, startedAt);
      }, typeof msg.timestamp === 'string' ? msg.timestamp : undefined);
    }
    return true;
  }

  if (msg.kind === 'stream_end') {
    if (sid) {
      const streamProvider = (typeof msg.provider === 'string' && msg.provider ? msg.provider : fallbackProvider) as LLMProvider;
      flushStreamBuffer(sid, streamProvider, streamBuffers, sink);
    }
    return true;
  }

  return false;
}

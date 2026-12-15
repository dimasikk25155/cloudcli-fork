/**
 * Holding area for websocket frames composed while the socket was down, plus
 * delivery tracking for `chat.send` frames so commands written to a half-open
 * socket (which reports `readyState === OPEN` while silently dropping bytes)
 * are automatically replayed after reconnect instead of vanishing.
 */

/**
 * How long a queued non-chat frame stays worth sending.
 */
export const OUTBOX_TTL_MS = 60_000;

/**
 * How long an unacknowledged `chat.send` stays eligible for automatic replay
 * across reconnects (5 minutes covers network hiccups and short sleep).
 */
export const RELIABLE_SEND_TTL_MS = 5 * 60_000;

/**
 * If the server has not acknowledged a `chat.send` within this window, the
 * socket is assumed to be half-open and a reconnect is forced.
 */
export const SEND_ACK_TIMEOUT_MS = 5_000;

type OutboxEntry = { frame: unknown; queuedAt: number };

export class WebSocketOutbox {
  private entries: OutboxEntry[] = [];

  constructor(private readonly ttlMs: number = OUTBOX_TTL_MS) {}

  push(frame: unknown, now: number = Date.now()): void {
    this.entries.push({ frame, queuedAt: now });
  }

  get size(): number {
    return this.entries.length;
  }

  /**
   * Hands every still-fresh frame to `send` in the order it was queued and
   * empties the outbox. Expired frames are discarded, not sent.
   */
  flush(send: (frame: unknown) => void, now: number = Date.now()): void {
    const pending = this.entries;
    this.entries = [];
    for (const entry of pending) {
      if (now - entry.queuedAt > this.ttlMs) {
        continue;
      }
      send(entry.frame);
    }
  }
}

export type ReliableChatSendFrame = {
  type: 'chat.send';
  sessionId: string;
  clientMessageId: string;
  [key: string]: unknown;
};

type PendingChatSend = {
  frame: ReliableChatSendFrame;
  queuedAt: number;
  lastSentAt: number | null;
  attempts: number;
};

export function isChatSendPayload(frame: unknown): frame is { type: 'chat.send'; sessionId: string; clientMessageId?: string; [key: string]: unknown } {
  return Boolean(
    frame
    && typeof frame === 'object'
    && (frame as { type?: unknown }).type === 'chat.send'
    && typeof (frame as { sessionId?: unknown }).sessionId === 'string'
    && ((frame as { sessionId: string }).sessionId.trim().length > 0),
  );
}

/**
 * Tracks `chat.send` frames until the server confirms receipt via
 * `chat_send_ack` (or live session activity). Survives half-open sockets:
 * frames sent on an apparently-OPEN socket stay tracked until ACKed and are
 * replayed automatically after `forceReconnect()`.
 */
export class ReliableChatSendTracker {
  private readonly pending = new Map<string, PendingChatSend>();

  constructor(
    private readonly ttlMs: number = RELIABLE_SEND_TTL_MS,
    private readonly ackTimeoutMs: number = SEND_ACK_TIMEOUT_MS,
  ) {}

  private pruneExpired(now: number): void {
    for (const [id, entry] of this.pending) {
      if (now - entry.queuedAt > this.ttlMs) {
        this.pending.delete(id);
      }
    }
  }

  track(frame: ReliableChatSendFrame, sentNow: boolean, now: number = Date.now()): void {
    this.pruneExpired(now);
    this.pending.set(frame.clientMessageId, {
      frame,
      queuedAt: now,
      lastSentAt: sentNow ? now : null,
      attempts: sentNow ? 1 : 0,
    });
  }

  ack(clientMessageId: string): boolean {
    return this.pending.delete(clientMessageId);
  }

  /**
   * Fallback acknowledgment for older servers that don't emit `chat_send_ack`:
   * any sequenced live event or protocol_error for the same session means the
   * server received and acted on the send.
   */
  ackSession(sessionId: string): number {
    let removed = 0;
    for (const [id, entry] of this.pending) {
      if (entry.frame.sessionId === sessionId) {
        this.pending.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  hasPendingForSession(sessionId: string, now: number = Date.now()): boolean {
    this.pruneExpired(now);
    for (const entry of this.pending.values()) {
      if (entry.frame.sessionId === sessionId) {
        return true;
      }
    }
    return false;
  }

  hasTimedOutSend(now: number = Date.now()): boolean {
    this.pruneExpired(now);
    for (const entry of this.pending.values()) {
      if (entry.lastSentAt !== null && now - entry.lastSentAt >= this.ackTimeoutMs) {
        return true;
      }
    }
    return false;
  }

  get size(): number {
    return this.pending.size;
  }

  /**
   * Replays every still-fresh unacknowledged `chat.send` in insertion order
   * and returns how many frames were transmitted.
   */
  replay(send: (frame: ReliableChatSendFrame) => void, now: number = Date.now()): number {
    this.pruneExpired(now);
    let count = 0;
    for (const entry of this.pending.values()) {
      entry.lastSentAt = now;
      entry.attempts += 1;
      send(entry.frame);
      count += 1;
    }
    return count;
  }
}

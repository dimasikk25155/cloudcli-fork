/**
 * Reliable queue for user-initiated UI mutations (pin/unpin, rename, star).
 *
 * Guarantees two properties on flaky/mobile networks:
 * 1. Deduplication lock per `key`: repeat clicks while a request is in flight
 *    or waiting for network do not send a second request or flip-flop state.
 * 2. Automatic retry across transient outages (up to 2 minutes by default),
 *    with per-attempt abort timeouts and immediate wake-up on network/WS
 *    recovery.
 */

export const DEFAULT_ATTEMPT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RETRY_WINDOW_MS = 120_000;
export const DEFAULT_DONE_VISIBLE_MS = 2_400;
export const DEFAULT_ERROR_VISIBLE_MS = 6_000;
export const RETRY_BACKOFF_MS: readonly number[] = [1_500, 3_000, 5_000, 5_000, 8_000];

export type QueuedActionPhase = 'sending' | 'waiting_network' | 'done' | 'error';

export type QueuedActionRecord = {
  key: string;
  label: string;
  doneLabel: string;
  phase: QueuedActionPhase;
  attempts: number;
  startedAt: number;
  finishedAt?: number;
  errorMessage?: string;
  nudgeCount: number;
};

export type ActionAttemptResult<T> =
  | { ok: true; value: T }
  | { ok: false; retryable: boolean; networkError?: boolean; message?: string };

export type EnqueueActionOptions<T> = {
  /** Stable lock key, e.g. `sidebar-pin:<sessionId>` or `session-rename:<sessionId>`. */
  key: string;
  /** Short Russian action label shown while in flight. */
  label: string;
  /** Short Russian confirmation shown once completed. */
  doneLabel: string;
  /** Executes one HTTP attempt; receives a signal aborted after `attemptTimeoutMs`. */
  run: (signal: AbortSignal) => Promise<ActionAttemptResult<T>>;
  /** Runs once after the server confirms the mutation (errors here do not fail the action). */
  onSuccess?: (value: T) => void | Promise<void>;
  /** Runs when the action fails permanently (4xx or retry window exhausted). */
  onPermanentError?: (message: string) => void;
  attemptTimeoutMs?: number;
  maxRetryWindowMs?: number;
};

export type EnqueueOutcome<T> = {
  accepted: boolean;
  promise: Promise<ActionCompletion<T>>;
};

export type ActionCompletion<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export type ActionQueueSnapshot = {
  records: readonly QueuedActionRecord[];
  activeKeys: ReadonlySet<string>;
};

export type ActionQueueClock = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
};

const defaultClock: ActionQueueClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

export type ResponseLike = {
  ok: boolean;
  status?: number;
  json?: () => Promise<unknown>;
};

async function readErrorMessage(response: ResponseLike, fallback: string): Promise<string> {
  if (typeof response.json === 'function') {
    try {
      const payload = (await response.json()) as { error?: string | { message?: string }; message?: string } | null;
      if (typeof payload?.error === 'string' && payload.error.trim()) return payload.error.trim();
      if (payload?.error && typeof payload.error === 'object' && typeof payload.error.message === 'string' && payload.error.message.trim()) {
        return payload.error.message.trim();
      }
      if (typeof payload?.message === 'string' && payload.message.trim()) return payload.message.trim();
    } catch {
      // Non-JSON response body.
    }
  }
  return typeof response.status === 'number' && response.status > 0
    ? `${fallback} (${response.status})`
    : fallback;
}

/**
 * Wraps a fetch-style call into an `ActionAttemptResult`, classifying network
 * failures, timeouts, and 5xx/408/429 responses as retryable while failing fast
 * on 4xx refusals.
 */
export async function runFetchAttempt<R extends ResponseLike, T = R>(
  execute: () => Promise<R>,
  options: {
    fallbackError?: string;
    parseSuccess?: (response: R) => Promise<T> | T;
  } = {},
): Promise<ActionAttemptResult<T>> {
  const fallback = options.fallbackError ?? 'Не удалось выполнить запрос';
  try {
    const response = await execute();
    if (response.ok) {
      const value = options.parseSuccess
        ? await options.parseSuccess(response)
        : (response as unknown as T);
      return { ok: true, value };
    }
    const status = response.status ?? 0;
    const retryable = status === 0 || status === 408 || status === 429 || status >= 500;
    const message = await readErrorMessage(response, fallback);
    return { ok: false, retryable, networkError: status === 0, message };
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : fallback;
    return { ok: false, retryable: true, networkError: true, message };
  }
}

type InternalEntry = {
  record: QueuedActionRecord;
  promise: Promise<ActionCompletion<unknown>>;
  wake: (() => void) | null;
  clearTimer: ReturnType<typeof setTimeout> | null;
};

export type ReliableActionQueueOptions = {
  clock?: ActionQueueClock;
  backoffMs?: readonly number[];
  doneVisibleMs?: number;
  errorVisibleMs?: number;
  defaultAttemptTimeoutMs?: number;
  defaultMaxRetryWindowMs?: number;
};

export function createReliableActionQueue(options: ReliableActionQueueOptions = {}) {
  const clock = options.clock ?? defaultClock;
  const backoffMs = options.backoffMs ?? RETRY_BACKOFF_MS;
  const doneVisibleMs = options.doneVisibleMs ?? DEFAULT_DONE_VISIBLE_MS;
  const errorVisibleMs = options.errorVisibleMs ?? DEFAULT_ERROR_VISIBLE_MS;
  const defaultAttemptTimeoutMs = options.defaultAttemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const defaultMaxRetryWindowMs = options.defaultMaxRetryWindowMs ?? DEFAULT_MAX_RETRY_WINDOW_MS;

  const entries = new Map<string, InternalEntry>();
  const listeners = new Set<() => void>();
  let snapshot: ActionQueueSnapshot = { records: [], activeKeys: new Set() };

  const rebuildSnapshot = () => {
    const records: QueuedActionRecord[] = [];
    const activeKeys = new Set<string>();
    for (const entry of entries.values()) {
      records.push(entry.record);
      if (entry.record.phase === 'sending' || entry.record.phase === 'waiting_network') {
        activeKeys.add(entry.record.key);
      }
    }
    snapshot = { records, activeKeys };
  };

  const emit = () => {
    rebuildSnapshot();
    listeners.forEach((listener) => listener());
  };

  const clearDismissTimer = (entry: InternalEntry) => {
    if (entry.clearTimer !== null) {
      clock.clearTimeout(entry.clearTimer);
      entry.clearTimer = null;
    }
  };

  const scheduleDismiss = (key: string, delayMs: number) => {
    const entry = entries.get(key);
    if (!entry) return;
    clearDismissTimer(entry);
    entry.clearTimer = clock.setTimeout(() => {
      const current = entries.get(key);
      if (current === entry && (current.record.phase === 'done' || current.record.phase === 'error')) {
        entries.delete(key);
        emit();
      }
    }, delayMs);
  };

  const waitWithWake = (entry: InternalEntry, ms: number): Promise<void> =>
    new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        entry.wake = null;
        clock.clearTimeout(timer);
        resolve();
      };
      const timer = clock.setTimeout(finish, ms);
      entry.wake = finish;
    });

  const isActive = (entry: InternalEntry | undefined): entry is InternalEntry =>
    Boolean(entry && (entry.record.phase === 'sending' || entry.record.phase === 'waiting_network'));

  function nudge(key: string): boolean {
    const existing = entries.get(key);
    if (!isActive(existing)) return false;
    existing.record = {
      ...existing.record,
      nudgeCount: existing.record.nudgeCount + 1,
    };
    emit();
    return true;
  }

  function enqueue<T>(req: EnqueueActionOptions<T>): EnqueueOutcome<T> {
    const existing = entries.get(req.key);
    if (isActive(existing)) {
      nudge(req.key);
      return {
        accepted: false,
        promise: existing.promise as Promise<ActionCompletion<T>>,
      };
    }

    if (existing) {
      clearDismissTimer(existing);
    }

    const startedAt = clock.now();
    const attemptTimeoutMs = req.attemptTimeoutMs ?? defaultAttemptTimeoutMs;
    const maxRetryWindowMs = req.maxRetryWindowMs ?? defaultMaxRetryWindowMs;

    const entry: InternalEntry = {
      record: {
        key: req.key,
        label: req.label,
        doneLabel: req.doneLabel,
        phase: 'sending',
        attempts: 0,
        startedAt,
        nudgeCount: 0,
      },
      promise: Promise.resolve({ ok: false, error: '' }),
      wake: null,
      clearTimer: null,
    };

    const runLoop = async (): Promise<ActionCompletion<T>> => {
      let attemptIndex = 0;

      while (true) {
        entry.record = {
          ...entry.record,
          phase: attemptIndex === 0 ? 'sending' : 'waiting_network',
          attempts: attemptIndex + 1,
        };
        emit();

        const controller = new AbortController();
        const timeoutHandle = clock.setTimeout(() => controller.abort(), attemptTimeoutMs);
        let result: ActionAttemptResult<T>;
        try {
          result = await req.run(controller.signal);
        } catch (error) {
          result = {
            ok: false,
            retryable: true,
            networkError: true,
            message: error instanceof Error ? error.message : 'Ошибка сети',
          };
        } finally {
          clock.clearTimeout(timeoutHandle);
        }

        if (result.ok) {
          if (req.onSuccess) {
            try {
              await req.onSuccess(result.value);
            } catch {
              // The server already persisted the mutation; a follow-up refresh
              // glitch must not report the action as failed.
            }
          }
          entry.record = {
            ...entry.record,
            phase: 'done',
            finishedAt: clock.now(),
            errorMessage: undefined,
          };
          emit();
          scheduleDismiss(req.key, doneVisibleMs);
          return { ok: true, value: result.value };
        }

        const elapsed = clock.now() - startedAt;
        const canRetry = result.retryable && elapsed < maxRetryWindowMs;
        if (!canRetry) {
          const finalMessage = result.retryable
            ? 'Нет связи с сервером — не удалось выполнить запрос за 2 минуты'
            : (result.message || 'Не удалось выполнить запрос');
          entry.record = {
            ...entry.record,
            phase: 'error',
            finishedAt: clock.now(),
            errorMessage: finalMessage,
          };
          emit();
          scheduleDismiss(req.key, errorVisibleMs);
          if (req.onPermanentError) {
            try {
              req.onPermanentError(finalMessage);
            } catch {
              // Isolate caller error handlers.
            }
          }
          return { ok: false, error: finalMessage };
        }

        entry.record = {
          ...entry.record,
          phase: 'waiting_network',
          errorMessage: result.message,
        };
        emit();

        const backoff = backoffMs[Math.min(attemptIndex, backoffMs.length - 1)] ?? 5_000;
        const remaining = Math.max(250, maxRetryWindowMs - (clock.now() - startedAt));
        attemptIndex += 1;
        await waitWithWake(entry, Math.min(backoff, remaining));
      }
    };

    entries.set(req.key, entry);
    emit();
    const promise = runLoop();
    entry.promise = promise as Promise<ActionCompletion<unknown>>;

    return { accepted: true, promise };
  }

  function wakeUp(): number {
    let woken = 0;
    for (const entry of entries.values()) {
      if (entry.wake) {
        woken += 1;
        entry.wake();
      }
    }
    return woken;
  }

  function dismiss(key: string): void {
    const entry = entries.get(key);
    if (!entry) return;
    if (isActive(entry)) return;
    clearDismissTimer(entry);
    entries.delete(key);
    emit();
  }

  function isPending(key: string): boolean {
    return snapshot.activeKeys.has(key);
  }

  function getRecord(key: string): QueuedActionRecord | undefined {
    return entries.get(key)?.record;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot(): ActionQueueSnapshot {
    return snapshot;
  }

  return {
    enqueue,
    nudge,
    wakeUp,
    dismiss,
    isPending,
    getRecord,
    subscribe,
    getSnapshot,
  };
}

export type ReliableActionQueue = ReturnType<typeof createReliableActionQueue>;

/** Stable deduplication keys shared between action triggers and UI buttons. */
export const actionKeys = {
  sidebarPin: (sessionId: string) => `sidebar-pin:${sessionId}`,
  sidebarGroupRename: (groupId: string) => `sidebar-group-rename:${groupId}`,
  sessionRename: (sessionId: string) => `session-rename:${sessionId}`,
  projectStar: (projectId: string) => `project-star:${projectId}`,
  projectRename: (projectId: string) => `project-rename:${projectId}`,
  boardPinSession: (sessionId: string) => `board-pin-session:${sessionId}`,
  boardPinProject: (projectId: string) => `board-pin-project:${projectId}`,
} as const;

export type ActionToastViewState =
  | {
      tone: 'sending';
      title: string;
      detail?: string;
    }
  | {
      tone: 'waiting';
      title: string;
      detail?: string;
    }
  | {
      tone: 'done';
      title: string;
      dismissKey: string;
    }
  | {
      tone: 'error';
      title: string;
      detail?: string;
      dismissKey: string;
    };

export function selectActionToastView(records: readonly QueuedActionRecord[]): ActionToastViewState | null {
  if (records.length === 0) return null;

  const waiting = records.filter((record) => record.phase === 'waiting_network');
  if (waiting.length > 0) {
    const latest = waiting[waiting.length - 1];
    const countLabel = waiting.length > 1 ? ` (${waiting.length})` : '';
    return {
      tone: 'waiting',
      title: `Нет сети — запрос в очереди${countLabel}, выполню автоматически…`,
      detail: waiting.length === 1 ? latest.label : undefined,
    };
  }

  const sending = records.filter((record) => record.phase === 'sending');
  if (sending.length > 0) {
    const latest = sending[sending.length - 1];
    return {
      tone: 'sending',
      title: sending.length > 1
        ? `Запросы отправлены (${sending.length}), пожалуйста, ожидайте…`
        : 'Запрос отправлен, пожалуйста, ожидайте…',
      detail: sending.length === 1 ? latest.label : undefined,
    };
  }

  const errors = records.filter((record) => record.phase === 'error');
  if (errors.length > 0) {
    const latest = errors[errors.length - 1];
    return {
      tone: 'error',
      title: latest.errorMessage || 'Не удалось выполнить запрос',
      detail: latest.label,
      dismissKey: latest.key,
    };
  }

  const done = records.filter((record) => record.phase === 'done');
  if (done.length > 0) {
    const latest = done[done.length - 1];
    return {
      tone: 'done',
      title: latest.doneLabel,
      dismissKey: latest.key,
    };
  }

  return null;
}

/** Singleton queue shared across sidebar, inbox, home board and pulse actions. */
export const reliableActionQueue = createReliableActionQueue();

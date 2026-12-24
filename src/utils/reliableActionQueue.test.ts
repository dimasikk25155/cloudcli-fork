import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createReliableActionQueue,
  runFetchAttempt,
  selectActionToastView,
  type ActionQueueClock,
} from './reliableActionQueue';

function createFakeClock(startMs = 1_000) {
  let nowMs = startMs;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();

  const clock: ActionQueueClock = {
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: nowMs + Math.max(0, ms), fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as unknown as number);
    },
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };

  const advanceBy = async (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      let nextEntry: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of timers.entries()) {
        if (entry[1].at <= target && (!nextEntry || entry[1].at < nextEntry[1].at)) {
          nextEntry = entry;
        }
      }
      if (!nextEntry) break;
      const [id, timer] = nextEntry;
      timers.delete(id);
      nowMs = timer.at;
      timer.fn();
      await flushMicrotasks();
    }
    nowMs = target;
    await flushMicrotasks();
  };

  return { clock, advanceBy, flushMicrotasks };
}

test('deduplicates concurrent clicks on the same key and nudges instead of firing twice', async () => {
  const { clock, advanceBy, flushMicrotasks } = createFakeClock();
  const queue = createReliableActionQueue({ clock, doneVisibleMs: 2_000 });

  let calls = 0;
  let resolveAttempt: ((value: { ok: true; value: string }) => void) | null = null;

  const first = queue.enqueue<string>({
    key: 'sidebar-pin:s1',
    label: 'Закрепление сессии',
    doneLabel: 'Сессия закреплена',
    run: () => {
      calls += 1;
      return new Promise((resolve) => {
        resolveAttempt = resolve;
      });
    },
  });

  assert.equal(first.accepted, true);
  assert.equal(queue.isPending('sidebar-pin:s1'), true);
  assert.equal(calls, 1);

  // User clicks pin a second time while the first request is still in flight.
  const second = queue.enqueue({
    key: 'sidebar-pin:s1',
    label: 'Открепление сессии',
    doneLabel: 'Сессия откреплена',
    run: async () => {
      calls += 1;
      return { ok: true, value: 'should-never-run' };
    },
  });

  assert.equal(second.accepted, false);
  assert.equal(calls, 1, 'second click must not fire a duplicate/reverse request');
  assert.equal(queue.getRecord('sidebar-pin:s1')?.nudgeCount, 1);

  resolveAttempt!({ ok: true, value: 'pinned' });
  const outcome = await first.promise;
  assert.deepEqual(outcome, { ok: true, value: 'pinned' });
  assert.equal(queue.isPending('sidebar-pin:s1'), false);
  assert.equal(queue.getRecord('sidebar-pin:s1')?.phase, 'done');

  await advanceBy(2_000);
  await flushMicrotasks();
  assert.equal(queue.getRecord('sidebar-pin:s1'), undefined, 'done toast auto-dismisses');
});

test('retries across a 20+ second network outage and succeeds when network returns', async () => {
  const { clock, advanceBy, flushMicrotasks } = createFakeClock(10_000);
  const queue = createReliableActionQueue({
    clock,
    backoffMs: [1_500, 3_000, 5_000],
    defaultMaxRetryWindowMs: 120_000,
    doneVisibleMs: 2_000,
  });

  const onlineAtMs = 35_000; // 25 seconds of outage
  let attempts = 0;
  let onSuccessCalled = false;

  const { promise } = queue.enqueue({
    key: 'session-rename:s42',
    label: 'Переименование сессии',
    doneLabel: 'Сессия переименована',
    run: async () => {
      attempts += 1;
      if (clock.now() < onlineAtMs) {
        return { ok: false, retryable: true, networkError: true, message: 'Failed to fetch' };
      }
      return { ok: true, value: 'ok' };
    },
    onSuccess: () => {
      onSuccessCalled = true;
    },
  });

  await flushMicrotasks();
  assert.equal(attempts, 1);
  assert.equal(queue.getRecord('session-rename:s42')?.phase, 'waiting_network');
  assert.equal(queue.isPending('session-rename:s42'), true);

  // Still offline at +20s: must still be waiting and retrying.
  await advanceBy(20_000);
  assert.equal(queue.getRecord('session-rename:s42')?.phase, 'waiting_network');
  assert.ok(attempts >= 4);

  // Network returns at +25s; next retry completes it.
  await advanceBy(10_000);
  const outcome = await promise;
  assert.deepEqual(outcome, { ok: true, value: 'ok' });
  assert.equal(onSuccessCalled, true);
  assert.equal(queue.getRecord('session-rename:s42')?.phase, 'done');
});

test('wakeUp() immediately retries a sleeping action when connectivity returns', async () => {
  const { clock, flushMicrotasks } = createFakeClock(0);
  const queue = createReliableActionQueue({
    clock,
    backoffMs: [10_000],
  });

  let networkUp = false;
  let attempts = 0;

  const { promise } = queue.enqueue({
    key: 'board-pin-session:s9',
    label: 'Закрепление сессии',
    doneLabel: 'Сессия закреплена',
    run: async () => {
      attempts += 1;
      if (!networkUp) return { ok: false, retryable: true, networkError: true };
      return { ok: true, value: true };
    },
  });

  await flushMicrotasks();
  assert.equal(attempts, 1);
  assert.equal(queue.getRecord('board-pin-session:s9')?.phase, 'waiting_network');

  // Network comes back immediately without advancing the 10s backoff timer.
  networkUp = true;
  const woken = queue.wakeUp();
  assert.equal(woken, 1);

  const outcome = await promise;
  assert.deepEqual(outcome, { ok: true, value: true });
  assert.equal(attempts, 2);
});

test('aborts a hung attempt after attemptTimeoutMs and retries cleanly', async () => {
  const { clock, advanceBy, flushMicrotasks } = createFakeClock(0);
  const queue = createReliableActionQueue({
    clock,
    backoffMs: [1_000],
    defaultAttemptTimeoutMs: 5_000,
  });

  let attempts = 0;
  let abortedFirst = false;

  const { promise } = queue.enqueue({
    key: 'project-star:p1',
    label: 'Закрепление проекта',
    doneLabel: 'Проект закреплён',
    run: (signal) => {
      attempts += 1;
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            abortedFirst = true;
            reject(new Error('Aborted'));
          });
        });
      }
      return Promise.resolve({ ok: true, value: { isStarred: true } });
    },
  });

  await flushMicrotasks();
  assert.equal(attempts, 1);

  // Advance past the 5s attempt timeout + 1s retry backoff.
  await advanceBy(5_000);
  assert.equal(abortedFirst, true);
  assert.equal(queue.getRecord('project-star:p1')?.phase, 'waiting_network');

  await advanceBy(1_000);
  const outcome = await promise;
  assert.deepEqual(outcome, { ok: true, value: { isStarred: true } });
  assert.equal(attempts, 2);
});

test('4xx refusal fails immediately without retrying; 5xx and network throws retry', async () => {
  const r403 = await runFetchAttempt(async () => ({
    ok: false,
    status: 403,
    json: async () => ({ error: 'Нет доступа' }),
  }));
  assert.deepEqual(r403, { ok: false, retryable: false, networkError: false, message: 'Нет доступа' });

  const r503 = await runFetchAttempt(async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Unavailable' }),
  }));
  assert.equal(r503.ok, false);
  if (!r503.ok) assert.equal(r503.retryable, true);

  const rErr = await runFetchAttempt(async () => {
    throw new TypeError('Failed to fetch');
  });
  assert.equal(rErr.ok, false);
  if (!rErr.ok) {
    assert.equal(rErr.retryable, true);
    assert.equal(rErr.networkError, true);
  }

  const { clock } = createFakeClock();
  const queue = createReliableActionQueue({ clock });
  let attempts = 0;
  let errorCallbackMsg = '';

  const { promise } = queue.enqueue({
    key: 'session-rename:forbidden',
    label: 'Переименование сессии',
    doneLabel: 'Сессия переименована',
    run: async () => {
      attempts += 1;
      return { ok: false, retryable: false, message: 'Нет доступа' };
    },
    onPermanentError: (msg) => {
      errorCallbackMsg = msg;
    },
  });

  const outcome = await promise;
  assert.equal(attempts, 1);
  assert.deepEqual(outcome, { ok: false, error: 'Нет доступа' });
  assert.equal(errorCallbackMsg, 'Нет доступа');
});

test('selectActionToastView prioritizes waiting_network > sending > error > done', () => {
  assert.equal(selectActionToastView([]), null);

  const doneOnly = selectActionToastView([
    { key: 'a', label: 'Закрепление сессии', doneLabel: 'Сессия закреплена', phase: 'done', attempts: 1, startedAt: 1, nudgeCount: 0 },
  ]);
  assert.equal(doneOnly?.tone, 'done');
  assert.equal(doneOnly?.title, 'Сессия закреплена');

  const sending = selectActionToastView([
    { key: 'a', label: 'Закрепление сессии', doneLabel: 'Сессия закреплена', phase: 'done', attempts: 1, startedAt: 1, nudgeCount: 0 },
    { key: 'b', label: 'Переименование сессии', doneLabel: 'Сессия переименована', phase: 'sending', attempts: 1, startedAt: 2, nudgeCount: 0 },
  ]);
  assert.equal(sending?.tone, 'sending');
  assert.match(sending?.title ?? '', /Запрос отправлен, пожалуйста, ожидайте/);

  const waiting = selectActionToastView([
    { key: 'b', label: 'Переименование сессии', doneLabel: 'Сессия переименована', phase: 'sending', attempts: 1, startedAt: 2, nudgeCount: 0 },
    { key: 'c', label: 'Закрепление сессии', doneLabel: 'Сессия закреплена', phase: 'waiting_network', attempts: 2, startedAt: 3, nudgeCount: 0 },
  ]);
  assert.equal(waiting?.tone, 'waiting');
  assert.match(waiting?.title ?? '', /Нет сети — запрос в очереди/);
});

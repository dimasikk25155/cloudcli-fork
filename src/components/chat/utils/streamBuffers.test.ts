import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifySequencedFrame,
  createStreamBuffers,
  flushStreamBuffer,
  routeStreamFrame,
  shouldHandleSubscribedAck,
  shouldSkipDuplicateSubscribe,
} from './streamBuffers.js';

/** Manual timers: nothing fires until the test says so. */
function manualTimers() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    schedule: (fn: () => void) => {
      const handle = next++;
      pending.set(handle, fn);
      return handle;
    },
    cancel: (handle: unknown) => {
      pending.delete(handle as number);
    },
    fireAll: () => {
      const due = [...pending.values()];
      pending.clear();
      due.forEach((fn) => fn());
    },
    get size() {
      return pending.size;
    },
  };
}

test('deltas of two chats streaming at once never mix', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const flushed: Array<[string, string]> = [];
  const onFlush = (sessionId: string, text: string) => flushed.push([sessionId, text]);

  buffers.append('A', 'Привет', onFlush);
  buffers.append('B', 'Hello', onFlush);
  buffers.append('A', ', мир', onFlush);
  buffers.append('B', ' world', onFlush);
  timers.fireAll();

  assert.deepEqual(flushed.sort(), [['A', 'Привет, мир'], ['B', 'Hello world']]);
});

test('complete of chat B takes only B: A keeps its text and its pending flush', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const flushed: Array<[string, string]> = [];
  const onFlush = (sessionId: string, text: string) => flushed.push([sessionId, text]);

  buffers.append('A', 'начало ответа A', onFlush);
  buffers.append('B', 'ответ B', onFlush);

  assert.equal(buffers.take('B'), 'ответ B');
  assert.equal(buffers.take('B'), '');
  assert.equal(timers.size, 1, 'only A still waits for its flush');

  timers.fireAll();
  assert.deepEqual(flushed, [['A', 'начало ответа A']]);
  assert.equal(buffers.take('A'), 'начало ответа A');
});

test('reset of one session leaves the others; reset without an id clears all', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const noop = () => undefined;
  buffers.append('A', 'a', noop);
  buffers.append('B', 'b', noop);
  buffers.reset('A');
  assert.equal(buffers.take('A'), '');
  assert.equal(buffers.take('B'), 'b');

  buffers.append('A', 'a', noop);
  buffers.append('B', 'b', noop);
  buffers.reset();
  assert.equal(timers.size, 0);
  assert.equal(buffers.take('A'), '');
  assert.equal(buffers.take('B'), '');
});

test('a chat_subscribed ack is handled only for a session this chat subscribed to', () => {
  const sentAt = new Map<string, number>([['mine', 1_000]]);
  assert.equal(shouldHandleSubscribedAck(sentAt, 'mine'), true);
  // The other chat on the page subscribed to this one — not ours to act on.
  assert.equal(shouldHandleSubscribedAck(sentAt, 'other-chat'), false);
  assert.equal(shouldHandleSubscribedAck(sentAt, null), false);
});

test('the flush carries the time of the FIRST portion, not of the latest one', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const flushed: Array<[string, string, string | undefined]> = [];
  const onFlush = (sessionId: string, text: string, startedAt?: string) => flushed.push([sessionId, text, startedAt]);

  buffers.append('A', 'Прив', onFlush, '2026-11-23T19:02:10.000Z');
  buffers.append('A', 'ет', onFlush, '2026-11-23T19:49:25.000Z');
  timers.fireAll();

  assert.deepEqual(flushed, [['A', 'Привет', '2026-11-23T19:02:10.000Z']]);
});

test('a frame without a time leaves the start unknown, and the next buffer starts clean', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const starts: Array<string | undefined> = [];
  const onFlush = (_sessionId: string, _text: string, startedAt?: string) => starts.push(startedAt);

  buffers.append('A', 'x', onFlush);
  assert.equal(buffers.startedAt('A'), undefined);
  buffers.take('A');

  buffers.append('A', 'y', onFlush, '2026-11-23T20:00:00.000Z');
  assert.equal(buffers.startedAt('A'), '2026-11-23T20:00:00.000Z');
  buffers.take('A');
  assert.equal(buffers.startedAt('A'), undefined);
  timers.fireAll();
  assert.deepEqual(starts, []);
});

test('stream_delta chunks for a background session coalesce into one updateStreaming bubble with the frame provider', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const updates: Array<[string, string, string, string | undefined]> = [];
  const finalized: string[] = [];
  const sink = {
    updateStreaming: (sessionId: string, text: string, provider: string, startedAt?: string) => {
      updates.push([sessionId, text, provider, startedAt]);
    },
    finalizeStreaming: (sessionId: string) => {
      finalized.push(sessionId);
    },
  };

  assert.equal(
    routeStreamFrame({ kind: 'stream_delta', content: 'В C', provider: 'gemini', timestamp: '2026-12-10T10:00:01.000Z' }, 'bg-session', 'claude', buffers, sink),
    true,
  );
  assert.equal(
    routeStreamFrame({ kind: 'stream_delta', content: 'LI уровень мо', provider: 'gemini', timestamp: '2026-12-10T10:00:02.000Z' }, 'bg-session', 'claude', buffers, sink),
    true,
  );
  assert.equal(
    routeStreamFrame({ kind: 'stream_delta', content: 'жно задавать', provider: 'gemini', timestamp: '2026-12-10T10:00:03.000Z' }, 'bg-session', 'claude', buffers, sink),
    true,
  );
  timers.fireAll();

  assert.deepEqual(updates, [
    ['bg-session', 'В CLI уровень можно задавать', 'gemini', '2026-12-10T10:00:01.000Z'],
  ]);

  assert.equal(
    routeStreamFrame({ kind: 'stream_end', provider: 'gemini' }, 'bg-session', 'claude', buffers, sink),
    true,
  );
  assert.deepEqual(finalized, ['bg-session']);
  assert.equal(routeStreamFrame({ kind: 'text', content: 'hi' }, 'bg-session', 'claude', buffers, sink), false);
});

test('classifySequencedFrame rejects replayed duplicate frames of the same run and marks a new run', () => {
  const lastSeq = new Map<string, number>();
  const lastRunId = new Map<string, string>();

  assert.equal(classifySequencedFrame(lastSeq, lastRunId, 's1', 1, 'run-1'), 'accept');
  assert.equal(classifySequencedFrame(lastSeq, lastRunId, 's1', 2, 'run-1'), 'accept');
  // Replayed frames (e.g. from a racing chat.subscribe with lastSeq=0) must be dropped,
  // including seq=1, without rolling lastSeq back.
  assert.equal(classifySequencedFrame(lastSeq, lastRunId, 's1', 1, 'run-1'), 'duplicate');
  assert.equal(classifySequencedFrame(lastSeq, lastRunId, 's1', 2, 'run-1'), 'duplicate');
  assert.equal(lastSeq.get('s1'), 2);
  assert.equal(classifySequencedFrame(lastSeq, lastRunId, 's1', 3, 'run-1'), 'accept');

  // New runId starts fresh and tells the caller to flush any stale stream buffer.
  assert.equal(classifySequencedFrame(lastSeq, lastRunId, 's1', 1, 'run-2'), 'new_run');
  assert.equal(lastSeq.get('s1'), 1);
  assert.equal(lastRunId.get('s1'), 'run-2');

  // Legacy frames without runId still drop duplicates and treat seq=1 as a new run.
  const legacySeq = new Map<string, number>();
  const legacyRun = new Map<string, string>();
  assert.equal(classifySequencedFrame(legacySeq, legacyRun, 's2', 1, null), 'accept');
  assert.equal(classifySequencedFrame(legacySeq, legacyRun, 's2', 2, null), 'accept');
  assert.equal(classifySequencedFrame(legacySeq, legacyRun, 's2', 2, null), 'duplicate');
  assert.equal(classifySequencedFrame(legacySeq, legacyRun, 's2', 1, null), 'new_run');
});

test('flushStreamBuffer commits pending deltas and finalizes before a tool boundary', () => {
  const timers = manualTimers();
  const buffers = createStreamBuffers({ schedule: timers.schedule, cancel: timers.cancel });
  const events: string[] = [];
  const sink = {
    updateStreaming: (sessionId: string, text: string) => {
      events.push(`update:${sessionId}:${text}`);
    },
    finalizeStreaming: (sessionId: string) => {
      events.push(`finalize:${sessionId}`);
    },
  };

  routeStreamFrame({ kind: 'stream_delta', content: 'Проверяю файлы', provider: 'gemini' }, 's1', 'gemini', buffers, sink);
  flushStreamBuffer('s1', 'gemini', buffers, sink);
  assert.deepEqual(events, ['update:s1:Проверяю файлы', 'finalize:s1']);
  // Pending flush timer was cancelled so nothing fires later after the tool card.
  timers.fireAll();
  assert.deepEqual(events, ['update:s1:Проверяю файлы', 'finalize:s1']);
});

test('shouldSkipDuplicateSubscribe coalesces back-to-back reconnect subscribes while allowing forced or changed ones', () => {
  const history = new Map();
  assert.equal(shouldSkipDuplicateSubscribe(history, 's1', 208, 'run-1', { force: true, now: 1000 }), false);
  assert.equal(shouldSkipDuplicateSubscribe(history, 's1', 208, 'run-1', { now: 1114 }), true);
  assert.equal(shouldSkipDuplicateSubscribe(history, 's1', 258, 'run-1', { now: 1200 }), false);
  assert.equal(shouldSkipDuplicateSubscribe(history, 's1', 258, 'run-1', { now: 3000 }), false);
  assert.equal(shouldSkipDuplicateSubscribe(history, 's1', 258, 'run-1', { force: true, now: 3100 }), false);
});

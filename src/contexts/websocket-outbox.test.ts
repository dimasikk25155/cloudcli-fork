import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isChatSendPayload,
  ReliableChatSendTracker,
  WebSocketOutbox,
  type ReliableChatSendFrame,
} from './websocket-outbox.js';

test('a frame queued while the socket was down is replayed on flush', () => {
  const outbox = new WebSocketOutbox();
  const sent: unknown[] = [];

  // The regression: attaching a photo on mobile backgrounds the page, the
  // socket dies, and this chat.send used to be dropped silently.
  outbox.push({ type: 'chat.send', content: 'смотри фото' }, 1_000);
  outbox.flush((frame) => sent.push(frame), 2_000);

  assert.deepEqual(sent, [{ type: 'chat.send', content: 'смотри фото' }]);
  assert.equal(outbox.size, 0);
});

test('frames replay in the order they were composed', () => {
  const outbox = new WebSocketOutbox();
  const sent: unknown[] = [];

  outbox.push('first', 1_000);
  outbox.push('second', 1_100);
  outbox.flush((frame) => sent.push(frame), 1_200);

  assert.deepEqual(sent, ['first', 'second']);
});

test('a frame older than the TTL is dropped instead of fired late', () => {
  const outbox = new WebSocketOutbox(60_000);
  const sent: unknown[] = [];

  outbox.push('stale', 0);
  outbox.push('fresh', 60_000);
  outbox.flush((frame) => sent.push(frame), 61_000);

  assert.deepEqual(sent, ['fresh']);
});

test('flushing twice does not send the same frame again', () => {
  const outbox = new WebSocketOutbox();
  const sent: unknown[] = [];

  outbox.push('once', 1_000);
  outbox.flush((frame) => sent.push(frame), 1_100);
  outbox.flush((frame) => sent.push(frame), 1_200);

  assert.deepEqual(sent, ['once']);
});

test('ReliableChatSendTracker keeps unacknowledged chat.send across half-open socket and replays on reconnect', () => {
  const tracker = new ReliableChatSendTracker(300_000, 5_000);
  const frame: ReliableChatSendFrame = {
    type: 'chat.send',
    sessionId: 'sess-1',
    clientMessageId: 'cs_1',
    content: 'Сколько лидов было?',
  };
  assert.equal(isChatSendPayload(frame), true);

  tracker.track(frame, true, 1_000);
  assert.equal(tracker.hasPendingForSession('sess-1', 2_000), true);
  assert.equal(tracker.hasTimedOutSend(5_000), false);
  assert.equal(tracker.hasTimedOutSend(6_000), true);

  const replayed: ReliableChatSendFrame[] = [];
  const count = tracker.replay((f) => replayed.push(f), 6_100);
  assert.equal(count, 1);
  assert.deepEqual(replayed, [frame]);
  assert.equal(tracker.hasTimedOutSend(7_000), false);

  assert.equal(tracker.ack('cs_1'), true);
  assert.equal(tracker.size, 0);
  assert.equal(tracker.hasPendingForSession('sess-1', 7_000), false);
});

test('ReliableChatSendTracker ackSession clears older-server fallback and expires stale sends', () => {
  const tracker = new ReliableChatSendTracker(10_000, 5_000);
  tracker.track({ type: 'chat.send', sessionId: 's1', clientMessageId: 'cs_a', content: 'A' }, false, 1_000);
  tracker.track({ type: 'chat.send', sessionId: 's2', clientMessageId: 'cs_b', content: 'B' }, false, 1_000);

  assert.equal(tracker.ackSession('s1'), 1);
  assert.equal(tracker.hasPendingForSession('s1', 2_000), false);
  assert.equal(tracker.hasPendingForSession('s2', 2_000), true);

  // Past TTL: automatically dropped on replay.
  const replayed: ReliableChatSendFrame[] = [];
  assert.equal(tracker.replay((f) => replayed.push(f), 20_000), 0);
  assert.equal(tracker.size, 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OPEN_PROJECT_SESSIONS_EVENT,
  onProjectSessionsRequest,
  readProjectSessionsRequest,
  requestProjectSessions,
} from './openProjectSessions.js';

test('reads the project id and ignores malformed events', () => {
  const event = (detail: unknown) => ({ detail }) as unknown as Event;
  assert.equal(readProjectSessionsRequest(event({ projectId: 'p1' })), 'p1');
  assert.equal(readProjectSessionsRequest(event({ projectId: '' })), null);
  assert.equal(readProjectSessionsRequest(event({ projectId: 7 })), null);
  assert.equal(readProjectSessionsRequest(event(null)), null);
  assert.equal(readProjectSessionsRequest(event('p1')), null);
});

test('a request reaches the listener until it unsubscribes', () => {
  const target = new EventTarget();
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = target;
  try {
    const seen: string[] = [];
    const off = onProjectSessionsRequest((id) => seen.push(id));
    requestProjectSessions('p1');
    target.dispatchEvent(new CustomEvent(OPEN_PROJECT_SESSIONS_EVENT, { detail: {} }));
    off();
    requestProjectSessions('p2');
    assert.deepEqual(seen, ['p1']);
  } finally {
    (globalThis as { window?: unknown }).window = previous;
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { exceededTouchCancelDistance, findTrackedTouch } from './useSessionReorderDrag';

test('findTrackedTouch находит нужный палец по identifier среди нескольких касаний', () => {
  const list = [
    { identifier: 2, clientX: 10, clientY: 20 },
    { identifier: 7, clientX: 50, clientY: 80 },
  ];
  assert.deepEqual(findTrackedTouch(list, 7), { identifier: 7, clientX: 50, clientY: 80 });
  assert.equal(findTrackedTouch(list, 99), null);
  assert.equal(findTrackedTouch(null, 2), null);
});

test('exceededTouchCancelDistance терпит мелкое дрожание пальца и отменяет удержание при свайпе', () => {
  assert.equal(exceededTouchCancelDistance(100, 200, 103, 204), false);
  assert.equal(exceededTouchCancelDistance(100, 200, 100, 212), false);
  assert.equal(exceededTouchCancelDistance(100, 200, 100, 213), true);
  assert.equal(exceededTouchCancelDistance(100, 200, 113, 200), true);
  assert.equal(exceededTouchCancelDistance(100, 200, 109, 209), true);
});

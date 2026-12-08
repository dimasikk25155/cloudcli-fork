import assert from 'node:assert/strict';
import test from 'node:test';

import { filterUsageHistoryForPaths } from '../usage.js';

// A teammate's usage history lists only their projects' sessions, with totals
// counted from those: the full history carries Dima's chat titles everywhere.
test('usage history keeps only sessions inside the granted project paths', () => {
  const days = [
    { day: '2026-12-07', tokens: 300, costUsd: 3, sessions: [
      { projectPath: '/u/A/sergey', title: 'site', tokens: 100, costUsd: 1 },
      { projectPath: '/u/A/sergey/site', title: 'sub', tokens: 50, costUsd: null },
      { projectPath: '/u/A/secret', title: 'Дима', tokens: 150, costUsd: 2 },
      { projectPath: null, title: 'нет пути', tokens: 1, costUsd: 0 },
    ] },
    { day: '2026-12-06', tokens: 10, costUsd: 1, sessions: [{ projectPath: '/u/A/sergey-other', title: 'x', tokens: 10, costUsd: 1 }] },
  ];
  const out = filterUsageHistoryForPaths(days, ['/u/A/sergey']);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].sessions.map((s) => s.title), ['site', 'sub']);
  assert.equal(out[0].tokens, 150);
  assert.equal(out[0].costUsd, 1);
  assert.deepEqual(filterUsageHistoryForPaths(days, []), []);
});

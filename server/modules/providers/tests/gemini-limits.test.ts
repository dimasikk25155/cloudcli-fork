import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGeminiUsageReader,
  extractJsonObject,
  parseGeminiLimits,
  readGeminiLimits,
} from '../list/gemini/gemini-limits.js';

const SAMPLE_AGY_JSON = {
  conversation_id: '',
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.958483099937439,
              reset_time: '2026-12-17T11:29:25Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.9239323735237122,
              reset_time: '2026-12-10T16:29:25Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 1,
              reset_time: '2026-12-17T09:58:07Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.65,
              reset_time: '2026-12-10T14:58:07Z',
            },
          ],
        },
      ],
    },
  },
};

test('parseGeminiLimits converts remaining_fraction to utilization and separates Gemini vs 3p pools', () => {
  const fixedNow = () => Date.parse('2026-12-10T12:20:00Z');
  const snapshot = parseGeminiLimits(SAMPLE_AGY_JSON, fixedNow);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.fiveHour, {
    utilization: 7.6,
    remainingPct: 92.4,
    resetsAt: '2026-12-10T16:29:25.000Z',
  });
  assert.deepEqual(snapshot.sevenDay, {
    utilization: 4.2,
    remainingPct: 95.8,
    resetsAt: '2026-12-17T11:29:25.000Z',
  });
  assert.deepEqual(snapshot.pools.thirdParty?.fiveHour, {
    utilization: 35,
    remainingPct: 65,
    resetsAt: '2026-12-10T14:58:07.000Z',
  });
  assert.deepEqual(snapshot.pools.thirdParty?.sevenDay, {
    utilization: 0,
    remainingPct: 100,
    resetsAt: '2026-12-17T09:58:07.000Z',
  });
  assert.equal(snapshot.fetchedAt, '2026-12-10T12:20:00.000Z');
});

test('parseGeminiLimits handles malformed payloads and clamps out-of-range fractions', () => {
  assert.equal(parseGeminiLimits(null), null);
  assert.equal(parseGeminiLimits({ command: { data: { groups: [] } } }), null);
  const clamped = parseGeminiLimits({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', window: '5h', remaining_fraction: -0.2, reset_time: 'not-a-date' },
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 1.5, reset_time: null },
            ],
          },
        ],
      },
    },
  });
  assert.equal(clamped?.fiveHour?.utilization, 100);
  assert.equal(clamped?.fiveHour?.remainingPct, 0);
  assert.equal(clamped?.fiveHour?.resetsAt, null);
  assert.equal(clamped?.sevenDay?.utilization, 0);
  assert.equal(clamped?.sevenDay?.remainingPct, 100);
});

test('extractJsonObject tolerates leading spinner noise before the JSON payload', () => {
  const parsed = extractJsonObject('Fetching usage...\n{"status":"SUCCESS","ok":true}\n');
  assert.deepEqual(parsed, { status: 'SUCCESS', ok: true });
  assert.equal(extractJsonObject('no json here'), null);
});

test('createGeminiUsageReader coalesces reads, caches for 60s, honors force cooldown, and keeps brief stale fallback on transient errors', async () => {
  let calls = 0;
  let nowMs = 10_000;
  const reader = createGeminiUsageReader(async () => {
    calls += 1;
    if (calls === 2 || calls === 3) throw new Error('agy offline');
    return readGeminiLimits(async () => SAMPLE_AGY_JSON, () => nowMs);
  }, () => nowMs);

  const [a, b] = await Promise.all([reader(), reader()]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.equal(a?.fiveHour?.utilization, 7.6);

  // Within 60s TTL — still cached.
  nowMs += 3_000;
  await reader();
  assert.equal(calls, 1);

  // Force refresh within 5s cooldown — still cached.
  await reader({ force: true });
  assert.equal(calls, 1);

  // Force refresh after 5s cooldown — read fails, keeps fresh fallback snapshot.
  nowMs += 3_000;
  const fallback = await reader({ force: true });
  assert.equal(calls, 2);
  assert.equal(fallback?.fiveHour?.utilization, 7.6);

  // Past stale fallback window (> 5 min) and error retry cooldown (> 15s) — returns null.
  nowMs += 6 * 60_000;
  assert.equal(await reader(), null);
  assert.equal(calls, 3);

  // After 15s error retry window — recovers without waiting a full 60s.
  nowMs += 15_001;
  const recovered = await reader();
  assert.equal(calls, 4);
  assert.equal(recovered?.sevenDay?.utilization, 4.2);
});

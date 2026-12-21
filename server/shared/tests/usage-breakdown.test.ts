import assert from 'node:assert/strict';
import test from 'node:test';

import type { GeminiUsageSnapshot } from '@/modules/providers/list/gemini/gemini-limits.js';
import {
  buildUsageBreakdownFromRows,
  classifyAntigravityPool,
  type AuditUsageRawRow,
} from '@/shared/usage-breakdown.js';

const MILLION = 1_000_000;

function makeRow(overrides: Partial<AuditUsageRawRow>): AuditUsageRawRow {
  return {
    ts: '2026-12-21T08:00:00.000Z',
    dayMsk: '2026-12-21',
    userId: 1,
    username: 'fakedr722',
    userRole: 'admin',
    projectPath: '/Users/dimasik/Antigravity Project/claude agent',
    sessionId: 'sess-1',
    provider: 'gemini',
    model: 'gemini-4-neon',
    tokensIn: MILLION, // $3 on Neon
    tokensOut: 0,
    cacheRead: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    costMicroUsd: 0,
    ...overrides,
  };
}

const SAMPLE_USAGE: GeminiUsageSnapshot = {
  fiveHour: { utilization: 86, remainingPct: 14, resetsAt: '2026-12-21T10:00:00.000Z' },
  sevenDay: { utilization: 60, remainingPct: 40, resetsAt: '2026-12-24T12:00:00.000Z' },
  pools: {
    gemini: {
      name: 'Gemini Models',
      fiveHour: { utilization: 86, remainingPct: 14, resetsAt: '2026-12-21T10:00:00.000Z' },
      sevenDay: { utilization: 60, remainingPct: 40, resetsAt: '2026-12-24T12:00:00.000Z' },
    },
    thirdParty: {
      name: 'Claude and GPT models',
      fiveHour: { utilization: 0, remainingPct: 100, resetsAt: null },
      sevenDay: { utilization: 20, remainingPct: 80, resetsAt: '2026-12-24T18:00:00.000Z' },
    },
  },
  fetchedAt: '2026-12-21T09:00:00.000Z',
};

test('classifyAntigravityPool splits Gemini Models from 3p Claude/GPT and ignores other providers', () => {
  assert.equal(classifyAntigravityPool('gemini', 'gemini-4-neon'), 'gemini');
  assert.equal(classifyAntigravityPool('gemini', 'gemini-pro-orchestrator'), 'gemini');
  assert.equal(classifyAntigravityPool('gemini', 'claude-opus-5-5'), 'thirdParty');
  assert.equal(classifyAntigravityPool('gemini', 'gpt-5'), 'thirdParty');
  assert.equal(classifyAntigravityPool('grok', 'grok-4.7'), null);
  assert.equal(classifyAntigravityPool('claude', 'claude-opus-5-5'), null);
});

test('buildUsageBreakdownFromRows calibrates weekly limit % across user -> project -> session', () => {
  // Active Gemini weekly window starts 2026-12-17T12:00:00Z.
  // Inside window:
  //   Dima:   sess-a (claude agent) = 10M Neon in ($30) + sess-b (tiktok ads) = 5M Carbon in ($20) -> $50
  //   Volk:   sess-c (million-dollar-idea) = 10M Neon in ($30) -> $30
  //   Old row before window (12-16): must be excluded from `week` calibration and display.
  // Total in weekly window = $80 == 60% of Gemini weekly limit -> 1% = $1.3333, 100% ≈ $133.
  // Expected weeklyLimitPct: Dima = 37.5%, Volk = 22.5% (sum = 60.0%).
  const rows: AuditUsageRawRow[] = [
    makeRow({
      ts: '2026-12-16T10:00:00.000Z',
      dayMsk: '2026-12-16',
      sessionId: 'old-sess',
      tokensIn: 50 * MILLION,
    }),
    makeRow({
      ts: '2026-12-19T10:00:00.000Z',
      dayMsk: '2026-12-19',
      sessionId: 'sess-a',
      projectPath: '/u/claude agent',
      model: 'gemini-4-neon',
      tokensIn: 10 * MILLION,
    }),
    makeRow({
      ts: '2026-12-21T07:00:00.000Z',
      dayMsk: '2026-12-21',
      sessionId: 'sess-b',
      projectPath: '/u/tiktok ads',
      model: 'gemini-4-carbon',
      tokensIn: 5 * MILLION,
    }),
    makeRow({
      ts: '2026-12-20T12:00:00.000Z',
      dayMsk: '2026-12-20',
      userId: 4,
      username: 'volkodav',
      userRole: 'user',
      sessionId: 'sess-c',
      projectPath: '/u/million-dollar-idea',
      model: 'gemini-4-neon',
      tokensIn: 10 * MILLION,
    }),
  ];

  const titles = new Map([
    ['sess-a', 'Пульт и аналитика'],
    ['sess-b', 'Креативы TikTok'],
    ['sess-c', 'Идея на миллион'],
  ]);

  const result = buildUsageBreakdownFromRows({
    range: 'week',
    allRows: rows,
    sessionTitles: titles,
    geminiUsage: SAMPLE_USAGE,
    now: new Date('2026-12-21T09:00:00.000Z'),
  });

  assert.equal(result.totals.costUsd, 80);
  assert.equal(result.totals.weeklyLimitPct, 60);
  assert.equal(result.limits.gemini?.estimatedWeeklyBudgetUsd, 133);
  assert.equal(result.users.length, 2);

  const [dima, volk] = result.users;
  assert.equal(dima.username, 'fakedr722');
  assert.equal(dima.costUsd, 50);
  assert.equal(dima.sharePct, 62.5);
  assert.equal(dima.weeklyLimitPct, 37.5);
  assert.equal(dima.projects.length, 2);
  assert.equal(dima.projects[0].project, 'claude agent');
  assert.equal(dima.projects[0].weeklyLimitPct, 22.5);
  assert.equal(dima.projects[0].sessions[0].title, 'Пульт и аналитика');
  assert.equal(dima.projects[1].project, 'tiktok ads');
  assert.equal(dima.projects[1].weeklyLimitPct, 15);

  assert.equal(volk.username, 'volkodav');
  assert.equal(volk.costUsd, 30);
  assert.equal(volk.sharePct, 37.5);
  assert.equal(volk.weeklyLimitPct, 22.5);
  assert.equal(volk.projects[0].sessions[0].title, 'Идея на миллион');
});

test('today range uses weekly pool calibration so today shows its honest share of the weekly limit', () => {
  const rows: AuditUsageRawRow[] = [
    // Yesterday inside weekly window: $60
    makeRow({
      ts: '2026-12-20T10:00:00.000Z',
      dayMsk: '2026-12-20',
      sessionId: 'sess-y',
      tokensIn: 20 * MILLION,
    }),
    // Today (2026-12-21 MSK): $20
    makeRow({
      ts: '2026-12-21T07:00:00.000Z',
      dayMsk: '2026-12-21',
      sessionId: 'sess-t',
      tokensIn: 5 * MILLION,
      model: 'gemini-4-carbon',
    }),
  ];

  const today = buildUsageBreakdownFromRows({
    range: 'today',
    allRows: rows,
    geminiUsage: SAMPLE_USAGE,
    now: new Date('2026-12-21T09:00:00.000Z'),
  });

  // Week total = $80 = 60% limit -> Today's $20 = 15% of weekly limit.
  assert.equal(today.totals.costUsd, 20);
  assert.equal(today.totals.weeklyLimitPct, 15);
  assert.equal(today.users.length, 1);
  assert.equal(today.users[0].sharePct, 100);
  assert.equal(today.users[0].weeklyLimitPct, 15);
});

test('teammate visibility filter hides other users while keeping shared pool calibration accurate', () => {
  const rows: AuditUsageRawRow[] = [
    makeRow({ userId: 1, username: 'fakedr722', projectPath: '/u/secret', tokensIn: 20 * MILLION }), // $60
    makeRow({ userId: 4, username: 'volkodav', userRole: 'user', projectPath: '/u/mdi', tokensIn: 10 * MILLION }), // $30
  ];

  // Shared pool = $90 == 60% weekly limit -> Volk's $30 == 20% of weekly limit.
  const out = buildUsageBreakdownFromRows({
    range: 'week',
    allRows: rows,
    filterRow: (r) => r.userId === 4 && r.projectPath === '/u/mdi',
    geminiUsage: SAMPLE_USAGE,
    now: new Date('2026-12-21T09:00:00.000Z'),
  });

  assert.equal(out.users.length, 1);
  assert.equal(out.users[0].username, 'volkodav');
  assert.equal(out.users[0].weeklyLimitPct, 20);
  assert.equal(out.users[0].costUsd, 30);
});

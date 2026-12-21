import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { UsageBreakdownView } from './UsageBreakdownSection';
import type { UsageBreakdownData } from '../../../../utils/usageBreakdown';

const SAMPLE_DATA: UsageBreakdownData = {
  range: 'week',
  window: {
    label: 'Текущая неделя лимита',
    fromIso: '2026-12-17T11:29:25.000Z',
    toIso: '2026-12-21T09:00:00.000Z',
    resetsAt: '2026-12-24T11:29:25.000Z',
  },
  limits: {
    gemini: {
      weeklyUsedPct: 61.3,
      weeklyRemainingPct: 38.7,
      fiveHourUsedPct: 85.6,
      fiveHourRemainingPct: 14.4,
      weeklyResetsAt: '2026-12-24T11:29:25.000Z',
      fiveHourResetsAt: '2026-12-21T10:00:14.000Z',
      estimatedWeeklyBudgetUsd: 470,
    },
    thirdParty: {
      weeklyUsedPct: 14.4,
      weeklyRemainingPct: 85.6,
      fiveHourUsedPct: 0,
      fiveHourRemainingPct: 100,
      weeklyResetsAt: '2026-12-24T19:12:31.000Z',
      fiveHourResetsAt: null,
      estimatedWeeklyBudgetUsd: null,
    },
  },
  totals: {
    runs: 206,
    tokens: 1_200_000_000,
    inputTokens: 70_000_000,
    outputTokens: 8_000_000,
    cacheReadTokens: 1_122_000_000,
    costUsd: 288,
    priced: true,
    weeklyLimitPct: 61.3,
    thirdPartyLimitPct: null,
  },
  users: [
    {
      userId: 1,
      username: 'fakedr722',
      isAdmin: true,
      runs: 150,
      tokens: 1_040_000_000,
      inputTokens: 60_000_000,
      outputTokens: 7_000_000,
      cacheReadTokens: 973_000_000,
      costUsd: 246.02,
      priced: true,
      sharePct: 85.4,
      weeklyLimitPct: 52.4,
      thirdPartyLimitPct: null,
      projects: [
        {
          project: 'claude agent',
          projectPath: '/Users/dimasik/Antigravity Project/claude agent',
          runs: 100,
          tokens: 700_000_000,
          outputTokens: 5_000_000,
          costUsd: 160.5,
          priced: true,
          sharePct: 55.7,
          weeklyLimitPct: 34.2,
          thirdPartyLimitPct: null,
          sessions: [
            {
              sessionId: 'sess-3d',
              title: '3d анимации',
              model: 'gemini-4-neon',
              provider: 'gemini',
              runs: 9,
              tokens: 31_700_000,
              outputTokens: 160_000,
              costUsd: 11.4,
              priced: true,
              sharePct: 4.0,
              weeklyLimitPct: 2.4,
              thirdPartyLimitPct: null,
              lastActivity: '2026-12-21T08:40:00.000Z',
            },
          ],
        },
      ],
    },
    {
      userId: 4,
      username: 'volkodav',
      isAdmin: false,
      runs: 56,
      tokens: 160_000_000,
      inputTokens: 10_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 149_000_000,
      costUsd: 40.23,
      priced: true,
      sharePct: 14.0,
      weeklyLimitPct: 8.6,
      thirdPartyLimitPct: null,
      projects: [],
    },
  ],
};

test('UsageBreakdownView renders users, pool meters, weekly limit %, USD, and drills down when expanded', () => {
  const collapsed = renderToStaticMarkup(
    React.createElement(UsageBreakdownView, {
      data: SAMPLE_DATA,
      range: 'week',
      loading: false,
      error: null,
      expandedUsers: new Set<string>(),
      expandedProjects: new Set<string>(),
      onRangeChange: () => {},
      onRefresh: () => {},
      onToggleUser: () => {},
      onToggleProject: () => {},
    }),
  );

  assert.match(collapsed, /fakedr722/);
  assert.match(collapsed, /volkodav/);
  assert.match(collapsed, /52\.4%/);
  assert.match(collapsed, /8\.6%/);
  assert.match(collapsed, /\$246/);
  assert.match(collapsed, /\$40\.23/);
  assert.match(collapsed, /Gemini Models/);
  assert.match(collapsed, /Claude \/ GPT 5\.5/);
  assert.doesNotMatch(collapsed, /3d анимации/);

  const expanded = renderToStaticMarkup(
    React.createElement(UsageBreakdownView, {
      data: SAMPLE_DATA,
      range: 'week',
      loading: false,
      error: null,
      expandedUsers: new Set(['u:1']),
      expandedProjects: new Set(['u:1::/Users/dimasik/Antigravity Project/claude agent']),
      onRangeChange: () => {},
      onRefresh: () => {},
      onToggleUser: () => {},
      onToggleProject: () => {},
    }),
  );

  assert.match(expanded, /claude agent/);
  assert.match(expanded, /34\.2%/);
  assert.match(expanded, /3d анимации/);
  assert.match(expanded, /2\.4%/);
  assert.match(expanded, /\$11\.40/);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { selectGeminiLimitPool, type GeminiUsageLimits } from '../../../../utils/geminiUsageLimits';

import GeminiUsageLimitsBadge, { GeminiLimitsContent } from './GeminiUsageLimitsBadge';
import UsageLimitsBadge from './UsageLimitsBadge';

const SAMPLE_USAGE: GeminiUsageLimits = {
  fiveHour: { utilization: 7.6, remainingPct: 92.4, resetsAt: '2026-12-10T16:29:25.000Z' },
  sevenDay: { utilization: 4.2, remainingPct: 95.8, resetsAt: '2026-12-17T11:29:25.000Z' },
  pools: {
    gemini: {
      name: 'Gemini Models',
      fiveHour: { utilization: 7.6, remainingPct: 92.4, resetsAt: '2026-12-10T16:29:25.000Z' },
      sevenDay: { utilization: 4.2, remainingPct: 95.8, resetsAt: '2026-12-17T11:29:25.000Z' },
    },
    thirdParty: {
      name: 'Claude and GPT models',
      fiveHour: { utilization: 25, remainingPct: 75, resetsAt: '2026-12-10T14:58:07.000Z' },
      sevenDay: { utilization: 10, remainingPct: 90, resetsAt: '2026-12-17T09:58:07.000Z' },
    },
  },
  fetchedAt: '2026-12-10T12:20:00.000Z',
};

test('Gemini/Antigravity badge routes separately and never links to claude.ai even for 3p Claude models', () => {
  for (const props of [
    { provider: 'gemini', model: 'gemini-4-neon' },
    { provider: 'gemini', model: 'claude-opus-5-5' },
    { model: 'gemini-4-hydrogen' },
  ]) {
    const html = renderToStaticMarkup(React.createElement(UsageLimitsBadge, props));
    assert.match(html, /Лимиты Antigravity/);
    assert.match(html, />5ч /);
    assert.match(html, />7д /);
    assert.doesNotMatch(html, /claude\.ai|chatgpt\.com|grok\.com/);
  }
});

test('GeminiLimitsContent shows 5h and 7d utilization, remaining %, Moscow reset, and switches pools by model', () => {
  const geminiHtml = renderToStaticMarkup(
    React.createElement(GeminiLimitsContent, { usage: SAMPLE_USAGE, model: 'gemini-4-neon' }),
  );
  assert.match(geminiHtml, /Модели Gemini/);
  assert.match(geminiHtml, /8% \(ост\. 92%\)/);
  assert.match(geminiHtml, /4% \(ост\. 96%\)/);
  assert.match(geminiHtml, /19:29 МСК/);
  assert.match(geminiHtml, /Claude и GPT в Antigravity/);
  assert.match(geminiHtml, /25% · 10%/);

  const thirdPartyHtml = renderToStaticMarkup(
    React.createElement(GeminiLimitsContent, { usage: SAMPLE_USAGE, model: 'claude-opus-5-5' }),
  );
  assert.match(thirdPartyHtml, /25% \(ост\. 75%\)/);
  assert.match(thirdPartyHtml, /10% \(ост\. 90%\)/);
  assert.match(thirdPartyHtml, /17:58 МСК/);

  const missingHtml = renderToStaticMarkup(
    React.createElement(GeminiLimitsContent, { usage: null, model: 'gemini-4-neon' }),
  );
  assert.match(missingHtml, /недоступны/);
  assert.doesNotMatch(missingHtml, /0%/);
});

test('selectGeminiLimitPool picks thirdParty pool for Claude/GPT models and Gemini pool otherwise', () => {
  assert.equal(selectGeminiLimitPool(SAMPLE_USAGE, 'gemini-4-neon').active?.name, 'Gemini Models');
  assert.equal(selectGeminiLimitPool(SAMPLE_USAGE, 'claude-sonnet-5-5').active?.name, 'Claude and GPT models');
  assert.equal(selectGeminiLimitPool(SAMPLE_USAGE, 'claude-sonnet-5-5').secondary?.name, 'Gemini Models');
  assert.equal(selectGeminiLimitPool(SAMPLE_USAGE, 'gemini-pro-orchestrator-opus-helium').active?.name, 'Claude and GPT models');
  assert.equal(selectGeminiLimitPool(SAMPLE_USAGE, 'gemini-pro-orchestrator-opus-helium').secondary?.name, 'Gemini Models');
});

test('GeminiUsageLimitsBadge renders compact composer-meter chip with 5ч and 7д', () => {
  const html = renderToStaticMarkup(React.createElement(GeminiUsageLimitsBadge, { model: 'gemini-4-neon' }));
  assert.match(html, /class="[^"]*\bcomposer-meter\b[^"]*"/);
  assert.match(html, />5ч[^<]*</);
  assert.match(html, />7д[^<]*</);
});

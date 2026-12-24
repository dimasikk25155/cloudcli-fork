import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GEMINI_FALLBACK_MODELS,
  GeminiProviderModels,
  buildGeminiCatalog,
  parseAgyModelsListing,
} from '../list/gemini/gemini-models.provider.js';

const LISTING = [
  'Fetching available models...',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
  'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
].join('\n');

test('agy models listing drops the fetching banner and keeps id plus label', () => {
  assert.deepEqual(parseAgyModelsListing(LISTING).map((row) => row.id), [
    'gemini-4-hydrogen-high',
    'gemini-4-hydrogen-xhigh',
    'gemini-4-hydrogen-medium',
    'gemini-4-hydrogen-low',
  ]);
});

test('the four Gemini 4 efforts are one menu row, default high', () => {
  const catalog = buildGeminiCatalog(parseAgyModelsListing(LISTING));
  assert.equal(catalog.OPTIONS.length, 1);
  assert.equal(catalog.DEFAULT, 'gemini-4-hydrogen');
  assert.equal(catalog.OPTIONS[0]?.value, 'gemini-4-hydrogen');
  assert.equal(catalog.OPTIONS[0]?.label, 'Gemini 4 Hydrogen');
  assert.equal(catalog.OPTIONS[0]?.contextWindow, 1_000_000);
  assert.equal(catalog.OPTIONS[0]?.effort?.default, 'high');
  assert.deepEqual(
    catalog.OPTIONS[0]?.effort?.values.map((level) => level.value),
    ['low', 'medium', 'high', 'xhigh'],
  );
});

test('a Pro listing collapses each family and keeps orchestrators', () => {
  const catalog = buildGeminiCatalog(parseAgyModelsListing([
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
    'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)',
    'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
    'gemini-4-carbon-high\tGemini 4 Carbon (High)',
    'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
    'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
    'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
    'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'gemini-pro-orchestrator\tOrchestrator (Carbon)',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
    'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)',
    'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)',
  ].join('\n')));
  assert.deepEqual(catalog.OPTIONS.map((option) => [option.value, option.label]), [
    ['gemini-4-neon', 'Gemini 4 Neon'],
    ['gemini-4-carbon', 'Gemini 4 Carbon'],
    ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
    ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
    ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
    ['gemini-pro-orchestrator-opus-neon', 'Orchestrator (Opus → Neon)'],
    ['claude-opus-5-5', 'Claude Opus 5.5'],
    ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
  ]);
  assert.equal(catalog.DEFAULT, 'gemini-4-neon');
  assert.equal(catalog.OPTIONS[0]?.contextWindow, 1_000_000);
  assert.equal(catalog.OPTIONS[5]?.contextWindow, 1_000_000);
  assert.equal(catalog.OPTIONS[5]?.effort?.default, 'medium');
  assert.equal(catalog.OPTIONS[6]?.contextWindow, 1_000_000);
  assert.deepEqual(catalog.OPTIONS[0]?.effort?.values.map((level) => level.value), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(catalog.OPTIONS[1]?.effort?.values.map((level) => level.value), ['low', 'medium', 'high']);
});

test('Opus Orchestrator presets include Helium and Neon and auto-pick Opus 5.6 when available', () => {
  const catalog = buildGeminiCatalog(parseAgyModelsListing([
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-neon-medium\tGemini Neon (Medium)',
    'gemini-helium-high\tGemini Helium (High)',
    'gemini-helium-medium\tGemini Helium (Medium)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'gemini-pro-orchestrator\tOrchestrator (Carbon)',
    'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'claude-opus-5-6-low\tClaude Opus 5.6 (Low)',
    'claude-opus-5-6-medium\tClaude Opus 5.6 (Medium)',
    'claude-opus-5-6-high\tClaude Opus 5.6 (High)',
  ].join('\n')));

  const opusHelium = catalog.OPTIONS.find((o) => o.value === 'gemini-pro-orchestrator-opus-helium');
  const opusNeon = catalog.OPTIONS.find((o) => o.value === 'gemini-pro-orchestrator-opus-neon');
  assert.ok(opusHelium);
  assert.ok(opusNeon);
  assert.equal(opusHelium.label, 'Orchestrator (Opus → Helium)');
  assert.equal(opusNeon.label, 'Orchestrator (Opus → Neon)');
  assert.match(opusHelium.description ?? '', /Opus 5\.6/);
  assert.equal(opusHelium.effort?.default, 'medium');
  assert.deepEqual(opusHelium.effort?.values.map((v) => v.value), ['low', 'medium', 'high']);
  assert.equal(opusHelium.contextWindow, 1_000_000);
});

test('another family from agy models stays its own row under the same catalog', () => {
  const catalog = buildGeminiCatalog(parseAgyModelsListing([
    LISTING,
    'claude-opus-4-6\tClaude Opus 4.6',
  ].join('\n')));
  assert.deepEqual(catalog.OPTIONS.map((option) => option.value), [
    'gemini-4-hydrogen',
    'claude-opus-4-6',
  ]);
  assert.equal(catalog.OPTIONS[1]?.label, 'Claude Opus 4.6');
  assert.equal(catalog.OPTIONS[1]?.effort, undefined);
  assert.equal(catalog.DEFAULT, 'gemini-4-hydrogen');
});

test('a lone id that happens to end in -high is not collapsed', () => {
  const catalog = buildGeminiCatalog([
    { id: 'custom-high', label: 'Custom High' },
  ]);
  assert.equal(catalog.OPTIONS.length, 1);
  assert.equal(catalog.OPTIONS[0]?.value, 'custom-high');
  assert.equal(catalog.OPTIONS[0]?.effort, undefined);
});

test('an empty or failed listing keeps the single Gemini 4 Neon fallback', async () => {
  assert.equal(buildGeminiCatalog([]).OPTIONS.length, 1);
  assert.equal(GEMINI_FALLBACK_MODELS.OPTIONS.length, 1);
  const provider = new GeminiProviderModels(async () => {
    throw new Error('agy missing');
  });
  const catalog = await provider.getSupportedModels();
  assert.equal(catalog.OPTIONS.length, 1);
  assert.equal(catalog.DEFAULT, 'gemini-4-neon');
  assert.equal(catalog.OPTIONS[0]?.value, 'gemini-4-neon');
  assert.equal(catalog.OPTIONS[0]?.label, 'Gemini 4 Neon');
  assert.equal(catalog.OPTIONS[0]?.contextWindow, 1_000_000);
  assert.equal(catalog.OPTIONS[0]?.effort?.default, 'high');
});

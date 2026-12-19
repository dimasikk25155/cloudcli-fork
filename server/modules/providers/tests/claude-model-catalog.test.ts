import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  applyInstalledLocalOllamaModels,
  buildClaudeModelsDefinition,
  readClaudeModelsDefinition,
  CLAUDE_FALLBACK_MODELS,
} from '../list/claude/claude-models.provider.js';

test('Claude curated catalog respects factory badge over saved state and available Sonnet version', () => {
  assert.deepEqual(CLAUDE_FALLBACK_MODELS.OPTIONS.filter((o) => !o.hidden).map((o) => o.label), ['Opus 5.5', 'Sonnet 5', 'Fable 5.2', 'Local · Qwen3.6 35B без цензуры']);
  const result = buildClaudeModelsDefinition({ staleAt: 2000, catalog: {
    config: { models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', thinking: { type: 'effort', effort_options: [
      { id: 'high' }, { id: 'medium', badge: { message: 'Default' } }, { id: 'low' },
    ] } }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', thinking: { effort_options: [{ id: 'high', badge: { message: 'Default' } }] } }] },
    state: { thinking_by_model: { 'opus[1m]': 'high' } },
  } }, 1000)!;
  assert.equal(result.OPTIONS[0].effort?.default, 'medium');
  assert.deepEqual(result.OPTIONS[0].effort?.values.map((o) => o.value), ['low', 'medium', 'high']);
  assert.equal(result.OPTIONS[1].label, 'Sonnet 5.5');
  assert.equal(result.OPTIONS[0].contextWindow, 1000000);
  assert.equal(buildClaudeModelsDefinition({ staleAt: 999, catalog: { config: { models: [] } } }, 1000), null);
});

test('Claude reader refreshes account metadata and rejects expired or corrupt replacements', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-catalog-'));
  const file = path.join(dir, 'test-cc.json');
  try {
    assert.equal(readClaudeModelsDefinition(dir, 1000), CLAUDE_FALLBACK_MODELS);
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: 900, staleAt: 2000, catalog: { config: { models: [
      { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', thinking: { type: 'none' } },
      { id: 'claude-haiku-6', name: 'Haiku 6' },
    ] } } }));
    const fresh = readClaudeModelsDefinition(dir, 1000);
    assert.equal(fresh.OPTIONS[1].label, 'Sonnet 5.5');
    assert.equal(fresh.OPTIONS[1].effort, undefined);
    assert.equal(fresh.OPTIONS[1].contextWindow, undefined);
    assert.equal(fresh.OPTIONS.filter((o) => !o.hidden).length, 4);
    const local = fresh.OPTIONS.find((o) => o.value === 'local-qwen36-35b');
    assert.equal(local?.label, 'Local · Qwen3.6 35B без цензуры', 'a family-less model is not renamed after Haiku');
    assert.equal(local?.effort, undefined);
    fs.writeFileSync(file, '{broken');
    assert.equal(readClaudeModelsDefinition(dir, 1000), fresh);
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: 900, staleAt: 999, catalog: { config: { models: [{ id: 'claude-sonnet-6', name: 'Sonnet 6' }] } } }));
    assert.equal(readClaudeModelsDefinition(dir, 1000), fresh);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('applyInstalledLocalOllamaModels exposes only local models present in Ollama', () => {
  const withTwoInstalled = applyInstalledLocalOllamaModels(
    CLAUDE_FALLBACK_MODELS,
    new Set(['qwen35-agent', 'ornith-agent']),
  );
  const visibleLocal = withTwoInstalled.OPTIONS
    .filter((o) => o.value.startsWith('local-') && !o.hidden)
    .map((o) => o.value);
  assert.deepEqual(visibleLocal, ['local-ornith-9b', 'local-qwen35-9b']);
  assert.equal(withTwoInstalled.OPTIONS.find((o) => o.value === 'local-qwen36-35b')?.hidden, true);
  assert.equal(withTwoInstalled.OPTIONS.find((o) => o.value === 'opus[1m]')?.hidden, undefined);

  const offline = applyInstalledLocalOllamaModels(CLAUDE_FALLBACK_MODELS, null);
  assert.deepEqual(
    offline.OPTIONS.filter((o) => o.value.startsWith('local-') && !o.hidden),
    [],
  );
});

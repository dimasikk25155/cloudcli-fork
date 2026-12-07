import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildGrokArgs } from '../../grok-cli.js';
import { allowedClaudeModel, generationAllowed, providerAllowed, teamLimitsFor } from '@/shared/team-limits.js';
import { jailInstruction } from '@/shared/user-jail.js';

function configFile(content: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo3-team-limits-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(content));
  return file;
}

test('no config: every model and engine, no paid generation, no rules', () => {
  const limits = teamLimitsFor('sergey-s', path.join(os.tmpdir(), 'neo3-no-such-limits.json'));
  assert.equal(limits.claudeModels, null);
  assert.equal(limits.providers, null);
  assert.deepEqual(limits.generation, []);
  assert.equal(limits.rules, null);
  assert.equal(allowedClaudeModel(limits, 'opus[1m]'), 'opus[1m]');
  assert.equal(allowedClaudeModel(limits, undefined), undefined);
  assert.ok(!generationAllowed(limits.generation, 'grok'));
  assert.ok(!generationAllowed(limits.generation, 'kie'));
});

test('layers: project over user over default; pavlodar clips get Grok, not Kie', () => {
  const file = configFile({
    default: { generation: [] },
    users: { Slavik: { generation: ['grok', 'kie'] }, pavlodar: { claudeModels: ['sonnet'] } },
    projects: { '/Users/x/Antigravity Project/pavlodar': { generation: ['grok'], rules: 'Клипы.' }, Tyres: { rules: 'Шины.' } },
  });
  const clips = teamLimitsFor('pavlodar', file, '/Users/x/Antigravity Project/pavlodar');
  assert.ok(generationAllowed(clips.generation, 'grok'));
  assert.ok(!generationAllowed(clips.generation, 'kie'));
  assert.equal(clips.rules, 'Клипы.');
  assert.equal(allowedClaudeModel(clips, 'opus[1m]'), 'sonnet[1m]', 'an explicit family list still applies');
  const shop = teamLimitsFor('pavlodar', file, '/Users/x/Antigravity Project/autoshop');
  assert.deepEqual(shop.generation, []);
  assert.equal(teamLimitsFor('pavlodar', file, '/Users/x/Antigravity Project/Tyres').rules, 'Шины.');
  const slavik = teamLimitsFor('slavik', file, '/Users/x/Antigravity Project/generate');
  assert.ok(generationAllowed(slavik.generation, 'kie'));
  assert.ok(providerAllowed(slavik, 'claude'));
});

test('instruction: closed generation says Dima did not grant it; open names the service', () => {
  const closed = jailInstruction({ root: '/tmp/p' });
  assert.match(closed, /Дима не дал этому пользователю доступ к генерации в этом проекте/);
  assert.match(closed, /всегда отвечай по существу текстом/);
  const grok = jailInstruction({ root: '/tmp/p', generation: ['grok'], spendRules: 'Клипы.' });
  assert.match(grok, /Дима разрешил генерацию в этом доступе: Grok Imagine/);
  assert.match(grok, /включая Kie\.ai/);
  assert.match(grok, /Правила от Димы для этого доступа \(обязательны\): Клипы\./);
});

test('Grok args: teammate without grok generation loses the Imagine tools; with it keeps them', () => {
  const base = { prompt: 'hi', resolvedSessionId: 's1', permissionMode: 'default' };
  const closed = buildGrokArgs({ ...base, jail: { root: '/tmp/p', generation: [] } } as never);
  const at = closed.indexOf('--disallowed-tools');
  assert.ok(at >= 0);
  assert.equal(closed[at + 1], 'image_gen,image_edit,image_to_video,reference_to_video');
  const open = buildGrokArgs({ ...base, jail: { root: '/tmp/p', generation: ['grok'] } } as never);
  assert.ok(!open.includes('--disallowed-tools'));
  const dima = buildGrokArgs({ ...base } as never);
  assert.ok(!dima.includes('--disallowed-tools'));
});

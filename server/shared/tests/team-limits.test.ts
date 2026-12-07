import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { allowedClaudeModel, claudeModelFamily, providerAllowed, teamLimitsFor } from '@/shared/team-limits.js';
import { jailInstruction } from '@/shared/user-jail.js';

function configFile(content: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo3-team-limits-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(content));
  return file;
}

test('no config: teammates get Claude Sonnet/Haiku only, every engine, no rules', () => {
  const limits = teamLimitsFor('sergey-s', path.join(os.tmpdir(), 'neo3-no-such-limits.json'));
  assert.deepEqual(limits.claudeModels, ['sonnet', 'haiku']);
  assert.equal(limits.providers, null);
  assert.equal(limits.rules, null);
  assert.equal(allowedClaudeModel(limits, 'opus[1m]'), 'sonnet[1m]');
  assert.equal(allowedClaudeModel(limits, 'fable'), 'sonnet[1m]');
  assert.equal(allowedClaudeModel(limits, ''), 'sonnet[1m]', 'empty = CLI default Opus → Sonnet');
  assert.equal(allowedClaudeModel(limits, 'kimi-k2'), 'sonnet[1m]', 'paid side routes are not open either');
  assert.equal(allowedClaudeModel(limits, 'sonnet[1m]'), 'sonnet[1m]');
  assert.equal(allowedClaudeModel(limits, 'claude-haiku-5-5'), 'claude-haiku-5-5');
});

test('per-user entry overrides the default field by field, login case-insensitive', () => {
  const file = configFile({
    default: { claudeModels: ['sonnet'] },
    users: { Pavlodar: { providers: ['grok'], rules: 'Только Grok, ≤10 % в сутки.' }, slavik: { claudeModels: ['opus', 'sonnet'] } },
  });
  const pavlodar = teamLimitsFor('pavlodar', file);
  assert.deepEqual(pavlodar.providers, ['grok']);
  assert.ok(providerAllowed(pavlodar, 'grok'));
  assert.ok(!providerAllowed(pavlodar, 'claude'));
  assert.deepEqual(pavlodar.claudeModels, ['sonnet']);
  assert.equal(pavlodar.rules, 'Только Grok, ≤10 % в сутки.');
  const slavik = teamLimitsFor('slavik', file);
  assert.equal(allowedClaudeModel(slavik, 'opus[1m]'), 'opus[1m]');
  assert.equal(claudeModelFamily('claude-opus-5-5'), 'opus');
});

test('jail instruction carries Dima\'s rules and the always-answer-in-text line', () => {
  const text = jailInstruction({ root: '/tmp/p', spendRules: 'Только Grok.' });
  assert.match(text, /Правила трат от Димы для этого доступа \(обязательны\): Только Grok\./);
  assert.match(text, /всегда отвечай по существу текстом/);
  assert.doesNotMatch(jailInstruction({ root: '/tmp/p' }), /Правила трат от Димы/);
});

test('project entry wins over the user: pavlodar is Grok-only in the clips folder, free elsewhere', () => {
  const file = configFile({
    users: { pavlodar: { claudeModels: ['sonnet'] } },
    projects: { '/Users/x/Antigravity Project/pavlodar': { providers: ['grok'], rules: 'Только Grok.' }, Tyres: { rules: 'Шины.' } },
  });
  const clips = teamLimitsFor('pavlodar', file, '/Users/x/Antigravity Project/pavlodar');
  assert.deepEqual(clips.providers, ['grok']);
  assert.equal(clips.rules, 'Только Grok.');
  const other = teamLimitsFor('pavlodar', file, '/Users/x/Antigravity Project/autoshop');
  assert.equal(other.providers, null);
  assert.equal(other.rules, null);
  assert.equal(teamLimitsFor('pavlodar', file, '/Users/x/Antigravity Project/Tyres').rules, 'Шины.');
});

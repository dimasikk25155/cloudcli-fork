import assert from 'node:assert/strict';
import test from 'node:test';

import { changedSwitches, DEFAULT_SWITCHES, enabledSwitches, setRules, toggleSwitch } from './projectSwitchesModel';

const row = (over: Partial<typeof DEFAULT_SWITCHES> = {}) => ({ ...DEFAULT_SWITCHES, ...over });

test('toggleSwitch flips one switch and starts from defaults for an unknown project', () => {
  const draft = toggleSwitch({}, 'p1', 'deploy');
  assert.equal(draft.p1.deploy, true);
  assert.equal(draft.p1.grok, false);
  assert.equal(toggleSwitch(draft, 'p1', 'deploy').p1.deploy, false);
});

test('changedSwitches sends only granted projects that changed', () => {
  const original = { p1: row({ grok: true }), p2: row() };
  let draft = toggleSwitch(original, 'p1', 'kie');
  draft = toggleSwitch(draft, 'p3', 'deploy');
  draft = setRules(draft, 'p2', '  ');
  const changed = changedSwitches(['p1', 'p2'], draft, original);
  assert.deepEqual(Object.keys(changed), ['p1']);
  assert.deepEqual(changed.p1, { deploy: false, grok: true, kie: true, rules: '' });
});

test('changedSwitches trims rules and treats whitespace-only edits as unchanged', () => {
  const original = { p1: row({ rules: 'без Kie' }) };
  assert.deepEqual(changedSwitches(['p1'], setRules(original, 'p1', ' без Kie '), original), {});
  assert.deepEqual(changedSwitches(['p1'], setRules(original, 'p1', ' ≤10 % '), original).p1.rules, '≤10 %');
});

test('enabledSwitches lists on-switches and custom rules', () => {
  assert.deepEqual(enabledSwitches(row()), []);
  assert.deepEqual(enabledSwitches(row({ deploy: true, kie: true, rules: 'x' })), ['deploy', 'kie', 'rules']);
});

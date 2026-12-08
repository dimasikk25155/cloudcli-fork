import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  effectivePermissions,
  parseProjectPermissions,
  teamLimitsFor,
  writeProjectPermissions,
} from '@/shared/team-limits.js';
import { adminSenderNote, deployAllowed, jailInstruction, teammateSenderNote } from '@/shared/user-jail.js';

function tempDir(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo3-team-access-')));
}

function withEnv(t: test.TestContext, values: Record<string, string>): void {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const PROJECT = '/Users/x/Antigravity Project/sergey';
const OTHER = '/Users/x/Antigravity Project/Tyres-7su';

test('switches are the most specific layer: grok/kie add or remove, rules are added', () => {
  const file = path.join(tempDir(), 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    users: { slavik: { generation: ['grok', 'kie'] } },
    projects: { [PROJECT]: { rules: 'Общее правило.' } },
    access: {
      Slavik: { [OTHER]: { kie: false, deploy: true, rules: 'Только 7su.' } },
      'sergey-s': { [PROJECT]: { grok: true, deploy: false } },
    },
  }));
  const slavik = teamLimitsFor('slavik', file, OTHER);
  assert.deepEqual(slavik.generation, ['grok']);
  assert.equal(slavik.deploy, true);
  assert.equal(slavik.rules, 'Только 7su.');

  const sergey = teamLimitsFor('sergey-s', file, PROJECT);
  assert.deepEqual(sergey.generation, ['grok']);
  assert.equal(sergey.deploy, false);
  assert.equal(sergey.rules, 'Общее правило.');

  // Another project of the same user: the switch row does not leak there.
  const elsewhere = teamLimitsFor('sergey-s', file, OTHER);
  assert.deepEqual(elsewhere.generation, []);
  assert.equal(elsewhere.deploy, null);
});

test('effectivePermissions: untouched deploy switch falls back to the team-deploy list', () => {
  const file = path.join(tempDir(), 'config.json');
  fs.writeFileSync(file, JSON.stringify({ access: { slavik: { [PROJECT]: { deploy: false } } } }));
  const view = effectivePermissions('slavik', [PROJECT, OTHER], new Set(['Slavik']), file);
  assert.equal(view[PROJECT].deploy, false, 'the switch wins over the list');
  assert.equal(view[OTHER].deploy, true, 'no switch yet: the list decides');
  assert.equal(view[OTHER].grok, false);
  assert.equal(view[OTHER].rules, '');
});

test('writeProjectPermissions keeps the rest of the file, backs it up once a day, is re-readable', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  const original = { default: { generation: [] }, projects: { [PROJECT]: { rules: 'Р' } }, access: { other: { [OTHER]: { kie: true } } } };
  fs.writeFileSync(file, JSON.stringify(original));
  const now = new Date('2026-12-08T10:00:00Z');
  writeProjectPermissions('sergey-s', { [PROJECT]: { deploy: true, grok: false, kie: true, rules: 'не больше 5 в день' } }, file, now);
  writeProjectPermissions('sergey-s', { [PROJECT]: { deploy: false, grok: false, kie: true, rules: '' } }, file, now);

  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(stored.default, original.default);
  assert.deepEqual(stored.projects, original.projects);
  assert.deepEqual(stored.access.other, original.access.other);
  assert.deepEqual(stored.access['sergey-s'][PROJECT], { deploy: false, grok: false, kie: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak-20261208`, 'utf8')), original, 'backup = file before the first change');
  assert.equal(teamLimitsFor('sergey-s', file, PROJECT).deploy, false);
});

test('writeProjectPermissions refuses to overwrite a broken file', () => {
  const file = path.join(tempDir(), 'config.json');
  fs.writeFileSync(file, '{ hand edit, broken');
  assert.throws(() => writeProjectPermissions('a', { [PROJECT]: { deploy: true, grok: false, kie: false, rules: '' } }, file));
  assert.equal(fs.readFileSync(file, 'utf8'), '{ hand edit, broken');
});

test('parseProjectPermissions: booleans required, rules trimmed and capped', () => {
  assert.deepEqual(parseProjectPermissions({ deploy: true, grok: false, kie: false, rules: '  x ' }), { deploy: true, grok: false, kie: false, rules: 'x' });
  assert.equal(parseProjectPermissions({ deploy: 'yes', grok: false, kie: false }), null);
  assert.equal(parseProjectPermissions({ deploy: true, grok: false, kie: false, rules: 'x'.repeat(2001) }), null);
  assert.equal(parseProjectPermissions(null), null);
});

test('deployAllowed: project switch decides, team-deploy list only for untouched projects', (t) => {
  const dir = tempDir();
  const limits = path.join(dir, 'limits.json');
  const deployDir = path.join(dir, 'team-deploy');
  fs.mkdirSync(deployDir);
  fs.writeFileSync(path.join(deployDir, 'config.json'), JSON.stringify({ users: ['slavik'] }));
  fs.writeFileSync(limits, JSON.stringify({ access: { slavik: { [PROJECT]: { deploy: false } }, juk: { [OTHER]: { deploy: true } } } }));
  withEnv(t, { NEO3_TEAM_LIMITS_FILE: limits, NEO3_TEAM_DEPLOY_DIR: deployDir });
  assert.equal(deployAllowed('slavik', PROJECT), false);
  assert.equal(deployAllowed('slavik', OTHER), true);
  assert.equal(deployAllowed('juk', OTHER), true);
  assert.equal(deployAllowed('juk', PROJECT), false);
});

test('sender notes: the owner turn lifts earlier teammate refusals; teammate instruction forbids self-granted rights', () => {
  assert.match(adminSenderNote('fakedr722'), /админ Neo3 \(логин fakedr722\)/);
  assert.match(adminSenderNote(null), /не к этому/);
  assert.match(teammateSenderNote('sergey-s'), /тиммейт с логином sergey-s/);
  const text = jailInstruction({ root: PROJECT });
  assert.match(text, /Доступ меняет только Дима в настройках Neo3/);
  assert.match(text, /Деплой этого проекта выключен/);
  assert.match(jailInstruction({ root: PROJECT, deploy: { files: [] } }), /Деплой этого проекта Дима включил/);
});

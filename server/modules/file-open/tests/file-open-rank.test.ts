import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rankCandidates, type RankInput } from '../file-open.rank.js';

const candidate = (realPath: string, mtime: number | null = 0, shown = realPath): RankInput => ({
  path: shown,
  name: shown.split('/').pop()!,
  dir: shown.split('/').slice(0, -1).join('/'),
  origin: 'mac',
  size: 1,
  mtime,
  realPath,
});

test('a file inside the chat project ranks first and is confident', () => {
  const { ranked, confident } = rankCandidates('/x/y/report.html', [
    candidate('/other/out/y/report.html', 900),
    candidate('/project/deep/report.html', 1),
  ], '/project');
  assert.deepEqual(ranked.map((item) => [item.path, item.inProject]), [['/project/deep/report.html', true], ['/other/out/y/report.html', false]]);
  assert.equal(confident, true);
});

test('a longer matching tail of the path ranks higher; confident when longer than the name and strictly longer than the second', () => {
  const { ranked, confident } = rankCandidates('/old/place/out/report.html', [
    candidate('/a/report.html', 999),
    candidate('/b/out/report.html', 1),
  ], '/project');
  assert.deepEqual(ranked.map((item) => item.path), ['/b/out/report.html', '/a/report.html']);
  assert.equal(confident, true);
  const tie = rankCandidates('/old/out/report.html', [candidate('/a/out/report.html', 1), candidate('/b/out/report.html', 2)], '/project');
  assert.equal(tie.confident, false, 'equal tails: ask');
});

test('with equal place and tail the newer file wins; name-only matches outside the project are not confident', () => {
  const { ranked, confident } = rankCandidates('/x/report.html', [
    candidate('/a/report.html', 10),
    candidate('/b/REPORT.html', 30),
    candidate('/c/report.html', null),
  ], '/project');
  assert.deepEqual(ranked.map((item) => item.path), ['/b/REPORT.html', '/a/report.html', '/c/report.html']);
  assert.equal(confident, false);
});

test('a single candidate is always confident; the tail is case- and NFC-insensitive and counts the shown path too', () => {
  assert.equal(rankCandidates('/q/a.md', [candidate('/z/a.md')], '/project').confident, true);
  const nfd = 'Архив'.normalize('NFD');
  const { ranked, confident } = rankCandidates(`/Volumes/${nfd}/p/x.md`, [
    candidate('/real/elsewhere/x.md', 5),
    candidate('/real/other/x.md', 1, '/Volumes/архив/p/x.md'),
  ], '/project');
  assert.equal(ranked[0].path, '/Volumes/архив/p/x.md');
  assert.equal(confident, true);
});

import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createWindowsFileSource, windowsMirrorOnMac, type WindowsExec } from '../windows-source.js';

type Call = { file: string; args: string[]; script: string };
const decode = (args: string[]) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

/** A fake `ssh windows`: answers the stat and the bytes scripts from an in-memory disk. */
function fakeWindows(
  files: Record<string, { bytes: Buffer; mtime: number }>,
  options: { code?: number; reject?: unknown; folders?: Record<string, string> } = {},
) {
  const calls: Call[] = [];
  const exec: WindowsExec = async (file, args) => {
    const script = decode(args);
    calls.push({ file, args, script });
    if (options.reject) throw options.reject;
    if (options.code !== undefined) return { stdout: Buffer.alloc(0), stderr: 'ssh: connect to host windows port 22: Operation timed out', code: options.code };
    const literal = /^\$p = '((?:[^']|'')*)'/m.exec(script)![1].replace(/''/g, "'");
    const entry = files[literal];
    const listing = options.folders?.[literal];
    if (listing !== undefined && !script.includes('ReadAllBytes')) {
      return { stdout: Buffer.from(`#< CLIXML\nNEO3DIR:${Buffer.from(listing, 'utf8').toString('base64')}:NEO3END`), stderr: '', code: 0 };
    }
    if (script.includes('ReadAllBytes')) {
      return { stdout: Buffer.from(`#< CLIXML\nNEO3B64:${entry.bytes.toString('base64')}:NEO3END`), stderr: '', code: 0 };
    }
    const json = entry ? JSON.stringify({ exists: true, size: entry.bytes.length, mtime: entry.mtime }) : '{"exists":false}';
    return { stdout: Buffer.from(json), stderr: '', code: 0 };
  };
  return { exec, calls };
}

const tempDir = async (t: { after(fn: () => Promise<void>): void }) => {
  const dir = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'win-source-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

test('ssh is called with an argument array and an EncodedCommand that carries the Cyrillic path intact', async (t) => {
  const winPath = "C:\\Users\\Администратор\\Downloads\\отчёт Димы's\\фото 1.png";
  const { exec, calls } = fakeWindows({ [winPath]: { bytes: Buffer.from('PNGDATA'), mtime: 1700000000000 } });
  const source = createWindowsFileSource({ exec, cacheDir: await tempDir(t) });
  const result = await source.fetch(winPath);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.file, 'ssh');
    assert.deepEqual(call.args.slice(0, 8), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'windows', 'powershell', '-NoProfile', '-EncodedCommand']);
    assert.equal(call.args.length, 9);
    assert.match(call.args[8], /^[A-Za-z0-9+/=]+$/);
    assert.ok(call.script.includes("'C:\\Users\\Администратор\\Downloads\\отчёт Димы''s\\фото 1.png'"), call.script);
  }
  if (!result.ok || result.folder) return assert.fail('expected a file');
  assert.equal(await fs.readFile(result.localPath, 'utf8'), 'PNGDATA');
  assert.equal(path.basename(result.localPath), 'фото 1.png');
  assert.equal(result.size, 7);
  assert.equal(result.mtime, 1700000000000);
});

test('the same file with the same mtime is not transferred twice; folders older than a day are removed on write', async (t) => {
  const cacheDir = await tempDir(t);
  const stale = path.join(cacheDir, 'old-entry');
  await fs.mkdir(stale);
  await fs.writeFile(path.join(stale, 'x.bin'), 'old');
  const dayAndHourAgo = new Date(Date.now() - 25 * 60 * 60_000);
  await fs.utimes(stale, dayAndHourAgo, dayAndHourAgo);
  const fresh = path.join(cacheDir, 'fresh-entry');
  await fs.mkdir(fresh);

  const disk = { 'D:/a/b.txt': { bytes: Buffer.from('hello'), mtime: 5 } };
  const { exec, calls } = fakeWindows(disk);
  const source = createWindowsFileSource({ exec, cacheDir });
  const first = await source.fetch('D:/a/b.txt');
  const second = await source.fetch('D:/a/b.txt');
  assert.deepEqual(first, second);
  assert.equal(calls.filter((call) => call.script.includes('ReadAllBytes')).length, 1);
  await assert.rejects(fs.stat(stale), { code: 'ENOENT' });
  assert.ok((await fs.stat(fresh)).isDirectory());

  disk['D:/a/b.txt'] = { bytes: Buffer.from('changed'), mtime: 6 };
  const third = await source.fetch('D:/a/b.txt');
  assert.ok(third.ok && !third.folder && third.localPath !== (first.ok && !first.folder ? first.localPath : ''));
  assert.equal(calls.filter((call) => call.script.includes('ReadAllBytes')).length, 2);
});

test('unreachable host (code 255) and a killed ssh are offline; a missing file is not_found', async (t) => {
  const cacheDir = await tempDir(t);
  assert.deepEqual(await createWindowsFileSource({ exec: fakeWindows({}, { code: 255 }).exec, cacheDir }).fetch('C:\\x.txt'), { ok: false, reason: 'offline' });
  const killed = Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' });
  assert.deepEqual(await createWindowsFileSource({ exec: fakeWindows({}, { reject: killed }).exec, cacheDir }).fetch('C:\\x.txt'), { ok: false, reason: 'offline' });
  assert.deepEqual(await createWindowsFileSource({ exec: fakeWindows({}).exec, cacheDir }).fetch('C:\\x.txt'), { ok: false, reason: 'not_found' });
  const other = await createWindowsFileSource({ exec: fakeWindows({}, { code: 1 }).exec, cacheDir }).fetch('C:\\x.txt');
  assert.equal(other.ok === false && other.reason, 'error');
});

test('a file over the limit is too_large and its bytes are never requested', async (t) => {
  const { exec, calls } = fakeWindows({ 'C:\\big.mp4': { bytes: Buffer.alloc(11), mtime: 1 } });
  const source = createWindowsFileSource({ exec, cacheDir: await tempDir(t), limitBytes: 10 });
  assert.deepEqual(await source.fetch('C:\\big.mp4'), { ok: false, reason: 'too_large', size: 11 });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].script.includes('ReadAllBytes'));
});

test('windowsMirrorOnMac maps C:\\Neo3 Файлы to the Syncthing folder in home, any drive case and slashes', () => {
  assert.equal(windowsMirrorOnMac('C:\\Neo3 Файлы\\a\\b.png', '/Users/u'), '/Users/u/Neo3 Файлы/a/b.png');
  assert.equal(windowsMirrorOnMac('c:/Neo3 Файлы/a/b.png', '/Users/u'), '/Users/u/Neo3 Файлы/a/b.png');
  assert.equal(windowsMirrorOnMac('C:\\neo3 файлы\\x.txt', '/h'), '/h/Neo3 Файлы/x.txt');
  assert.equal(windowsMirrorOnMac('C:\\Users\\x\\b.png', '/h'), null);
  assert.equal(windowsMirrorOnMac('C:\\Neo3 Файлы\\..\\secret.txt', '/h'), null);
});

/**
 * Reads a PowerShell single-quoted literal the way PowerShell does: any of the
 * five single-quote characters ends it, unless it is followed by another one.
 */
function readPowerShellLiteral(line: string): { value: string; rest: string } {
  const quotes = new Set(["'", '\u2018', '\u2019', '\u201A', '\u201B']);
  assert.ok(quotes.has(line[0]), line);
  let value = '';
  let index = 1;
  while (index < line.length) {
    const char = line[index];
    if (quotes.has(char)) {
      if (quotes.has(line[index + 1])) {
        value += line[index + 1];
        index += 2;
        continue;
      }
      return { value, rest: line.slice(index + 1) };
    }
    value += char;
    index += 1;
  }
  assert.fail(`unterminated literal: ${line}`);
}

test('typographic single quotes in a path stay inside the PowerShell literal', async (t) => {
  const quotes = ["'", '\u2018', '\u2019', '\u201A', '\u201B'];
  for (const quote of quotes) {
    const winPath = `C:\\a${quote}+(Start-Process calc)+${quote}.txt`;
    const { exec, calls } = fakeWindows({});
    const source = createWindowsFileSource({ exec, cacheDir: await tempDir(t) });
    await source.fetch(winPath);
    const assignment = /^\$p = (.*)$/m.exec(calls[0].script)![1];
    const literal = readPowerShellLiteral(assignment);
    assert.equal(literal.rest, '', `nothing after the literal for U+${quote.codePointAt(0)!.toString(16)}`);
    assert.equal(literal.value.replace(/[\u2018\u2019\u201A\u201B]/g, "'"), winPath.replace(/[\u2018\u2019\u201A\u201B]/g, "'"));
  }
});

test('a folder comes back as its listing in one call: Cyrillic names, folders without size, PowerShell one-item shapes', async (t) => {
  const dir = 'C:\\Users\\Администратор\\Downloads\\Дипфейк розыгрыш\\';
  const listing = JSON.stringify({
    total: 3,
    entries: [
      { n: 'Лысина и глаза', d: true, s: null, m: 1796760088822 },
      { n: 'Розыгрыш - твоё лицо (итог).mp4', d: false, s: 8360262, m: 1796731330663 },
      { n: 'bad/name', d: false, s: 1, m: 1 },
    ],
  });
  const { exec, calls } = fakeWindows({}, { folders: { [dir]: listing, 'D:\\one': JSON.stringify({ total: 1, entries: { n: 'a.txt', d: false, s: 3, m: 7 } }), 'D:\\empty': JSON.stringify({ total: 0, entries: null }), 'D:\\big': JSON.stringify({ total: 900, entries: [{ n: 'x', d: true, s: null, m: 1 }] }), 'D:\\broken': '{nope' } });
  const source = createWindowsFileSource({ exec, cacheDir: await tempDir(t) });

  assert.deepEqual(await source.fetch(dir), {
    ok: true,
    folder: {
      entries: [
        { name: 'Лысина и глаза', isDir: true, size: null, mtime: 1796760088822 },
        { name: 'Розыгрыш - твоё лицо (итог).mp4', isDir: false, size: 8360262, mtime: 1796731330663 },
      ],
      truncated: false,
    },
  });
  assert.equal(calls.length, 1, 'a folder is listed by the stat call itself');
  assert.ok(calls[0].script.includes('-PathType Container'));
  assert.ok(!calls[0].script.includes('-Force'), 'hidden and system items stay out');

  assert.deepEqual(await source.fetch('D:\\one'), { ok: true, folder: { entries: [{ name: 'a.txt', isDir: false, size: 3, mtime: 7 }], truncated: false } });
  assert.deepEqual(await source.fetch('D:\\empty'), { ok: true, folder: { entries: [], truncated: false } });
  assert.deepEqual(await source.fetch('D:\\big'), { ok: true, folder: { entries: [{ name: 'x', isDir: true, size: null, mtime: 1 }], truncated: true } });
  assert.deepEqual(await source.fetch('D:\\broken'), { ok: false, reason: 'error', message: 'Windows ответила непонятно' });
});

test('search finds files by basename in Windows Downloads and deduplicates Neo3 Файлы mirrors', async (t) => {
  const calls: Call[] = [];
  const hitsPayload = JSON.stringify({
    hits: [
      { p: 'C:\\Users\\Администратор\\Downloads\\kazdrive-hero-kling\\01_preview.mp4', s: 15403425, m: 1700000002000 },
      { p: 'C:\\Neo3 Файлы\\kazdrive-hero-kling\\01_preview.mp4', s: 15403425, m: 1700000001000 },
      { p: 'C:\\Users\\Администратор\\Downloads\\older\\01_preview.mp4', s: 9000, m: 1690000000000 },
    ],
  });
  const exec: WindowsExec = async (file, args) => {
    const script = decode(args);
    calls.push({ file, args, script });
    return {
      stdout: Buffer.from(`NEO3FIND:${Buffer.from(hitsPayload, 'utf8').toString('base64')}:NEO3END`),
      stderr: '',
      code: 0,
    };
  };
  const source = createWindowsFileSource({ exec, cacheDir: await tempDir(t) });
  const hits = await source.search('01_preview.mp4');
  assert.deepEqual(hits, [
    { path: 'C:\\Users\\Администратор\\Downloads\\kazdrive-hero-kling\\01_preview.mp4', size: 15403425, mtime: 1700000002000 },
    { path: 'C:\\Users\\Администратор\\Downloads\\older\\01_preview.mp4', size: 9000, mtime: 1690000000000 },
  ]);
  assert.equal(calls.length, 1);
  // Slashes, dot-files and secret names never run ssh.
  assert.deepEqual(await source.search('a/b.mp4'), []);
  assert.deepEqual(await source.search('.env'), []);
  assert.deepEqual(await source.search('secrets.txt'), []);
  assert.equal(calls.length, 1);
});

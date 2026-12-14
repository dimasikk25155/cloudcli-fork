import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { FileOpenResult } from '../../../../shared/file-open.js';
import { createFileOpenService, type FileOpenServiceDeps } from '../file-open.service.js';
import type { WindowsFetch } from '../windows-source.js';

const VOLUME = '/Volumes/Архив Mac';

/**
 * Real files in a temp folder; `/Volumes/Архив Mac` is mapped onto `<tmp>/volume`
 * so archive paths can be tested without a real disk. Real paths and link
 * targets come back in their `/Volumes/…` form, as they would on the Mac.
 */
function volumeFs(realVolume: string): NonNullable<FileOpenServiceDeps['fs']> {
  const toDisk = (value: string) => (value === VOLUME || value.startsWith(`${VOLUME}/`) ? realVolume + value.slice(VOLUME.length) : value);
  const fromDisk = (value: string) => (value === realVolume || value.startsWith(`${realVolume}/`) ? VOLUME + value.slice(realVolume.length) : value);
  return {
    stat: ((value: string) => fs.stat(toDisk(value))) as typeof fs.stat,
    lstat: ((value: string) => fs.lstat(toDisk(value))) as typeof fs.lstat,
    readdir: ((value: string, options: never) => fs.readdir(toDisk(value), options)) as typeof fs.readdir,
    realpath: (async (value: string) => fromDisk(await fs.realpath(toDisk(value)))) as typeof fs.realpath,
    readlink: (async (value: string) => fromDisk(await fs.readlink(toDisk(value)))) as typeof fs.readlink,
  };
}

type Issued = { file: string; userId: number; projectId: string; kind: string; root?: string };

async function world(t: { after(fn: () => Promise<void>): void }) {
  const tmp = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'file-open-')));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const projects = path.join(home, 'Antigravity Project');
  const volume = path.join(tmp, 'volume');
  const write = async (file: string, content = 'x') => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  };
  await fs.mkdir(projects, { recursive: true });
  await fs.mkdir(path.join(volume, 'Antigravity Project'), { recursive: true });
  const issued: Issued[] = [];
  const previews = {
    issueFile(args: Issued) {
      issued.push(args);
      return { url: `/api/file-preview/token/${encodeURIComponent(path.basename(args.file))}`, expiresAt: 42 };
    },
  };
  const make = (overrides: Partial<FileOpenServiceDeps> & { roots?: string[] } = {}) => createFileOpenService({
    fs: volumeFs(volume),
    searchRoots: () => overrides.roots ?? [],
    isMounted: () => true,
    windows: null,
    previews,
    home,
    ...overrides,
  });
  return { tmp, home, projects, volume, write, issued, make };
}

const admin = { id: 1, role: 'admin' };
const teammate = { id: 7, role: 'user' };
const ask = (requested: string, projectRoot: string, isAdmin = true) => ({ requested, projectRoot, projectId: 'p1', user: isAdmin ? admin : teammate, admin: isAdmin });
const expectFound = (result: FileOpenResult) => {
  assert.equal(result.status, 'found', JSON.stringify(result));
  return result as Extract<FileOpenResult, { status: 'found' }>;
};

test('an existing Mac file opens exactly, by absolute path and by ~/', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'site');
  const file = await w.write(path.join(project, 'docs', 'отчёт 1.md'), '# hi');
  const service = w.make();
  const byPath = expectFound(await service.open(ask(file, project)));
  assert.equal(byPath.exact, true);
  assert.equal(byPath.requested, file);
  assert.deepEqual({ ...byPath.file, mtime: null }, { path: file, name: 'отчёт 1.md', dir: path.dirname(file), origin: 'mac', size: 4, mtime: null, inProject: true });
  assert.deepEqual(byPath.view, { kind: 'markdown', url: '/api/file-preview/token/%D0%BE%D1%82%D1%87%D1%91%D1%82%201.md', downloadUrl: '/api/file-preview/token/%D0%BE%D1%82%D1%87%D1%91%D1%82%201.md?download=1', expiresAt: 42, editable: true });
  assert.equal(w.issued[0].file, file);
  assert.equal(w.issued[0].root, project, 'in-project files are anchored at the project');

  const byHome = expectFound(await service.open(ask('~/Antigravity Project/site/docs/отчёт 1.md', project)));
  assert.equal(byHome.exact, true);
  assert.equal(byHome.file.path, file);
  const relative = expectFound(await service.open(ask('docs/отчёт 1.md', project)));
  assert.equal(relative.file.path, file);
});

test('the screenshot case: a wrong path on the archive opens the project file, other namesakes go to others', async (t) => {
  const w = await world(t);
  const real = await w.write(path.join(w.volume, 'Antigravity Project', 'autoshop', 'research', 'kz-premium-parts', 'out', 'report.html'), '<h1>');
  const project = path.join(w.projects, 'autoshop');
  await fs.symlink(path.join(w.volume, 'Antigravity Project', 'autoshop'), project);
  const other1 = path.join(w.projects, 'shop-a');
  const other2 = path.join(w.projects, 'shop-b');
  const scratch = path.join(w.tmp, 'scratch');
  await w.write(path.join(other1, 'out', 'report.html'));
  await w.write(path.join(other2, 'report.html'));
  await w.write(path.join(scratch, 'report.html'));
  const service = w.make({ roots: [other1, other2, scratch] });

  const result = expectFound(await service.open(ask(`${VOLUME}/Antigravity Project/autoshop/report.html`, project)));
  assert.equal(result.exact, false);
  assert.ok(result.file.path.endsWith('/autoshop/research/kz-premium-parts/out/report.html'), result.file.path);
  assert.equal(result.file.origin, 'archive');
  assert.equal(result.file.inProject, true);
  assert.equal(result.view.kind, 'html');
  assert.equal(w.issued.at(-1)!.file, `${VOLUME}/Antigravity Project/autoshop/research/kz-premium-parts/out/report.html`);
  assert.equal(w.issued.at(-1)!.root, `${VOLUME}/Antigravity Project/autoshop`);
  assert.deepEqual(result.others.map((other) => other.path).sort(), [path.join(other1, 'out', 'report.html'), path.join(other2, 'report.html'), path.join(scratch, 'report.html')].sort());
  assert.ok(real);
});

test('a file reached through the project link and directly on /Volumes is found with origin archive', async (t) => {
  const w = await world(t);
  await w.write(path.join(w.volume, 'Antigravity Project', 'autoshop', 'a.png'));
  const project = path.join(w.projects, 'autoshop');
  await fs.symlink(path.join(w.volume, 'Antigravity Project', 'autoshop'), project);
  const service = w.make();
  for (const requested of [path.join(project, 'a.png'), `${VOLUME}/Antigravity Project/autoshop/a.png`]) {
    const result = expectFound(await service.open(ask(requested, project)));
    assert.equal(result.exact, true);
    assert.equal(result.file.origin, 'archive');
    assert.equal(result.file.path, requested);
    assert.equal(result.view.kind, 'image');
    assert.equal(result.view.editable, false);
  }
});

test('an unmounted archive is archive_offline, not not_found: direct /Volumes path and a project linked into it', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'autoshop');
  await fs.symlink(path.join(w.volume, 'Antigravity Project', 'autoshop'), project);
  await fs.rm(w.volume, { recursive: true });
  const service = w.make({ isMounted: (name) => name !== 'Архив Mac' });
  for (const requested of [`${VOLUME}/Antigravity Project/autoshop/report.html`, '~/Antigravity Project/autoshop/report.html', 'research/report.html']) {
    assert.deepEqual(await service.open(ask(requested, project)), { status: 'archive_offline', requested, volume: 'Архив Mac' });
  }
  const elsewhere = path.join(w.projects, 'plain');
  await fs.mkdir(elsewhere);
  assert.deepEqual(await service.open(ask('/nowhere/at/all/x.md', elsewhere)), { status: 'not_found', requested: '/nowhere/at/all/x.md' });
});

test('no confident candidate → choose (at most 10, ranked); nothing at all → not_found', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'mine');
  await fs.mkdir(project);
  const roots: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const root = path.join(w.projects, `other-${index}`);
    roots.push(root);
    const file = await w.write(path.join(root, 'notes.md'));
    const when = new Date(Date.UTC(2026, 0, 1 + index));
    await fs.utimes(file, when, when);
  }
  const service = w.make({ roots });
  const result = await service.open(ask(path.join(project, 'gone', 'notes.md'), project));
  assert.equal(result.status, 'choose');
  if (result.status !== 'choose') return;
  assert.equal(result.candidates.length, 10);
  assert.deepEqual(result.candidates.map((item) => path.basename(path.dirname(item.path))), ['other-11', 'other-10', 'other-9', 'other-8', 'other-7', 'other-6', 'other-5', 'other-4', 'other-3', 'other-2']);
  assert.deepEqual(await service.open(ask('missing-everywhere.md', project)), { status: 'not_found', requested: 'missing-everywhere.md' });
});

test('the walk follows links to folders, stops on a link loop, and respects depth and folder limits', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'loops');
  await fs.mkdir(path.join(project, 'a', 'b'), { recursive: true });
  await fs.symlink(path.join(project, 'a'), path.join(project, 'a', 'b', 'back'));
  await fs.symlink(project, path.join(project, 'self'));
  const linked = path.join(w.tmp, 'linked-target');
  await w.write(path.join(linked, 'inside', 'target.txt'));
  await fs.symlink(linked, path.join(project, 'a', 'shortcut'));
  const service = w.make();
  const result = expectFound(await service.open(ask('target.txt', project)));
  assert.equal(result.file.path, path.join(project, 'a', 'shortcut', 'inside', 'target.txt'));
  assert.equal(result.file.inProject, false, 'inProject is decided by the real path');
  assert.deepEqual(await service.open(ask('never.txt', project)), { status: 'not_found', requested: 'never.txt' });

  const deep = path.join(w.projects, 'deep');
  await w.write(path.join(deep, 'l1', 'l2', 'l3', 'deep.txt'));
  assert.equal((await w.make({ limits: { depth: 2 } }).open(ask('deep.txt', deep))).status, 'not_found');
  assert.equal((await w.make({ limits: { dirs: 2 } }).open(ask('deep.txt', deep))).status, 'not_found');
  assert.equal((await w.make({ limits: { depth: 3 } }).open(ask('deep.txt', deep))).status, 'found');
});

test('a teammate stays inside the roots of his projects', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'team');
  const outside = path.join(w.tmp, 'outside');
  const outsideFile = await w.write(path.join(outside, 'plan.md'));
  await w.write(path.join(project, 'readme.md'));
  await fs.symlink(outside, path.join(project, 'escape'));
  const service = w.make({ roots: [] });
  assert.deepEqual(await service.open(ask(outsideFile, project, false)), { status: 'forbidden', requested: outsideFile, message: 'Нет доступа' });
  assert.deepEqual(await service.open(ask('C:\\Users\\x\\a.png', project, false)), { status: 'forbidden', requested: 'C:\\Users\\x\\a.png', message: 'Нет доступа' });
  assert.equal((await service.open(ask(path.join(project, 'escape', 'plan.md'), project, false))).status, 'forbidden', 'a link out of the project is not a way out');
  assert.deepEqual(await service.open(ask('plan.md', project, false)), { status: 'not_found', requested: 'plan.md' }, 'the search does not leave the roots');
  expectFound(await service.open(ask('readme.md', project, false)));
  const asAdmin = expectFound(await service.open(ask('plan.md', project, true)));
  assert.equal(asAdmin.file.path, path.join(project, 'escape', 'plan.md'));
});

test('private paths are forbidden for everyone, the admin included', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'secrets');
  const files = [
    await w.write(path.join(project, '.env')),
    await w.write(path.join(w.projects, '.secrets.env')),
    await w.write(path.join(project, 'config', 'credentials.json')),
    await w.write(path.join(project, '.private', 'note.md')),
    await w.write(path.join(project, 'secrets', 'a.txt')),
  ];
  const service = w.make();
  for (const file of files) {
    for (const isAdmin of [true, false]) {
      const result = await service.open(ask(file, project, isAdmin));
      assert.equal(result.status, 'forbidden', `${file} admin=${isAdmin}`);
    }
  }
  assert.equal((await service.open(ask('C:\\Users\\x\\.ssh\\id_rsa', project))).status, 'forbidden');
  assert.equal(w.issued.length, 0);
});

test('Windows paths: mirror on the Mac first, then the Windows source; offline, missing and too large have their own answers', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'p');
  await fs.mkdir(project);
  const mirrored = await w.write(path.join(w.home, 'Neo3 Файлы', 'креативы', 'ролик 1.mp4'), 'video');
  const calls: string[] = [];
  let answer: WindowsFetch = { ok: false, reason: 'offline' };
  const windows = { fetch: async (winPath: string) => { calls.push(winPath); return answer; } };
  const service = w.make({ windows });

  const mirror = expectFound(await service.open(ask('C:\\Neo3 Файлы\\креативы\\ролик 1.mp4', project)));
  assert.equal(mirror.file.path, mirrored);
  assert.equal(mirror.view.kind, 'video');
  assert.deepEqual(calls, [], 'no ssh for a mirrored file');

  const winPath = 'c:/Users/Администратор/Downloads/отчёт.pdf';
  assert.deepEqual(await service.open(ask(winPath, project)), { status: 'windows_offline', requested: winPath });
  answer = { ok: false, reason: 'not_found' };
  assert.deepEqual(await service.open(ask(winPath, project)), { status: 'not_found', requested: winPath });
  answer = { ok: false, reason: 'too_large', size: 200 * 1024 * 1024 };
  const large = await service.open(ask(winPath, project));
  assert.equal(large.status, 'too_large');
  if (large.status === 'too_large') {
    assert.equal(large.limitBytes, 100 * 1024 * 1024);
    assert.deepEqual({ ...large.file }, { path: winPath, name: 'отчёт.pdf', dir: 'c:/Users/Администратор/Downloads', origin: 'windows', size: 200 * 1024 * 1024, mtime: null, inProject: false });
  }
  const cached = await w.write(path.join(w.tmp, 'cache', 'abc', 'отчёт.pdf'), '%PDF');
  answer = { ok: true, localPath: cached, size: 4, mtime: 99 };
  const fetched = expectFound(await service.open(ask(winPath, project)));
  assert.equal(fetched.exact, true);
  assert.deepEqual(fetched.file, { path: winPath, name: 'отчёт.pdf', dir: 'c:/Users/Администратор/Downloads', origin: 'windows', size: 4, mtime: 99, inProject: false });
  assert.equal(fetched.view.kind, 'pdf');
  assert.equal(fetched.view.editable, false);
  assert.equal(w.issued.at(-1)!.file, cached);
  assert.deepEqual(calls, [winPath, winPath, winPath, winPath]);
  assert.deepEqual(await w.make({ windows: null }).open(ask(winPath, project)), { status: 'windows_offline', requested: winPath });
});

test('a Windows folder opens as its listing: folders first, by name, private items hidden, parent up to the drive', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'p');
  await fs.mkdir(project);
  const answer: WindowsFetch = {
    ok: true,
    folder: {
      entries: [
        { name: 'Ролик 2.mp4', isDir: false, size: 13, mtime: 2 },
        { name: '.secrets.env', isDir: false, size: 1, mtime: 1 },
        { name: 'credentials', isDir: true, size: null, mtime: 1 },
        { name: 'Ролик 10.mp4', isDir: false, size: 10, mtime: 3 },
        { name: 'Лысина и глаза', isDir: true, size: null, mtime: 4 },
      ],
      truncated: true,
    },
  };
  const service = w.make({ windows: { fetch: async () => answer } });
  const dir = 'C:\\Users\\Администратор\\Downloads\\Дипфейк розыгрыш\\';
  assert.deepEqual(await service.open(ask(dir, project)), {
    status: 'folder',
    requested: dir,
    folder: {
      path: dir,
      name: 'Дипфейк розыгрыш',
      origin: 'windows',
      parent: 'C:\\Users\\Администратор\\Downloads',
      entries: [
        { name: 'Лысина и глаза', path: 'C:\\Users\\Администратор\\Downloads\\Дипфейк розыгрыш\\Лысина и глаза', isDir: true, size: null, mtime: 4 },
        { name: 'Ролик 2.mp4', path: 'C:\\Users\\Администратор\\Downloads\\Дипфейк розыгрыш\\Ролик 2.mp4', isDir: false, size: 13, mtime: 2 },
        { name: 'Ролик 10.mp4', path: 'C:\\Users\\Администратор\\Downloads\\Дипфейк розыгрыш\\Ролик 10.mp4', isDir: false, size: 10, mtime: 3 },
      ],
      truncated: true,
    },
  });
  const root = await service.open(ask('D:\\', project));
  assert.equal(root.status, 'folder');
  if (root.status === 'folder') {
    assert.equal(root.folder.parent, null);
    assert.equal(root.folder.name, 'D:\\');
    assert.equal(root.folder.entries[0].path, 'D:\\Лысина и глаза');
  }
  const teammate = await service.open(ask(dir, project, false));
  assert.equal(teammate.status, 'forbidden');
});

test('the project of the chat is walked whole first: a deep project file wins over many namesakes in big foreign roots', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'neo3');
  const own = await w.write(path.join(project, 'src', 'components', 'workbench', 'file-view', 'FileTabView.tsx'));
  const dirs = 40;
  const roots: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const root = path.join(w.projects, `foreign-${index}`);
    roots.push(root);
    for (let folder = 0; folder < 25; folder += 1) await w.write(path.join(root, `pkg-${folder}`, 'FileTabView.tsx'));
  }
  roots.push(w.home);
  const service = w.make({ roots, limits: { dirs } });
  const result = expectFound(await service.open(ask(path.join(project, 'FileTabView.tsx'), project)));
  assert.equal(result.file.path, own);
  assert.equal(result.file.inProject, true);
  assert.equal(w.issued.at(-1)!.file, own);
  // The named folder holds the project and the big roots: the project still comes whole.
  const fromParent = expectFound(await service.open(ask(path.join(w.projects, 'FileTabView.tsx'), project)));
  assert.equal(fromParent.file.path, own);
});

test('the search does not enter secret*/credential* folders: their paths never reach the list', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'vault');
  await w.write(path.join(project, 'secret_store', 'notes.md'));
  await w.write(path.join(project, 'credentials_backup', 'deep', 'notes.md'));
  await w.write(path.join(project, 'Secrets', 'notes.md'));
  const service = w.make();
  assert.deepEqual(await service.open(ask('notes.md', project)), { status: 'not_found', requested: 'notes.md' });
  await w.write(path.join(project, 'docs', 'notes.md'));
  const other = path.join(w.projects, 'other');
  await w.write(path.join(other, 'credential-keys', 'notes.md'));
  await w.write(path.join(other, 'plain', 'notes.md'));
  const result = expectFound(await w.make({ roots: [other] }).open(ask('notes.md', project)));
  const shown = [result.file, ...result.others].map((item) => item.path);
  assert.deepEqual(shown.sort(), [path.join(project, 'docs', 'notes.md'), path.join(other, 'plain', 'notes.md')].sort());
  assert.equal((await service.open(ask(path.join(project, 'secret_key.txt'), project))).status, 'forbidden');
});

test('file:// URIs and bare names find generated media in ~/Neo3 Файлы or on Windows Downloads without Mac copies', async (t) => {
  const w = await world(t);
  const project = path.join(w.projects, 'autoshop');
  await fs.mkdir(project);
  const macVideo = await w.write(path.join(w.home, 'Neo3 Файлы', 'kazdrive-hero-kling', '01_preview.mp4'), 'mp4bytes');

  // 1. Bare filename finds the file in ~/Neo3 Файлы for admin (never for teammate).
  const macService = w.make();
  const fromShared = expectFound(await macService.open(ask('01_preview.mp4', project, true)));
  assert.equal(fromShared.file.path, macVideo);
  assert.equal(fromShared.view.kind, 'video');
  assert.deepEqual(await macService.open(ask('01_preview.mp4', project, false)), { status: 'not_found', requested: '01_preview.mp4' });

  // 2. Direct file:// URI with percent-encoding and line anchor opens cleanly.
  const encodedUri = `file://${macVideo.split('/').map(encodeURIComponent).join('/')}#L1-L5`;
  const fromUri = expectFound(await macService.open(ask(encodedUri, project, true)));
  assert.equal(fromUri.exact, true);
  assert.equal(fromUri.file.path, macVideo);

  // 3. No copy on Mac at all (Mac kept clean): bare name or stale Mac path pulls from Windows Downloads.
  const winOnlyPath = 'C:\\Users\\Администратор\\Downloads\\kazdrive-hero-kling\\02_win_only.mp4';
  const cachedWin = await w.write(path.join(w.tmp, 'win-cache', '02_win_only.mp4'), 'winmp4');
  const winService = w.make({
    windows: {
      search: async (name) => (name === '02_win_only.mp4' ? [{ path: winOnlyPath, size: 6, mtime: 500 }] : []),
      fetch: async (winPath) => (winPath === winOnlyPath ? { ok: true, localPath: cachedWin, size: 6, mtime: 500 } : { ok: false, reason: 'not_found' }),
    },
  });
  const fromWin = expectFound(await winService.open(ask('02_win_only.mp4', project, true)));
  assert.equal(fromWin.exact, false);
  assert.equal(fromWin.file.origin, 'windows');
  assert.equal(fromWin.file.path, winOnlyPath);
  assert.equal(fromWin.view.kind, 'video');
  assert.ok(fromWin.view.downloadUrl.endsWith('?download=1'));
});

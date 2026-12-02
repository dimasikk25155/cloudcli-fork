import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { isNeo3Project, isShippedSource, readNeo3Delivery } from '@/modules/code-status/code-status.neo3.js';
import { createCodeStatusService } from '@/modules/code-status/index.js';

// «Не доехало»: правки самого Neo3, которых ещё нет в работающем Neo3 —
// сервер (сборка dist-server, загруженная при старте) и интерфейс (dist/).

Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
const GIT_ENV = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };

/** Время «сборки» — час назад; всё, что старше, было собрано. */
const BUILT = Date.now() - 3600_000;
const BEFORE = new Date(BUILT - 600_000);
const AFTER = new Date(BUILT + 600_000);

function git(cwd: string, args: string[], when?: Date): void {
  const date = when ? { GIT_AUTHOR_DATE: when.toISOString(), GIT_COMMITTER_DATE: when.toISOString() } : {};
  execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env: { ...process.env, ...GIT_ENV, ...date }, stdio: 'pipe' });
}

async function put(root: string, file: string, text: string, at: Date): Promise<void> {
  const full = path.join(root, file);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, text);
  await utimes(full, at, at);
}

async function withFork(run: (root: string) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'neo3-delivery-')));
  try {
    const fork = path.join(root, 'cloudcli-fork');
    await mkdir(fork);
    git(fork, ['init', '-q', '-b', 'main']);
    await put(fork, '.gitignore', 'dist/\ndist-server/\n', BEFORE);
    await put(fork, 'server/a.ts', 'a1', BEFORE);
    await put(fork, 'server/b.ts', 'b1', BEFORE);
    await put(fork, 'src/view.tsx', 'v1', BEFORE);
    await put(fork, 'shared/rule.ts', 'r1', BEFORE);
    git(fork, ['add', '.']);
    git(fork, ['commit', '-q', '-m', 'base'], BEFORE);
    await put(fork, 'dist-server/server/index.js', 'built', new Date(BUILT));
    await put(fork, 'dist/index.html', 'built', new Date(BUILT));
    await run(fork);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('всё собранное работает: ничего не доехало не числится', async () => {
  await withFork(async (fork) => {
    const result = await readNeo3Delivery({ forkRoot: fork, startedAt: BUILT + 60_000 });
    assert.deepEqual(
      { total: result?.total, server: result?.server, client: result?.client, restart: result?.restartPending },
      { total: 0, server: { pending: 0, files: [] }, client: { pending: 0, files: [] }, restart: false },
    );
  });
});

test('правка после сборки — не доехала (закоммиченная и нет); тесты, заметки и тронутые без изменений — нет', async () => {
  await withFork(async (fork) => {
    await put(fork, 'server/a.ts', 'a2', AFTER); // закоммичена после сборки
    git(fork, ['commit', '-qam', 'a2'], AFTER);
    await utimes(path.join(fork, 'server/a.ts'), AFTER, AFTER);
    await put(fork, 'server/new.ts', 'n', AFTER); // новый, не в git
    await put(fork, 'server/tests/a.test.ts', 't', AFTER); // тест
    await put(fork, 'server/NOTES.md', 'm', AFTER); // заметка
    await utimes(path.join(fork, 'server/b.ts'), AFTER, AFTER); // время тронуто, содержимое прежнее
    await put(fork, 'shared/rule.ts', 'r2', AFTER); // и серверу, и интерфейсу
    await put(fork, 'src/view.tsx', 'v2', AFTER);

    const result = (await readNeo3Delivery({ forkRoot: fork, startedAt: BUILT + 60_000 }))!;
    assert.deepEqual(result.server.files, ['server/a.ts', 'server/new.ts', 'shared/rule.ts']);
    assert.deepEqual(result.client.files, ['shared/rule.ts', 'src/view.tsx']);
    assert.equal(result.total, 4, 'shared/ считается один раз');
    assert.equal(result.restartPending, false);
  });
});

test('правку собрали до коммита — она уже работает и не числится', async () => {
  await withFork(async (fork) => {
    await put(fork, 'server/a.ts', 'a2 longer', BEFORE); // правка до сборки, коммит после
    git(fork, ['commit', '-qam', 'a2 later'], AFTER);
    const result = (await readNeo3Delivery({ forkRoot: fork, startedAt: BUILT + 60_000 }))!;
    assert.equal(result.server.pending, 0);
  });
});

test('сервер пересобран после старта: нужен только перезапуск, счёт — от старта процесса', async () => {
  await withFork(async (fork) => {
    const startedAt = BUILT - 400_000; // после базового коммита, до новой сборки
    await put(fork, 'server/a.ts', 'a2 longer', new Date(BUILT - 200_000)); // после старта, до новой сборки
    const result = (await readNeo3Delivery({ forkRoot: fork, startedAt }))!;
    assert.equal(result.restartPending, true);
    assert.deepEqual(result.server.files, ['server/a.ts']);
  });
});

test('«Не доехало» видит только админ и только в проекте форка или в папке над ним', async () => {
  await withFork(async (fork) => {
    await put(fork, 'server/a.ts', 'a2', AFTER);
    const parent = path.dirname(fork);
    git(parent, ['init', '-q', '-b', 'main']);
    assert.equal(isNeo3Project(fork, fork), true);
    assert.equal(isNeo3Project(parent, fork), true);
    assert.equal(isNeo3Project(path.join(fork, 'server'), fork), false);

    const service = createCodeStatusService({ neo3: { forkRoot: fork, startedAt: BUILT + 60_000 }, registryFile: '/nonexistent', secretsFile: '/nonexistent' });
    assert.equal((await service.getCodeStatus(parent, { isAdmin: true })).neo3?.total, 1);
    assert.equal((await service.getCodeStatus(parent, { isAdmin: false })).neo3, null);
    const off = createCodeStatusService({ neo3: null, registryFile: '/nonexistent', secretsFile: '/nonexistent' });
    assert.equal((await off.getCodeStatus(parent, { isAdmin: true })).neo3, null);
  });
});

test('в работающий Neo3 попадает код, а не тесты и заметки', () => {
  assert.equal(isShippedSource('server/modules/x/x.service.ts'), true);
  assert.equal(isShippedSource('src/components/a/A.tsx'), true);
  assert.equal(isShippedSource('server/modules/x/tests/x.test.ts'), false);
  assert.equal(isShippedSource('src/utils/a.test.ts'), false);
  assert.equal(isShippedSource('shared/README.md'), false);
});

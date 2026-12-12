import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, userDb } from '@/modules/database/index.js';
import {
  buildJailProfile,
  jailCommand,
  jailGeminiHome,
  jailInstruction,
  jailSupported,
  githubOriginOf,
  listJailGeminiHomes,
  prepareCodexHome,
  prepareGeminiHome,
  prepareGrokSessionDir,
  prepareJailDeploy,
  SANDBOX_EXEC,
  SECURITY_TOOL,
  userJailFor,
} from '@/shared/user-jail.js';

/** Sets env vars for one test and restores them after. */
function withEnv(t: { after: (fn: () => void) => void }, values: Record<string, string | undefined>): void {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('userJailFor: admins run free, teammates are fenced to the project folder', async (t) => {
  const tempDirectory = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-')));
  const previousDatabasePath = process.env.DATABASE_PATH;
  const previousSwitch = process.env.NEO3_USER_JAIL;
  t.after(async () => {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    if (previousSwitch === undefined) delete process.env.NEO3_USER_JAIL;
    else process.env.NEO3_USER_JAIL = previousSwitch;
    await rm(tempDirectory, { recursive: true, force: true });
  });
  delete process.env.NEO3_USER_JAIL;
  const secretsFile = path.join(tempDirectory, 'secrets.env');
  const deployDir = path.join(tempDirectory, 'team-deploy');
  withEnv(t, { NEO3_SECRETS_FILE: secretsFile, NEO3_TEAM_DEPLOY_DIR: deployDir });
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  const dima = Number(userDb.createUserWithRole('dima', 'hash', 'admin').id);
  const slavik = Number(userDb.createUserWithRole('slavik', 'hash', 'user').id);
  const sergei = Number(userDb.createUserWithRole('sergei', 'hash', 'user').id);
  const project = path.join(tempDirectory, 'project');
  await mkdir(project);

  assert.equal(userJailFor(dima, project), null);
  if (!jailSupported()) return;

  assert.deepEqual(userJailFor(slavik, project), { root: project, userId: slavik });
  // Unknown user is not an admin: fenced, never free.
  assert.deepEqual(userJailFor(999, project), { root: project, userId: 999 });
  // No folder to fence to → the run must not start.
  assert.equal(userJailFor(slavik, null), 'deny');
  assert.equal(userJailFor(slavik, path.join(tempDirectory, 'missing')), 'deny');
  assert.equal(userJailFor(slavik, '/'), 'deny');


  // The team Claude token closes the keychain; deployers come from config.json.
  await writeFile(secretsFile, 'OTHER=1\nNEO3_TEAM_CLAUDE_TOKEN="sk-ant-oat01-test"\n');
  await mkdir(deployDir);
  await writeFile(path.join(deployDir, 'config.json'), JSON.stringify({ users: ['slavik'] }));
  assert.deepEqual(userJailFor(sergei, project), { root: project, userId: sergei, keychainClosed: true });
  // Deployer without a GitHub origin: ssh open, no git config.
  assert.deepEqual(userJailFor(slavik, project), {
    root: project, userId: slavik, keychainClosed: true, deploy: { files: [] },
  });

  process.env.NEO3_USER_JAIL = 'off';
  assert.equal(userJailFor(slavik, project), null);
});

test('githubOriginOf: only the origin remote on GitHub', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-origin-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, '.git'));
  const config = (url: string) => writeFile(path.join(dir, '.git', 'config'),
    `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/other/thing.git\n[remote "origin"]\n\turl = ${url}\n`);
  for (const url of ['https://github.com/dima/shop.git', 'https://github.com/dima/shop', 'git@github.com:dima/shop.git',
    'ssh://git@ssh.github.com:443/dima/shop.git', 'https://x-access-token@github.com/dima/shop.git']) {
    await config(url);
    assert.deepEqual(githubOriginOf(dir), { owner: 'dima', repo: 'shop' }, url);
  }
  await config('https://gitlab.com/dima/shop.git');
  assert.equal(githubOriginOf(dir), null);
  assert.equal(githubOriginOf(path.join(dir, 'missing')), null);
});

test('prepareJailDeploy: git pushes with the repo deploy key, never Dima sign-in', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-deploy-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const deployDir = path.join(dir, 'team-deploy');
  const project = path.join(dir, 'shop');
  await mkdir(path.join(project, '.git'), { recursive: true });
  await mkdir(home);
  await writeFile(path.join(home, '.gitconfig'), '[user]\n\tname = Dima\n');
  await writeFile(path.join(project, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/dima/shop.git\n');

  // No key for this repo yet: deploy rights without a git config.
  assert.deepEqual(prepareJailDeploy(project, 2, home, deployDir), { files: [] });

  await mkdir(path.join(deployDir, 'github'), { recursive: true });
  await writeFile(path.join(deployDir, 'github', 'dima__shop'), 'KEY');
  await writeFile(path.join(deployDir, 'github', 'known_hosts'), 'HOSTS');
  const deploy = prepareJailDeploy(project, 2, home, deployDir);
  const gitConfig = path.join(deployDir, 'users', '2', 'gitconfig-dima__shop');
  assert.deepEqual(deploy, {
    gitConfig,
    files: [path.join(deployDir, 'github', 'dima__shop'), path.join(deployDir, 'github', 'known_hosts'), gitConfig],
  });
  const text = readFileSync(gitConfig, 'utf8');
  assert.match(text, new RegExp(`path = ${path.join(home, '.gitconfig')}`));
  // Helpers reset after the include: Dima's osxkeychain helper is gone.
  assert.ok(text.indexOf('helper =') > text.indexOf('[include]'));
  assert.match(text, /\[url "ssh:\/\/git@ssh\.github\.com:443\/dima\/shop\.git"\]/);
  assert.match(text, /insteadOf = https:\/\/github\.com\/dima\/shop\.git/);
  assert.match(text, /sshCommand = ssh -F \/dev\/null -i '[^']*dima__shop' -o IdentitiesOnly=yes/);

  const jailed = jailCommand({ root: project, deploy }, 'claude', ['-p']);
  assert.deepEqual(jailed.args.slice(2), ['/usr/bin/env', `GIT_CONFIG_GLOBAL=${gitConfig}`, 'claude', '-p']);
  // The key, known_hosts and config are readable inside the jail.
  const profile = buildJailProfile({ root: project, deploy }, home, null);
  assert.ok(profile.includes(`(literal "${path.join(deployDir, 'github', 'dima__shop')}")`));
});

test('buildJailProfile: team token closes the keychain, deployers keep ssh', () => {
  const home = '/Users/dima';
  const open = buildJailProfile({ root: '/Users/dima/p' }, home, null);
  assert.match(open, /\(subpath "\/Users\/dima\/Library\/Keychains"\)/);
  assert.ok(!open.includes(SECURITY_TOOL));
  assert.match(open, /\(deny network-outbound \(remote tcp "\*:22"\)\)/);

  const closed = buildJailProfile({ root: '/Users/dima/p', keychainClosed: true }, home, null);
  assert.ok(!closed.includes('Library/Keychains'));
  assert.match(closed, new RegExp(`\\(deny process-exec [^\\n]*\\(literal "${SECURITY_TOOL}"\\)`));

  const deployer = buildJailProfile({ root: '/Users/dima/p', keychainClosed: true, deploy: { files: [] } }, home, null);
  assert.ok(!deployer.includes('"*:22"'));
  // Dima's git sign-in stays blocked for deployers too.
  assert.match(deployer, /git-credential-osxkeychain/);
  // ssh agent of Dima's session is closed to everyone.
  assert.match(deployer, /com\\\.apple\\\.launchd/);
});

test('buildJailProfile: home closed, project open, Dima history closed again', () => {
  const profile = buildJailProfile({ root: '/Users/d/Work/proj "x"' }, '/Users/d', '/Users/d/app');
  assert.match(profile, /\(deny file-read\* file-write\* \(subpath "\/Users\/d"\) \(subpath "\/Volumes"\)\)/);
  assert.match(profile, /\(allow file-read\* file-write\* \(subpath "\/Users\/d\/Work\/proj \\"x\\""\)\)$/);
  assert.match(profile, /\(deny file-read\* \(literal "\/Users\/d\/\.claude\/history\.jsonl"\)/);
  assert.doesNotMatch(profile, /\.claude\\?\.json/, '~/.claude.json holds MCP keys — never opened');
  assert.doesNotMatch(profile, /\(subpath "\/Users\/d\/\.codex"\)/, "Dima's Codex chats — never opened");
  assert.match(profile, /\(subpath "\/Users\/d\/app\/dist-server"\)/);
  assert.doesNotMatch(profile, /\(subpath "\/Users\/d\/app"\)/, 'the app folder holds .env — never opened whole');
  // Own transcripts only: ~/.claude/projects/<cwd with non-alphanumerics → '-'>.
  assert.match(profile, /-Users-d-Work-proj--x-/);

  const readOnly = buildJailProfile({ root: '/Users/d/p', readOnly: true }, '/Users/d', null);
  assert.match(readOnly, /\(allow file-read\* \(subpath "\/Users\/d\/p"\)\)$/);

  assert.deepEqual(jailCommand({ root: '/p' }, '/bin/sh', ['-c', 'ls']).args.slice(-3), ['/bin/sh', '-c', 'ls']);
  assert.equal(jailCommand({ root: '/p' }, '/bin/sh', []).command, SANDBOX_EXEC);
  const instruction = jailInstruction({ root: '/p' });
  assert.match(instruction, /строго внутри папки проекта/);
  assert.match(instruction, /самостоятельно/);
  assert.match(instruction, /Деплой этого проекта выключен/);
  assert.match(instruction, /git push/);
  assert.match(instruction, /AGENTS\.md/, 'project-level exceptions (Sergey publishes his lines)');
  assert.match(instruction, /\/p\./);
  const deployer = jailInstruction({ root: '/p', deploy: { files: [] } });
  assert.match(deployer, /Деплой этого проекта Дима включил/);
  assert.match(deployer, /боевой базы/, 'database, DNS, mailings and payments still wait for Dima');
  assert.doesNotMatch(deployer, /Деплой этого проекта выключен/);
  // Dima's setup: readable, never writable.
  assert.match(profile, /\(deny file-write\* [^\n]*\(literal "\/Users\/d\/\.claude\/settings\.json"\)/);
  assert.match(profile, /\(subpath "\/Users\/d\/\.claude\/skills"\)/);
  assert.match(profile, /\(subpath "\/Users\/d\/\.local\/bin"\)/);
  // Infrastructure: no ssh, no Docker, no loopback except the bridge and Neo3; no keychain sign-ins.
  const net = profile.slice(profile.indexOf('(deny network-outbound (remote tcp "*:22"))'));
  assert.ok(net.indexOf('(deny network-outbound (remote ip "localhost:*"))') < net.indexOf('(allow network-outbound (remote ip "localhost:12809")'),
    'the bridge allow must come after the loopback deny');
  assert.match(profile, /docker\.sock/);
  assert.match(profile, /\(deny process-exec [^\n]*git-credential-osxkeychain"\)/);
  assert.match(profile, /\(deny process-exec [^\n]*\(literal "\/opt\/homebrew\/bin\/gh"\)/);
});

test('the jail really holds: inside the project yes, above it no', { skip: !jailSupported() }, async (t) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-home-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = path.join(home, 'Projects', 'mine');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(home, 'Projects', '.secrets.env'), 'KEY=1\n');
  await writeFile(path.join(project, 'readme.txt'), 'hello\n');

  const { command, args } = {
    command: SANDBOX_EXEC,
    args: ['-p', buildJailProfile({ root: project, userId: 7 }, home, null)],
  };
  const run = (script: string) => spawnSync(command, [...args, '/bin/sh', '-c', script], { cwd: project, encoding: 'utf8' });

  // Dima's MCP keys, Codex chats and other projects' Grok chats stay closed;
  // the teammate's own Codex folder and this project's Grok chats are open.
  await mkdir(path.join(home, '.codex'), { recursive: true });
  await writeFile(path.join(home, '.claude.json'), '{"mcpServers":{}}');
  await writeFile(path.join(home, '.codex', 'history.jsonl'), 'dima\n');
  await writeFile(path.join(home, '.codex', 'auth.json'), '{}');
  const otherGrok = path.join(home, '.grok', 'sessions', encodeURIComponent(path.join(home, 'Projects', 'other')));
  const ownGrok = path.join(home, '.grok', 'sessions', encodeURIComponent(project));
  await mkdir(otherGrok, { recursive: true });
  await mkdir(ownGrok, { recursive: true });
  await writeFile(path.join(otherGrok, 'chat.jsonl'), 'other\n');
  await writeFile(path.join(ownGrok, 'chat.jsonl'), 'own\n');
  const codexHome = prepareCodexHome({ root: project, userId: 7 }, home);
  assert.notEqual(run(`cat ${JSON.stringify(path.join(home, '.claude.json'))}`).status, 0);
  assert.notEqual(run(`cat ${JSON.stringify(path.join(home, '.codex', 'history.jsonl'))}`).status, 0);
  assert.notEqual(run(`cat ${JSON.stringify(path.join(otherGrok, 'chat.jsonl'))}`).status, 0);
  assert.equal(run(`cat ${JSON.stringify(path.join(ownGrok, 'chat.jsonl'))}`).stdout, 'own\n');
  assert.equal(run(`cat ${JSON.stringify(path.join(codexHome, 'auth.json'))}`).stdout, '{}');
  assert.equal(run(`echo x > ${JSON.stringify(path.join(codexHome, 'note'))}`).status, 0);

  // Dima's agent setup: the engine reads it, the teammate cannot change it;
  // engine caches next to it stay writable.
  await mkdir(path.join(home, '.claude', 'skills', 'x'), { recursive: true });
  await mkdir(path.join(home, '.claude', 'todos'), { recursive: true });
  await mkdir(path.join(home, '.local', 'bin'), { recursive: true });
  await mkdir(path.join(home, '.local', 'state'), { recursive: true });
  await writeFile(path.join(home, '.claude', 'settings.json'), '{}');
  await writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'dima\n');
  const at = (...rel: string[]) => JSON.stringify(path.join(home, ...rel));
  assert.equal(run(`cat ${at('.claude', 'settings.json')}`).stdout, '{}');
  assert.equal(run(`cat ${at('.claude', 'CLAUDE.md')}`).stdout, 'dima\n');
  assert.notEqual(run(`echo x > ${at('.claude', 'settings.json')}`).status, 0);
  assert.notEqual(run(`echo x >> ${at('.claude', 'CLAUDE.md')}`).status, 0);
  assert.notEqual(run(`echo x > ${at('.claude', 'settings.json.tmp')} && mv ${at('.claude', 'settings.json.tmp')} ${at('.claude', 'settings.json')}`).status, 0);
  assert.equal(run(`cat ${at('.claude', 'settings.json')}`).stdout, '{}');
  assert.notEqual(run(`echo x > ${at('.claude', 'skills', 'x', 'SKILL.md')}`).status, 0);
  assert.notEqual(run(`mkdir ${at('.claude', 'hooks')}`).status, 0);
  assert.notEqual(run(`echo x > ${at('.local', 'bin', 'claude')}`).status, 0);
  assert.equal(run(`echo x > ${at('.claude', 'todos', 't.json')}`).status, 0);
  assert.equal(run(`echo x > ${at('.local', 'state', 's')}`).status, 0);

  // Local services of the Mac are out of reach.
  assert.notEqual(run('/usr/bin/nc -z -G 2 127.0.0.1 1').status, 0);

  assert.equal(run('cat readme.txt').stdout, 'hello\n');
  assert.equal(run('echo ok > new.txt && cat new.txt').stdout, 'ok\n');
  assert.notEqual(run('cat ../.secrets.env').status, 0);
  assert.notEqual(run('ls ..').status, 0);
  assert.notEqual(run('echo x > ../escape.txt').status, 0);
  assert.equal(spawnSync('/bin/test', ['-e', path.join(home, 'Projects', 'escape.txt')]).status, 1);

  // Read-only jail: reading yes, writing no.
  const ro = buildJailProfile({ root: project, readOnly: true }, home, null);
  assert.equal(execFileSync(SANDBOX_EXEC, ['-p', ro, '/bin/cat', 'readme.txt'], { cwd: project, encoding: 'utf8' }), 'hello\n');
  assert.notEqual(spawnSync(SANDBOX_EXEC, ['-p', ro, '/usr/bin/touch', 'w.txt'], { cwd: project }).status, 0);
});

test('prepareCodexHome: shared sign-in, Dima model settings, only the threads MCP server', async (t) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-codex-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.codex'));
  await writeFile(path.join(home, '.codex', 'auth.json'), '{"token":"t"}');
  await writeFile(path.join(home, '.codex', 'config.toml'), [
    'model = "gpt-x"',
    'notify = ["/bin/echo"]',
    '[projects."/Users/d/secret"]',
    'trust_level = "trusted"',
    '[mcp_servers.telegram]',
    'command = "tg"',
    '[mcp_servers.neo3-threads]',
    'command = "node"',
    'args = ["threads-mcp.js"]',
    '',
  ].join('\n'));
  const dir = prepareCodexHome({ root: '/work/proj', userId: 3 }, home);
  assert.equal(dir, path.join(home, '.cloudcli', 'jail', 'users', '3', 'codex'));
  assert.equal(readFileSync(path.join(dir, 'auth.json'), 'utf8'), '{"token":"t"}');
  const config = readFileSync(path.join(dir, 'config.toml'), 'utf8');
  assert.match(config, /model = "gpt-x"/);
  assert.match(config, /neo3-threads/);
  assert.doesNotMatch(config, /telegram|notify|secret/);
  assert.match(config, /\/work\/proj/);
  // Second run: same folder, link kept.
  assert.equal(prepareCodexHome({ root: '/work/proj', userId: 3 }, home), dir);
});

test('prepareGrokSessionDir: project chat folder exists before the jail starts', async (t) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-grok-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = '/Users/dimasik/Antigravity Project/Tyres-sergey-lines';
  const dir = prepareGrokSessionDir({ root, userId: 3 }, path.join(home, '.grok'));
  assert.equal(dir, path.join(home, '.grok', 'sessions', encodeURIComponent(root)));
  assert.equal(statSync(dir).isDirectory(), true);
  // Idempotent: a second message must not fail because the folder is already there.
  assert.equal(prepareGrokSessionDir({ root, userId: 3 }, path.join(home, '.grok')), dir);
  assert.equal(statSync(path.join(home, '.grok', 'sessions')).isDirectory(), true);
});

test('prepareGeminiHome and sandbox-exec isolate teammate agy from Dima ~/.gemini', async (t) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'user-jail-gemini-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = path.join(home, 'Projects', 'client');
  await mkdir(project, { recursive: true });
  await mkdir(path.join(home, 'Library', 'Keychains'), { recursive: true });
  await writeFile(path.join(home, '.gitconfig'), '[user]\n\tname = Test\n');
  await mkdir(path.join(home, '.gemini', 'antigravity-cli', 'brain', 'dima-secret'), { recursive: true });
  await mkdir(path.join(home, '.gemini', 'config'), { recursive: true });
  await writeFile(path.join(home, '.gemini', 'antigravity-cli', 'brain', 'dima-secret', 'transcript.jsonl'), 'PRIVATE\n');
  await writeFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"windows":{"command":"py"}}}');

  const jail = { root: project, userId: 4 };
  const dir = prepareGeminiHome(jail, {
    home,
    threads: { command: '/usr/local/bin/node', args: ['/app/threads-mcp.js'] },
    teamTelegram: { url: 'http://127.0.0.1:3001/api/team-mcp/telegram', token: 'tok-tg' },
    teamKie: { url: 'http://127.0.0.1:3001/api/team-mcp/kie' },
  });
  assert.equal(dir, jailGeminiHome(jail, home));
  assert.deepEqual(listJailGeminiHomes(home), [path.join(dir, '.gemini')]);

  const mcp = JSON.parse(readFileSync(path.join(dir, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers).sort(), ['kie', 'neo3-threads', 'telegram']);
  assert.equal(mcp.mcpServers.telegram.headers.Authorization, 'Bearer tok-tg');
  assert.equal(mcp.mcpServers.kie.headers.Authorization, 'Bearer tok-tg');
  assert.equal(mcp.mcpServers.windows, undefined);

  const settings = JSON.parse(readFileSync(path.join(dir, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
  assert.equal(settings.allowNonWorkspaceAccess, false);

  const hooks = JSON.parse(readFileSync(path.join(dir, '.gemini', 'config', 'hooks.json'), 'utf8'));
  assert.match(JSON.stringify(hooks), /agy-jail-hooks\.mjs/);

  if (!jailSupported()) return;
  const profile = buildJailProfile({ ...jail, keychainClosed: false }, home, null);
  const run = (script: string) => spawnSync(SANDBOX_EXEC, ['-p', profile, '/bin/sh', '-c', script], { cwd: project, encoding: 'utf8' });

  // Owner's ~/.gemini stays completely closed.
  assert.notEqual(run(`cat ${JSON.stringify(path.join(home, '.gemini', 'config', 'mcp_config.json'))}`).status, 0);
  assert.notEqual(run(`cat ${JSON.stringify(path.join(home, '.gemini', 'antigravity-cli', 'brain', 'dima-secret', 'transcript.jsonl'))}`).status, 0);
  // Teammate's own gemini-home is writable for chats, but its config/hooks are read-only.
  assert.equal(run(`mkdir -p ${JSON.stringify(path.join(dir, '.gemini', 'antigravity-cli', 'brain', 'own'))} && echo ok > ${JSON.stringify(path.join(dir, '.gemini', 'antigravity-cli', 'brain', 'own', 't.jsonl'))}`).status, 0);
  assert.notEqual(run(`echo '{}' > ${JSON.stringify(path.join(dir, '.gemini', 'config', 'hooks.json'))}`).status, 0);
  assert.notEqual(run(`echo '{}' > ${JSON.stringify(path.join(dir, '.gemini', 'config', 'mcp_config.json'))}`).status, 0);
  assert.notEqual(run(`echo '{}' > ${JSON.stringify(path.join(dir, '.gemini', 'antigravity-cli', 'settings.json'))}`).status, 0);
});

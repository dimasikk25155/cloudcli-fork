import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { GeminiMcpProvider } from '@/modules/providers/list/gemini/gemini-mcp.provider.js';
import { GeminiSessionSynchronizer } from '@/modules/providers/list/gemini/gemini-session-synchronizer.provider.js';
import { GeminiSkillsProvider } from '@/modules/providers/list/gemini/gemini-skills.provider.js';

const createTempEnv = async () => {
  const prevHome = process.env.GEMINI_HOME;
  const prevDb = process.env.DATABASE_PATH;
  const root = await mkdtemp(path.join(os.tmpdir(), 'gemini-int-'));
  const geminiHome = path.join(root, 'gemini-home');
  const workspace = path.join(root, 'workspace');
  await mkdir(path.join(geminiHome, 'config'), { recursive: true });
  await mkdir(workspace, { recursive: true });
  process.env.GEMINI_HOME = geminiHome;

  return {
    root,
    geminiHome,
    workspace,
    initDb: async () => {
      closeConnection();
      process.env.DATABASE_PATH = path.join(root, 'auth.db');
      await initializeDatabase();
    },
    cleanup: async () => {
      closeConnection();
      if (prevHome === undefined) delete process.env.GEMINI_HOME;
      else process.env.GEMINI_HOME = prevHome;
      if (prevDb === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = prevDb;
      await rm(root, { recursive: true, force: true });
    },
  };
};

test('GeminiMcpProvider reads serverUrl, skips disabled entries, preserves $typeName, and supports project fallback', async () => {
  const env = await createTempEnv();
  try {
    const mcpConfigPath = path.join(env.geminiHome, 'config', 'mcp_config.json');
    await writeFile(mcpConfigPath, JSON.stringify({
      mcpServers: {
        StitchMCP: {
          $typeName: 'exa.cascade_plugins_pb.CascadePluginCommandTemplate',
          command: '/usr/local/bin/node',
          args: ['/usr/local/bin/npx', '-y', 'mcp-remote'],
        },
        context7: {
          disabled: false,
          serverUrl: 'https://mcp.context7.com/mcp',
        },
        disabledOne: {
          disabled: true,
          command: 'node',
          args: ['off.js'],
        },
      },
    }, null, 2));

    await mkdir(path.join(env.workspace, '.gemini'), { recursive: true });
    await writeFile(path.join(env.workspace, '.gemini', 'settings.json'), JSON.stringify({
      mcpServers: {
        legacyProj: { url: 'https://example.com/mcp' },
      },
    }));

    const mcp = new GeminiMcpProvider();
    const listed = await mcp.listServers({ workspacePath: env.workspace });
    assert.deepEqual(listed.user.map((s) => s.name), ['StitchMCP', 'context7']);
    assert.equal(listed.user[1]?.url, 'https://mcp.context7.com/mcp');
    assert.equal(listed.project[0]?.name, 'legacyProj');

    await mcp.upsertServer({
      name: 'StitchMCP',
      scope: 'user',
      transport: 'stdio',
      command: '/usr/local/bin/node',
      args: ['updated.js'],
      workspacePath: env.workspace,
    });

    const saved = JSON.parse(await readFile(mcpConfigPath, 'utf8'));
    assert.equal(saved.mcpServers.StitchMCP.$typeName, 'exa.cascade_plugins_pb.CascadePluginCommandTemplate');
    assert.deepEqual(saved.mcpServers.StitchMCP.args, ['updated.js']);
    assert.equal(saved.mcpServers.disabledOne.disabled, true);
  } finally {
    await env.cleanup();
  }
});

test('GeminiSkillsProvider lists repo/user/builtin skills and writes global skills to config/skills', async () => {
  const env = await createTempEnv();
  try {
    const repoSkillDir = path.join(env.workspace, '.agents', 'skills', 'repo-helper');
    const userSkillDir = path.join(env.geminiHome, 'config', 'skills', 'user-helper');
    const sysSkillDir = path.join(env.geminiHome, 'antigravity-cli', 'builtin', 'skills', 'sys-helper');
    await mkdir(repoSkillDir, { recursive: true });
    await mkdir(userSkillDir, { recursive: true });
    await mkdir(sysSkillDir, { recursive: true });

    await writeFile(path.join(repoSkillDir, 'SKILL.md'), '---\nname: repo-helper\ndescription: Repo skill\n---\nBody\n');
    await writeFile(path.join(userSkillDir, 'SKILL.md'), '---\nname: user-helper\ndescription: User skill\n---\nBody\n');
    await writeFile(path.join(sysSkillDir, 'SKILL.md'), '---\nname: sys-helper\ndescription: Sys skill\n---\nBody\n');

    const skills = new GeminiSkillsProvider();
    const list = await skills.listSkills({ workspacePath: env.workspace });
    assert.equal(list.some((s) => s.name === 'repo-helper' && s.scope === 'repo' && s.command === '/repo-helper'), true);
    assert.equal(list.some((s) => s.name === 'user-helper' && s.scope === 'user'), true);
    assert.equal(list.some((s) => s.name === 'sys-helper' && s.scope === 'system'), true);

    const added = await skills.addSkills({
      entries: [{
        directoryName: 'added-skill',
        content: '---\nname: added-skill\ndescription: Added\n---\nInstructions\n',
      }],
    });
    assert.equal(added[0]?.scope, 'user');
    assert.equal(added[0]?.sourcePath, path.join(env.geminiHome, 'config', 'skills', 'added-skill', 'SKILL.md'));
  } finally {
    await env.cleanup();
  }
});

test('GeminiSessionSynchronizer indexes CLI & desktop sessions, claims pending rows, skips subagents and /tmp probes', async () => {
  const env = await createTempEnv();
  try {
    await env.initDb();

    const agyCliDir = path.join(env.geminiHome, 'antigravity-cli');
    const agyDesktopDir = path.join(env.geminiHome, 'antigravity');
    await mkdir(agyCliDir, { recursive: true });
    await mkdir(agyDesktopDir, { recursive: true });

    const createSummaryDb = (dir: string) => {
      const db = new Database(path.join(dir, 'conversation_summaries.db'));
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT '',
          preview TEXT NOT NULL DEFAULT '',
          last_modified_time DATETIME NOT NULL,
          workspace_uris TEXT NOT NULL,
          parent_conversation_id TEXT NOT NULL DEFAULT ''
        );
      `);
      return db;
    };

    // Use a non-/tmp path so the test works on Linux (where os.tmpdir() is /tmp,
    // which GeminiSessionSynchronizer intentionally filters out as probe runs).
    const projectPath = '/workspace/gemini-int-project';
    const workspaceUri = JSON.stringify([pathToFileURL(projectPath).toString()]);
    const tmpUri = JSON.stringify([pathToFileURL('/tmp/agy-probe').toString()]);

    const cliDb = createSummaryDb(agyCliDir);
    const insertCli = cliDb.prepare(`
      INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, parent_conversation_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertCli.run('agy-app-1', 'Запуск Gemini в Neo3', 'preview', '2026-12-10T12:00:00Z', workspaceUri, '');
    insertCli.run('agy-cli-2', 'Лимиты Google', 'preview', '2026-12-10T12:01:00Z', workspaceUri, '');
    insertCli.run('agy-tmp-1', 'Probe', 'preview', '2026-12-10T12:02:00Z', tmpUri, '');
    insertCli.run('agy-sub-1', 'Subagent child', 'preview', '2026-12-10T12:03:00Z', workspaceUri, 'agy-app-1');
    cliDb.close();

    const desktopDb = createSummaryDb(agyDesktopDir);
    desktopDb.prepare(`
      INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, parent_conversation_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('agy-desk-1', 'Снег и иней', 'preview', '2026-12-10T12:04:00Z', workspaceUri, '');
    desktopDb.close();

    const writeTranscript = async (baseDir: string, id: string, rawContent = '<USER_REQUEST>\nПривет\n</USER_REQUEST>') => {
      const logsDir = path.join(baseDir, 'brain', id, '.system_generated', 'logs');
      await mkdir(logsDir, { recursive: true });
      const file = path.join(logsDir, 'transcript.jsonl');
      await writeFile(file, `${JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-10T12:00:00Z',
        content: rawContent,
      })}\n`);
      return file;
    };

    const appFile = await writeTranscript(agyCliDir, 'agy-app-1');
    await writeTranscript(agyCliDir, 'agy-cli-2');
    await writeTranscript(agyCliDir, 'agy-tmp-1');
    const subFile = await writeTranscript(agyCliDir, 'agy-sub-1');
    const subPromptFile = await writeTranscript(agyDesktopDir, 'agy-sub-2', 'The following is a <SYSTEM_MESSAGE>...');
    await writeTranscript(agyDesktopDir, 'agy-desk-1');

    sessionsDb.createAppSession('neo3-session-1', 'gemini', projectPath);

    const sync = new GeminiSessionSynchronizer();
    assert.equal(await sync.synchronizeFile(subFile), null);
    assert.equal(await sync.synchronizeFile(subPromptFile), null);
    assert.equal(await sync.synchronizeFile(appFile), 'neo3-session-1');

    const count = await sync.synchronize(new Date('2099-01-01T00:00:00Z'));
    assert.equal(count, 3);

    const all = sessionsDb.getAllSessions();
    assert.equal(all.length, 3);
    const byPid = new Map(all.map((row) => [row.provider_session_id, row]));
    assert.equal(byPid.get('agy-app-1')?.session_id, 'neo3-session-1');
    assert.equal(byPid.get('agy-app-1')?.custom_name, 'Запуск Gemini в Neo3');
    assert.equal(byPid.get('agy-cli-2')?.custom_name, 'Лимиты Google');
    assert.equal(byPid.get('agy-desk-1')?.custom_name, 'Снег и иней');
    assert.equal(byPid.has('agy-tmp-1'), false);
    assert.equal(byPid.has('agy-sub-1'), false);
    assert.equal(byPid.has('agy-sub-2'), false);
  } finally {
    await env.cleanup();
  }
});

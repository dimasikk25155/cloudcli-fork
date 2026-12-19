import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { GeminiSessionsProvider } from '@/modules/providers/list/gemini/gemini-sessions.provider.js';

async function withFakeGeminiHome(
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const prevGeminiHome = process.env.GEMINI_HOME;
  const dir = await mkdtemp(path.join(tmpdir(), 'gemini-subagent-test-'));
  process.env.GEMINI_HOME = dir;
  try {
    await run(dir);
  } finally {
    if (prevGeminiHome === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = prevGeminiHome;
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeTranscript(geminiHome: string, convId: string, rows: unknown[], fileName = 'transcript_full.jsonl'): Promise<string> {
  const logsDir = path.join(geminiHome, 'antigravity-cli', 'brain', convId, '.system_generated', 'logs');
  await mkdir(logsDir, { recursive: true });
  const filePath = path.join(logsDir, fileName);
  await writeFile(filePath, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  return filePath;
}

test('GeminiSessionsProvider: live stream-json normalizes invoke_subagent launch and completes on system_message', async () => {
  await withFakeGeminiHome(async (geminiHome) => {
    const parentId = 'parent-live-1';
    const childId = 'child-live-1';
    const childPath = await writeTranscript(geminiHome, childId, [
      {
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-19T07:39:14Z',
        model: 'gemini-3.5-flash-lite',
        tool_calls: [{ name: 'read_file', args: { Path: '/tmp/foo.ts' } }],
      },
      {
        step_index: 6,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-19T07:39:15Z',
        content: 'Created At: 2026-12-19T10:39:15+03:00\nfile contents',
      },
    ], 'transcript.jsonl');

    const provider = new GeminiSessionsProvider();
    provider.normalizeMessage({
      event: 'init',
      conversation_id: parentId,
      init: { model: 'gemini-4-neon' },
    }, null);

    const active = provider.normalizeMessage({
      event: 'step_update',
      step_update: {
        conversation_id: parentId,
        step_index: 6,
        state: 'ACTIVE',
        step_type: 'subagent',
        tool_name: 'invoke_subagent',
        subagent_info: {
          subagents: [
            {
              type_name: 'research',
              role: 'Тестовый разведчик',
              initial_prompt: 'Check files',
              conversation_id: childId,
              log_uri: pathToFileURL(childPath).href,
            },
          ],
        },
      },
    }, parentId);

    assert.equal(active.length, 1);
    assert.equal(active[0].kind, 'tool_use');
    assert.equal(active[0].toolName, 'invoke_subagent');
    const activeInput = active[0].toolInput as Record<string, unknown>;
    assert.equal(activeInput.description, 'Тестовый разведчик');
    assert.equal(activeInput.subagent_type, 'research');
    assert.equal(activeInput.prompt, 'Check files');
    assert.equal(activeInput.conversationId, childId);

    const launched = provider.normalizeMessage({
      event: 'step_update',
      step_update: {
        conversation_id: parentId,
        step_index: 6,
        state: 'DONE',
        step_type: 'subagent',
        tool_name: 'invoke_subagent',
        subagent_info: {
          subagents: [
            {
              type_name: 'research',
              role: 'Тестовый разведчик',
              initial_prompt: 'Check files',
              conversation_id: childId,
              log_uri: pathToFileURL(childPath).href,
            },
          ],
        },
      },
    }, parentId);

    assert.equal(launched.length, 1);
    assert.equal(launched[0].kind, 'tool_result');
    assert.deepEqual((launched[0] as any).toolUseResult, {
      isAsync: true,
      status: 'async_launched',
      resolvedModel: 'gemini-4-neon',
      conversationId: childId,
    });

    // Parent transcript now records the subagent's reply message.
    await writeTranscript(geminiHome, parentId, [
      {
        step_index: 10,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2026-12-19T07:39:18Z',
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-19T07:39:16Z sender=${childId} priority=MESSAGE_PRIORITY_HIGH content=PONG\n</SYSTEM_MESSAGE>`,
      },
    ]);

    const settled = provider.normalizeMessage({
      event: 'step_update',
      step_update: {
        conversation_id: parentId,
        step_index: 10,
        state: 'DONE',
        step_type: 'system_message',
      },
    }, parentId);

    const childCall = settled.find((m) => m.kind === 'tool_use' && m.parentToolUseId === active[0].toolId);
    const notif = settled.find((m) => m.kind === 'task_notification');
    assert.ok(childCall, 'subagent child tool should attach to parent call');
    assert.equal(childCall.toolName, 'read_file');
    assert.ok(notif, 'task_notification should close the async crab');
    assert.equal(notif.toolId, active[0].toolId);
    assert.equal(notif.status, 'completed');
    assert.equal(notif.summary, 'PONG');
    assert.equal((notif.usage as any)?.toolUses, 1);
  });
});

test('GeminiSessionsProvider: fetchHistory hydrates invoke_subagent child tools and completion notification', async () => {
  await withFakeGeminiHome(async (geminiHome) => {
    const parentId = 'parent-hist-1';
    const childId = 'child-hist-1';
    const childPath = await writeTranscript(geminiHome, childId, [
      {
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-19T07:39:14Z',
        model: 'gemini-3.5-flash-lite',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'git status' } }],
      },
      {
        step_index: 6,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-19T07:39:15Z',
        content: 'Created At: 2026-12-19T10:39:15+03:00\nclean',
      },
    ], 'transcript.jsonl');

    await writeTranscript(geminiHome, parentId, [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-19T07:39:03Z',
        content: '<USER_REQUEST>\nПроверь статус\n</USER_REQUEST>',
      },
      {
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-19T07:39:05Z',
        model: 'gemini-4-neon-low',
        tool_calls: [
          {
            name: 'invoke_subagent',
            args: {
              Model: 'flash_lite',
              Prompt: 'Check git status',
              Role: 'Проверка репозитория',
              TypeName: 'research',
            },
          },
        ],
      },
      {
        step_index: 6,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-19T07:39:10Z',
        content: `Created At: 2026-12-19T10:39:10+03:00\nCreated the following subagent:\n${JSON.stringify({
          conversationId: childId,
          logAbsoluteUri: pathToFileURL(childPath).href,
        })}`,
      },
      {
        step_index: 10,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2026-12-19T07:39:18Z',
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-19T07:39:16Z sender=${childId} priority=MESSAGE_PRIORITY_HIGH content=Всё чисто\n</SYSTEM_MESSAGE>`,
      },
    ]);

    const provider = new GeminiSessionsProvider();
    const { messages } = await provider.fetchHistory(parentId);

    const toolUse = messages.find((m) => m.kind === 'tool_use' && m.toolName === 'invoke_subagent');
    const notif = messages.find((m) => m.kind === 'task_notification');
    assert.ok(toolUse, 'invoke_subagent tool_use should be present');
    assert.equal((toolUse.toolInput as any).description, 'Проверка репозитория');
    assert.equal((toolUse.toolInput as any).subagent_type, 'research');
    assert.equal((toolUse.toolResult as any)?.toolUseResult?.isAsync, true);
    assert.equal((toolUse.toolResult as any)?.toolUseResult?.resolvedModel, 'gemini-3.5-flash-lite');
    const subTools = toolUse.subagentTools as Array<Record<string, unknown>> | undefined;
    assert.equal(subTools?.length, 1);
    assert.equal(subTools?.[0]?.toolName, 'run_command');

    assert.ok(notif, 'task_notification should be hydrated from SYSTEM_MESSAGE');
    assert.equal(notif.toolId, toolUse.toolId);
    assert.equal(notif.status, 'completed');
    assert.equal(notif.summary, 'Всё чисто');
    assert.equal((notif.usage as any)?.toolUses, 1);
    assert.equal((notif.usage as any)?.durationMs, 11_000);
  });
});

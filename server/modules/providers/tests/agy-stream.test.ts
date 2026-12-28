import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// eslint-disable-next-line boundaries/no-unknown -- CLI entry wrapper sits outside server/modules boundary elements
import {
  abortGeminiSession,
  buildAgyArgs,
  buildAgyProcessEnv,
  isTransientGeminiFailure,
  spawnGemini,
} from '../../../gemini-cli.js';
import { appendImagesInputTag } from '../../../shared/image-attachments.js';
import { resolveGeminiJailHomeForConversation } from '../../../shared/user-jail.js';
import { providerModelsService } from '../index.js';
import { GeminiSessionsProvider, readGeminiSessionBudget } from '../list/gemini/gemini-sessions.provider.js';

const provider = new GeminiSessionsProvider();

test('agy args are the official headless flags, not the retired gemini CLI', () => {
  assert.deepEqual(buildAgyArgs({
    prompt: 'hi',
    model: 'gemini-4-hydrogen',
    effort: 'high',
    permissionMode: 'plan',
    conversationId: null,
  }), [
    '-p', 'hi',
    '--output-format', 'stream-json',
    '--mode', 'plan',
    '--model', 'gemini-4-hydrogen',
    '--effort', 'high',
  ]);

  assert.deepEqual(buildAgyArgs({
    prompt: 'go',
    model: 'gemini-4-hydrogen',
    effort: 'low',
    permissionMode: 'bypassPermissions',
    conversationId: 'conv-1',
  }), [
    '-p', 'go',
    '--output-format', 'stream-json',
    '--dangerously-skip-permissions',
    '--model', 'gemini-4-hydrogen',
    '--effort', 'low',
    '--conversation', 'conv-1',
  ]);
});

test('the Gemini 4 chip becomes --model plus --effort, and an old suffixed id keeps its level', () => {
  const omitted = buildAgyArgs({
    prompt: 'hi',
    model: '',
    effort: 'default',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(omitted[omitted.indexOf('--model') + 1], 'gemini-4-neon');
  assert.equal(omitted[omitted.indexOf('--effort') + 1], 'high');

  const neonDefault = buildAgyArgs({
    prompt: 'hi',
    model: 'gemini-4-neon',
    effort: 'default',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(neonDefault[neonDefault.indexOf('--model') + 1], 'gemini-4-neon');
  assert.equal(neonDefault[neonDefault.indexOf('--effort') + 1], 'high');

  const untouched = buildAgyArgs({
    prompt: 'hi',
    model: 'gemini-4-hydrogen',
    effort: 'default',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(untouched[untouched.indexOf('--model') + 1], 'gemini-4-hydrogen');
  assert.equal(untouched[untouched.indexOf('--effort') + 1], 'high');

  const legacy = buildAgyArgs({
    prompt: 'hi',
    model: 'gemini-4-hydrogen-low',
    effort: 'default',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(legacy[legacy.indexOf('--model') + 1], 'gemini-4-hydrogen');
  assert.equal(legacy[legacy.indexOf('--effort') + 1], 'low');

  const chipWins = buildAgyArgs({
    prompt: 'hi',
    model: 'gemini-4-hydrogen-low',
    effort: 'xhigh',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(chipWins[chipWins.indexOf('--effort') + 1], 'xhigh');

  const otherFamily = buildAgyArgs({
    prompt: 'hi',
    model: 'claude-opus',
    effort: 'default',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(otherFamily[otherFamily.indexOf('--model') + 1], 'claude-opus');
  assert.equal(otherFamily.includes('--effort'), false);

  const otherWithChip = buildAgyArgs({
    prompt: 'hi',
    model: 'claude-opus',
    effort: 'medium',
    permissionMode: 'plan',
    conversationId: null,
  });
  assert.equal(otherWithChip[otherWithChip.indexOf('--model') + 1], 'claude-opus');
  assert.equal(otherWithChip[otherWithChip.indexOf('--effort') + 1], 'medium');
});

test('Opus Orchestrator presets pass --model gemini-pro-orchestrator + --settings without --effort', () => {
  const heliumDefault = buildAgyArgs({
    prompt: 'plan and build',
    model: 'gemini-pro-orchestrator-opus-helium',
    effort: 'default',
    permissionMode: 'bypassPermissions',
    conversationId: null,
  });
  assert.equal(heliumDefault[heliumDefault.indexOf('--model') + 1], 'gemini-pro-orchestrator');
  assert.equal(heliumDefault.includes('--effort'), false);
  const heliumSettings = JSON.parse(heliumDefault[heliumDefault.indexOf('--settings') + 1]);
  assert.deepEqual(heliumSettings, {
    orchestrator: {
      planner: 'claude-opus-5-5-medium',
      executor: 'gemini-helium-high',
    },
  });

  const neonHighOpus56 = buildAgyArgs({
    prompt: 'hard task',
    model: 'gemini-pro-orchestrator-opus-neon',
    effort: 'high',
    permissionMode: 'bypassPermissions',
    conversationId: 'conv-42',
    catalogOptions: [
      {
        value: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        effort: { default: 'high', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      },
      {
        value: 'claude-opus-5-6',
        label: 'Claude Opus 5.6',
        effort: { default: 'high', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      },
      {
        value: 'gemini-4-neon',
        label: 'Gemini Neon',
        effort: { default: 'high', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      },
    ],
  });
  assert.equal(neonHighOpus56[neonHighOpus56.indexOf('--model') + 1], 'gemini-pro-orchestrator');
  assert.equal(neonHighOpus56.includes('--effort'), false);
  assert.equal(neonHighOpus56[neonHighOpus56.indexOf('--conversation') + 1], 'conv-42');
  const neonSettings = JSON.parse(neonHighOpus56[neonHighOpus56.indexOf('--settings') + 1]);
  assert.deepEqual(neonSettings, {
    orchestrator: {
      planner: 'claude-opus-5-6-high',
      executor: 'gemini-4-neon-high',
    },
  });
});

test('agy stream shows the live answer once and keeps the conversation id', () => {
  const created = provider.normalizeMessage({
    event: 'init',
    conversation_id: 'conv-1',
    init: { model: 'gemini-4-hydrogen-low' },
  }, null);
  assert.equal(created[0]?.kind, 'session_created');
  assert.equal(created[0]?.newSessionId, 'conv-1');

  const live = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: 'conv-1', state: 'ACTIVE', step_type: 'agent_response', text_delta: 'ok' },
  }, 'conv-1');
  assert.equal(live[0]?.kind, 'stream_delta');
  assert.equal(live[0]?.content, 'ok');

  const done = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: 'conv-1', state: 'DONE', step_type: 'user_input' },
  }, 'conv-1');
  assert.deepEqual(done, []);

  const result = provider.normalizeMessage({
    event: 'result',
    result: { conversation_id: 'conv-1', status: 'SUCCESS', response: 'ok\n' },
  }, 'conv-1');
  assert.deepEqual(result, []);
});

test('agy stream separates back-to-back agent_response steps and falls back when text arrives only on DONE or result', () => {
  const convId = 'conv-step-sep';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convId,
    init: { model: 'gemini-4-neon' },
  }, null);

  const first = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Шаг 1.' },
  }, convId);
  assert.deepEqual(first.map((m) => m.kind), ['stream_delta']);

  const second = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Шаг 2.' },
  }, convId);
  assert.deepEqual(second.map((m) => m.kind), ['stream_end', 'stream_delta']);
  assert.equal(second[1]?.content, 'Шаг 2.');

  const doneOnly = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: 3, state: 'DONE', step_type: 'agent_response', text: 'Итог шага 3.' },
  }, convId);
  assert.deepEqual(doneOnly.map((m) => m.kind), ['stream_delta', 'stream_end']);
  assert.equal(doneOnly[0]?.content, 'Итог шага 3.');

  // Fresh turn where only result.response arrives (no text_delta at all).
  const convResultOnly = 'conv-result-only';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convResultOnly,
    init: { model: 'gemini-4-neon' },
  }, null);
  const resOnly = provider.normalizeMessage({
    event: 'result',
    result: { conversation_id: convResultOnly, status: 'SUCCESS', response: 'Финальный ответ.' },
  }, convResultOnly);
  assert.deepEqual(resOnly.map((m) => m.kind), ['stream_delta', 'stream_end']);
  assert.equal(resOnly[0]?.content, 'Финальный ответ.');

  // Interrupted previous run (no `result` event): next `init` must reset open stream/thinking/tool state.
  const convInterrupted = 'conv-interrupted-reset';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convInterrupted,
    init: { model: 'gemini-4-neon' },
  }, null);
  provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convInterrupted, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', thinking_delta: 'Stale thinking', text_delta: 'Обрыв' },
  }, convInterrupted);
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convInterrupted,
    init: { model: 'gemini-4-neon' },
  }, convInterrupted);
  const afterReset = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convInterrupted, step_index: 5, state: 'DONE', step_type: 'agent_response', text: 'Новый ход.' },
  }, convInterrupted);
  assert.deepEqual(afterReset.map((m) => m.kind), ['stream_delta', 'stream_end']);
  assert.equal(afterReset[0]?.content, 'Новый ход.');
});

test('a failed agy turn surfaces the error text and never echoes partial assistant prose', () => {
  const failed = provider.normalizeMessage({
    event: 'result',
    result: { status: 'ERROR', response: 'quota' },
  }, 'conv-1');
  assert.equal(failed[0]?.kind, 'error');
  assert.equal(failed[0]?.content, 'quota');

  // Partial-response failure (exit code 3): `result.response` carries earlier
  // assistant text while `result.error` carries the actual failure reason.
  const convSafety = 'conv-safety-partial';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convSafety,
    init: { model: 'gemini-4-neon' },
  }, null);
  provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convSafety,
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'agent_response',
      text_delta: 'Сейчас посмотрю скриншот и разберу, что это за ошибка.',
    },
  }, convSafety);
  const stepErr = provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convSafety,
      step_index: 1,
      state: 'ERROR',
      step_type: 'agent_response',
      error_message: 'transport error (InvalidArgument, HTTP 400): The response was blocked by content safety filters.',
    },
  }, convSafety);
  assert.equal(stepErr[0]?.kind, 'stream_end');

  const safetyResult = provider.normalizeMessage({
    event: 'result',
    result: {
      conversation_id: convSafety,
      status: 'ERROR',
      response: 'Сейчас посмотрю скриншот и разберу, что это за ошибка.',
      error: 'The response was blocked by content safety filters.',
      finished_reason: 'error',
    },
  }, convSafety);
  assert.equal(safetyResult.length, 1);
  assert.equal(safetyResult[0]?.kind, 'error');
  assert.match(String(safetyResult[0]?.content), /Фильтр безопасности Google/);
  assert.doesNotMatch(String(safetyResult[0]?.content), /Сейчас посмотрю скриншот/);

  // Even if `result.error` is omitted after streamed assistant text, prefer step error
  // or status rather than repeating assistant prose inside an error banner.
  const convStepOnly = 'conv-step-err-only';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convStepOnly,
    init: { model: 'gemini-4-neon' },
  }, null);
  provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convStepOnly,
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'agent_response',
      text_delta: 'Начинаю работу.',
    },
  }, convStepOnly);
  provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convStepOnly,
      step_index: 1,
      state: 'ERROR',
      step_type: 'agent_response',
      error_message: 'upstream model rejected request',
    },
  }, convStepOnly);
  const stepFallbackResult = provider.normalizeMessage({
    event: 'result',
    result: {
      conversation_id: convStepOnly,
      status: 'ERROR',
      response: 'Начинаю работу.',
    },
  }, convStepOnly);
  assert.equal(stepFallbackResult[0]?.kind, 'error');
  assert.equal(stepFallbackResult[0]?.content, 'upstream model rejected request');

  // If neither `result.error` nor `step_update.error_message` arrived after text was
  // streamed, fall back to `finished_reason`/status instead of echoing `result.response`.
  const convNoErrText = 'conv-no-err-after-text';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convNoErrText,
    init: { model: 'gemini-4-neon' },
  }, null);
  provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convNoErrText,
      step_index: 1,
      state: 'DONE',
      step_type: 'agent_response',
      text: 'Уже отправленный текст.',
    },
  }, convNoErrText);
  const statusOnly = provider.normalizeMessage({
    event: 'result',
    result: {
      conversation_id: convNoErrText,
      status: 'ERROR',
      response: 'Уже отправленный текст.',
      finished_reason: 'safety_error',
    },
  }, convNoErrText);
  assert.equal(statusOnly[0]?.kind, 'error');
  assert.equal(statusOnly[0]?.content, 'safety_error');
});

test('agy stream emits thinking, tool_use/tool_result, token_budget, and denied_actions errors', () => {
  const convId = 'conv-stream-rich';
  provider.normalizeMessage({
    event: 'init',
    conversation_id: convId,
    init: { model: 'gemini-4-carbon' },
  }, null);

  // Thinking deltas buffer until text_delta arrives so the UI gets one thinking block
  assert.deepEqual(provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: 3, state: 'ACTIVE', step_type: 'agent_response', thinking_delta: 'Check ' },
  }, convId), []);

  const textMsgs = provider.normalizeMessage({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: 3, state: 'ACTIVE', step_type: 'agent_response', thinking_delta: 'files.', text_delta: 'Привет' },
  }, convId);
  assert.equal(textMsgs[0]?.kind, 'thinking');
  assert.equal(textMsgs[0]?.content, 'Check files.');
  assert.equal(textMsgs[1]?.kind, 'stream_delta');
  assert.equal(textMsgs[1]?.content, 'Привет');

  const doneText = provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: 3,
      state: 'DONE',
      step_type: 'agent_response',
      usage: { input_tokens: 1000, cache_read_tokens: 4000, output_tokens: 200 },
    },
  }, convId);
  assert.equal(doneText[0]?.kind, 'stream_end');
  assert.equal(doneText[1]?.kind, 'status');
  assert.equal(doneText[1]?.text, 'token_budget');
  assert.equal((doneText[1]?.tokenBudget as Record<string, unknown>)?.used, 5200);
  assert.equal((doneText[1]?.tokenBudget as Record<string, unknown>)?.total, 1_000_000);

  // Active -> Done tool sequence should emit tool_use once and then tool_result
  const toolStart = provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: 4,
      state: 'ACTIVE',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'pwd' } },
    },
  }, convId);
  assert.equal(toolStart.length, 1);
  assert.equal(toolStart[0]?.kind, 'tool_use');
  assert.equal(toolStart[0]?.toolName, 'run_command');

  const toolEnd = provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: 4,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: { name: 'run_command', output: '/tmp/ok' },
    },
  }, convId);
  assert.equal(toolEnd.length, 1);
  assert.equal(toolEnd[0]?.kind, 'tool_result');
  assert.equal(toolEnd[0]?.toolId, toolStart[0]?.toolId);
  assert.equal(toolEnd[0]?.content, '/tmp/ok');
  assert.equal(toolEnd[0]?.isError, false);

  // Fast tool error without prior ACTIVE event should synthesize tool_use + isError tool_result
  const fastError = provider.normalizeMessage({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: 5,
      state: 'ERROR',
      step_type: 'tool',
      tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Path: '/missing' }, error: { message: 'file does not exist' } },
    },
  }, convId);
  assert.equal(fastError.length, 2);
  assert.equal(fastError[0]?.kind, 'tool_use');
  assert.equal(fastError[1]?.kind, 'tool_result');
  assert.equal(fastError[1]?.isError, true);
  assert.equal(fastError[1]?.content, 'file does not exist');

  // Denied actions with empty response surface a clear headless error
  const denied = provider.normalizeMessage({
    event: 'result',
    result: {
      conversation_id: convId,
      status: 'SUCCESS',
      response: '',
      denied_actions: [{ action: 'command', display_name: 'Bash' }],
    },
  }, convId);
  assert.equal(denied[0]?.kind, 'error');
  assert.match(String(denied[0]?.content), /Bash/);
});

test('fetchHistory and readGeminiSessionBudget parse agy transcript_full.jsonl safely', async () => {
  const prevHome = process.env.GEMINI_HOME;
  const tmpHome = await mkdtemp(path.join(os.tmpdir(), 'agy-history-'));
  process.env.GEMINI_HOME = tmpHome;

  try {
    const convId = 'conv-hist-1';
    const logsDir = path.join(tmpHome, 'antigravity-cli', 'brain', convId, '.system_generated', 'logs');
    await mkdir(logsDir, { recursive: true });
    const rows = [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-10T12:00:00Z',
        content: `<USER_REQUEST>\n<agent_brief>hidden</agent_brief>\n${appendImagesInputTag('Проверь статус', [{ path: '/tmp/pic.png', name: 'pic.png' }])}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nignored\n</ADDITIONAL_METADATA>`,
      },
      {
        step_index: 1,
        source: 'SYSTEM_SDK',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2026-12-10T12:00:01Z',
        content: 'system prompt',
      },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-10T12:00:02Z',
        model: 'gemini-4-neon-high',
        input_tokens: 1500,
        cache_read_tokens: 30000,
        output_tokens: 250,
        thinking: 'Checking git status first',
        content: 'Смотрю статус.',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'git status' } }],
      },
      {
        step_index: 3,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-10T12:00:03Z',
        content: 'Created At: 2026-12-10T15:00:03+03:00\nCompleted At: 2026-12-10T15:00:03+03:00\nCommand exited with code 0.\n\nclean',
      },
      {
        step_index: 4,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'ERROR',
        created_at: '2026-12-10T12:00:04Z',
        model: 'gemini-4-neon-high',
        content: 'Перехожу к следующему шагу.',
        error: 'transport error (InvalidArgument, HTTP 400): The response was blocked by content safety filters.: FAILED_PRECONDITION (code 400): The response was blocked by content safety filters.',
      },
    ];
    await writeFile(path.join(logsDir, 'transcript_full.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);

    const history = await provider.fetchHistory(convId);
    assert.equal(history.total, 6);
    assert.equal(history.messages[0]?.role, 'user');
    assert.equal(history.messages[0]?.content, 'Проверь статус');
    assert.deepEqual(history.messages[0]?.images, [{ path: '/tmp/pic.png', name: 'pic.png' }]);
    assert.equal(history.messages[1]?.kind, 'thinking');
    assert.equal(history.messages[1]?.content, 'Checking git status first');
    assert.equal(history.messages[2]?.role, 'assistant');
    assert.equal(history.messages[2]?.content, 'Смотрю статус.');
    assert.equal(history.messages[3]?.kind, 'tool_use');
    assert.equal(history.messages[3]?.toolName, 'run_command');
    assert.equal(history.messages[3]?.toolResult?.isError, false);
    assert.match(String(history.messages[3]?.toolResult?.content), /clean/);
    assert.equal(history.messages[4]?.role, 'assistant');
    assert.equal(history.messages[4]?.content, 'Перехожу к следующему шагу.');
    assert.equal(history.messages[5]?.kind, 'error');
    assert.match(String(history.messages[5]?.content), /Фильтр безопасности Google/);

    const budget = await readGeminiSessionBudget(convId);
    assert.equal(budget.used, 31750);
    assert.equal(budget.total, 1_000_000);
    assert.equal(budget.inputTokens, 31500);
    assert.equal(budget.outputTokens, 250);

    const missing = await readGeminiSessionBudget('../escape');
    assert.deepEqual(missing, { used: null });
  } finally {
    if (prevHome === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = prevHome;
    await rm(tmpHome, { recursive: true, force: true });
  }
});

test('buildAgyProcessEnv isolates HOME, sets NEO3_JAIL_ROOT for jailed runs, and wires Claude project memory dir', () => {
  const env = buildAgyProcessEnv(
    { PATH: '/usr/bin', HOME: '/Users/dima', GEMINI_HOME: '/Users/dima/.gemini' },
    { jail: { root: '/Users/dima/Projects/app', userId: 4 }, senderNote: 'Этот ход отправил тиммейт с логином volkodav' },
    {},
    '/Users/dima/.cloudcli/jail/users/4/gemini-home',
  );
  assert.equal(env.HOME, '/Users/dima/.cloudcli/jail/users/4/gemini-home');
  assert.equal(env.GEMINI_HOME, undefined);
  assert.equal(env.NEO3_JAIL_ROOT, '/Users/dima/Projects/app');
  assert.equal(env.NEO3_CLAUDE_PROJECT_MEMORY_DIR, '/Users/dima/.claude/projects/-Users-dima-Projects-app/memory');
  assert.match(String(env.NEO3_SENDER_NOTE), /строго внутри папки проекта/);
  assert.match(String(env.NEO3_SENDER_NOTE), /volkodav/);

  // Admin resuming a teammate's Gemini chat: keeps teammate HOME for conversation lookup,
  // drops NEO3_JAIL_ROOT, and still points memory at the owner's ~/.claude/projects/<key>/memory.
  const adminResumeEnv = buildAgyProcessEnv(
    { PATH: '/usr/bin', HOME: '/Users/dima', GEMINI_HOME: '/Users/dima/.gemini' },
    { cwd: '/Users/dima/Projects/app', senderNote: 'Этот ход отправил админ Neo3' },
    {},
    '/Users/dima/.cloudcli/jail/users/4/gemini-home',
  );
  assert.equal(adminResumeEnv.HOME, '/Users/dima/.cloudcli/jail/users/4/gemini-home');
  assert.equal(adminResumeEnv.NEO3_JAIL_ROOT, undefined);
  assert.equal(adminResumeEnv.NEO3_CLAUDE_PROJECT_MEMORY_DIR, '/Users/dima/.claude/projects/-Users-dima-Projects-app/memory');
  assert.match(String(adminResumeEnv.NEO3_SENDER_NOTE), /админ Neo3/);
});

test('resolveGeminiJailHomeForConversation finds teammate gemini-home by jsonlPath or disk fallback', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-jail-lookup-'));
  t.after(() => rm(home, { recursive: true, force: true }));

  const jailHome = path.join(home, '.cloudcli', 'jail', 'users', '4', 'gemini-home');
  const jailConvDir = path.join(jailHome, '.gemini', 'antigravity-cli', 'conversations');
  const ownerConvDir = path.join(home, '.gemini', 'antigravity-cli', 'conversations');
  await mkdir(jailConvDir, { recursive: true });
  await mkdir(ownerConvDir, { recursive: true });

  await writeFile(path.join(jailConvDir, 'conv-team-1.db'), '');
  await writeFile(path.join(ownerConvDir, 'conv-owner-1.db'), '');

  const jsonl = path.join(jailHome, '.gemini', 'antigravity-cli', 'brain', 'conv-team-1', '.system_generated', 'logs', 'transcript_full.jsonl');
  assert.equal(resolveGeminiJailHomeForConversation('conv-team-1', { home, jsonlPath: jsonl }), jailHome);
  assert.equal(resolveGeminiJailHomeForConversation('conv-team-1', { home }), jailHome);
  assert.equal(resolveGeminiJailHomeForConversation('conv-owner-1', { home }), null);
  assert.equal(resolveGeminiJailHomeForConversation('conv-missing', { home }), null);
  assert.equal(resolveGeminiJailHomeForConversation('../escape', { home }), null);
});

test('agy-jail-hooks.mjs stays inside NEO3_JAIL_ROOT, loads MEMORY.md + distinct CLAUDE.md, and scopes Keychain guard to jailed runs', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-jail-hook-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parentClaude = path.join(root, 'CLAUDE.md');
  const project = path.join(root, 'project');
  const projectSym = path.join(root, 'project-sym');
  const projectStub = path.join(root, 'project-stub');
  const memDir = path.join(root, 'memory');
  await mkdir(project, { recursive: true });
  await mkdir(projectSym, { recursive: true });
  await mkdir(projectStub, { recursive: true });
  await mkdir(memDir, { recursive: true });

  await writeFile(parentClaude, 'SECRET PARENT RULES\n');
  await writeFile(path.join(project, 'AGENTS.md'), 'NATIVE AGENTS RULES\n');
  await writeFile(path.join(project, 'CLAUDE.md'), '@AGENTS.md\n\nPROJECT ONLY RULES\n');

  await writeFile(path.join(projectSym, 'CLAUDE.md'), 'SYMLINKED RULES\n');
  await symlink(path.join(projectSym, 'CLAUDE.md'), path.join(projectSym, 'AGENTS.md'));

  await writeFile(path.join(projectStub, 'AGENTS.md'), 'REAL AGENTS RULES\n');
  await writeFile(path.join(projectStub, 'CLAUDE.md'), '@AGENTS.md\n');

  await writeFile(path.join(memDir, 'MEMORY.md'), '- [Rule](rule-one.md) — never run backtests before research\n');
  await writeFile(path.join(memDir, 'rule-one.md'), 'Details of rule one\n');

  const hookPath = path.resolve(process.cwd(), 'scripts/hooks/agy-jail-hooks.mjs');
  const invoke = (event: string, payload: unknown, extraEnv: Record<string, string | undefined> = {}) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      NEO3_JAIL_ROOT: project,
      NEO3_CLAUDE_PROJECT_MEMORY_DIR: memDir,
      ...extraEnv,
    };
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete env[k];
    }
    const res = spawnSync(process.execPath, [hookPath, event], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env: env as NodeJS.ProcessEnv,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout || '{}');
  };

  // Distinct CLAUDE.md alongside AGENTS.md is injected, plus MEMORY.md and topic file listing
  const started = invoke('session-start', { workspacePaths: [project] });
  const injectedText = JSON.stringify(started);
  assert.match(injectedText, /PROJECT ONLY RULES/);
  assert.doesNotMatch(injectedText, /SECRET PARENT RULES/);
  assert.match(injectedText, /never run backtests before research/);
  assert.match(injectedText, /rule-one\.md/);

  // Symlinked AGENTS.md -> CLAUDE.md is skipped (already loaded natively by agy)
  const startedSym = invoke('session-start', { workspacePaths: [projectSym] }, { NEO3_JAIL_ROOT: projectSym });
  assert.doesNotMatch(JSON.stringify(startedSym), /SYMLINKED RULES/);

  // Pure @AGENTS.md stub CLAUDE.md is skipped
  const startedStub = invoke('session-start', { workspacePaths: [projectStub] }, { NEO3_JAIL_ROOT: projectStub });
  assert.doesNotMatch(JSON.stringify(startedStub), /PROJECT RULES from/);

  const preInv = invoke('pre-invocation', { invocationNum: 0 }, { NEO3_SENDER_NOTE: 'JAIL NOTE' });
  assert.match(JSON.stringify(preInv), /JAIL NOTE/);
  assert.match(JSON.stringify(preInv), /МСК/);

  const blocked = invoke('pre-tool', {
    toolCall: { name: 'run_command', args: { CommandLine: 'security find-generic-password -s foo' } },
  });
  assert.equal(blocked.decision, 'deny');

  // Admin resuming in teammate home (no NEO3_JAIL_ROOT): Keychain guard does not block admin
  const adminAllowed = invoke('pre-tool', {
    toolCall: { name: 'run_command', args: { CommandLine: 'security find-generic-password -s foo' } },
  }, { NEO3_JAIL_ROOT: undefined });
  assert.equal(adminAllowed.decision, 'allow');

  const allowed = invoke('pre-tool', {
    toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
  });
  assert.equal(allowed.decision, 'allow');
});

function createFakeAgyChild(run: (child: EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; killed: boolean; kill: () => boolean }) => void) {
  const emitter = new EventEmitter();
  const child = Object.assign(emitter, {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    killed: false,
    kill() {
      child.killed = true;
      setImmediate(() => emitter.emit('close', null));
      return true;
    },
  });
  setImmediate(() => run(child));
  return child;
}

test('isTransientGeminiFailure distinguishes EOF/proxy drops from permanent auth or CLI errors', () => {
  assert.equal(isTransientGeminiFailure({
    code: 1,
    stderr: 'Error: Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF',
  }), true);
  assert.equal(isTransientGeminiFailure({ code: 1, stderr: 'dial tcp 127.0.0.1:12809: connect: connection refused' }), true);
  assert.equal(isTransientGeminiFailure({ code: 1, stderr: '' }), true);
  assert.equal(isTransientGeminiFailure({ code: 1, stderr: 'Error: 401 Unauthorized — login required' }), false);
  assert.equal(isTransientGeminiFailure({ code: 1, stderr: 'User location is not supported for the API use.' }), false);
  assert.equal(isTransientGeminiFailure({ code: 3, resultError: 'The response was blocked by content safety filters.' }), false);
  assert.equal(isTransientGeminiFailure({ code: 1, resultError: 'invalid model selection (--model "bad")' }), false);
  assert.equal(isTransientGeminiFailure({ code: 127, stderr: 'command not found' }), false);
});

test('spawnGemini retries startup EOF transparently with the same prompt and finishes with exitCode 0', async () => {
  const spawnedArgs: string[][] = [];
  const sent: Array<Record<string, unknown>> = [];
  let calls = 0;

  await spawnGemini('Проверь рекламу', {
    cwd: process.cwd(),
    model: 'gemini-4-neon',
    effort: 'high',
    maxAttempts: 3,
    retryDelaysMs: [10, 10],
    proxyWaitMs: 0,
    _spawnFn: (_cmd: string, args: string[]) => {
      spawnedArgs.push(args);
      calls += 1;
      if (calls === 1) {
        return createFakeAgyChild((child) => {
          child.stderr.write('Error: Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF\n');
          child.emit('close', 1);
        });
      }
      return createFakeAgyChild((child) => {
        child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'conv-retry-1', init: { model: 'gemini-4-neon' } })}\n`);
        child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-retry-1', step_index: 1, state: 'DONE', step_type: 'agent_response', text: 'Готово!' } })}\n`);
        child.stdout.write(`${JSON.stringify({ event: 'result', result: { conversation_id: 'conv-retry-1', status: 'SUCCESS', response: 'Готово!' } })}\n`);
        child.emit('close', 0);
      });
    },
  }, {
    send: (msg: Record<string, unknown>) => sent.push(msg),
    setSessionId: () => {},
  });

  assert.equal(calls, 2);
  // Both attempts used the original prompt without --conversation (startup failure before init).
  assert.equal(spawnedArgs[0][spawnedArgs[0].indexOf('-p') + 1], 'Проверь рекламу');
  assert.equal(spawnedArgs[1][spawnedArgs[1].indexOf('-p') + 1], 'Проверь рекламу');
  assert.equal(spawnedArgs[1].includes('--conversation'), false);
  assert.equal(sent.some((m) => m.kind === 'error'), false);
  assert.equal(sent.some((m) => m.kind === 'status' && /переподключаюсь/i.test(String(m.text))), true);
  assert.equal(sent.some((m) => m.kind === 'stream_delta' && m.content === 'Готово!'), true);
  const completes = sent.filter((m) => m.kind === 'complete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0]?.exitCode, 0);
});

test('spawnGemini recovers mid-turn EOF by resuming --conversation with a continuation prompt', async () => {
  const spawnedArgs: string[][] = [];
  const sent: Array<Record<string, unknown>> = [];
  let calls = 0;

  await spawnGemini('Собери статистику', {
    cwd: process.cwd(),
    model: 'gemini-4-neon',
    effort: 'high',
    maxAttempts: 3,
    retryDelaysMs: [10, 10],
    proxyWaitMs: 0,
    _spawnFn: (_cmd: string, args: string[]) => {
      spawnedArgs.push(args);
      calls += 1;
      if (calls === 1) {
        return createFakeAgyChild((child) => {
          child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'conv-mid-1', init: { model: 'gemini-4-neon' } })}\n`);
          child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-mid-1', step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } } } })}\n`);
          child.stderr.write('http2: client connection lost: unexpected EOF\n');
          child.emit('close', 1);
        });
      }
      return createFakeAgyChild((child) => {
        child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'conv-mid-1', init: { model: 'gemini-4-neon' } })}\n`);
        child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-mid-1', step_index: 3, state: 'DONE', step_type: 'agent_response', text: 'Статистика готова.' } })}\n`);
        child.stdout.write(`${JSON.stringify({ event: 'result', result: { conversation_id: 'conv-mid-1', status: 'SUCCESS', response: 'Статистика готова.' } })}\n`);
        child.emit('close', 0);
      });
    },
  }, {
    send: (msg: Record<string, unknown>) => sent.push(msg),
    setSessionId: () => {},
  });

  assert.equal(calls, 2);
  assert.equal(spawnedArgs[1].includes('--conversation'), true);
  assert.equal(spawnedArgs[1][spawnedArgs[1].indexOf('--conversation') + 1], 'conv-mid-1');
  assert.match(spawnedArgs[1][spawnedArgs[1].indexOf('-p') + 1], /Продолжи ровно с того места/i);
  assert.equal(sent.some((m) => m.kind === 'error'), false);
  const completes = sent.filter((m) => m.kind === 'complete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0]?.exitCode, 0);
});

test('spawnGemini fails fast on permanent auth error and respects abortGeminiSession during backoff', async () => {
  let permCalls = 0;
  await assert.rejects(
    () => spawnGemini('hi', {
      cwd: process.cwd(),
      maxAttempts: 4,
      retryDelaysMs: [10],
      proxyWaitMs: 0,
      _spawnFn: () => {
        permCalls += 1;
        return createFakeAgyChild((child) => {
          child.stderr.write('401 Unauthorized: login required\n');
          child.emit('close', 1);
        });
      },
    }, { send: () => {}, setSessionId: () => {} }),
    /exited with code 1/,
  );
  assert.equal(permCalls, 1);

  let abortCalls = 0;
  const runPromise = spawnGemini('hi', {
    sessionId: 'conv-abort-backoff',
    cwd: process.cwd(),
    maxAttempts: 4,
    retryDelaysMs: [5_000],
    proxyWaitMs: 0,
    _spawnFn: () => {
      abortCalls += 1;
      return createFakeAgyChild((child) => {
        child.stderr.write('EOF\n');
        child.emit('close', 1);
      });
    },
  }, { send: () => {}, setSessionId: () => {} });

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(abortGeminiSession('conv-abort-backoff'), true);
  await runPromise;
  assert.equal(abortCalls, 1);
});

test('spawnGemini fails fast on content safety filter (exit code 3) and surfaces the real error instead of partial assistant prose', async () => {
  const sent: Array<Record<string, unknown>> = [];
  let calls = 0;

  await assert.rejects(
    () => spawnGemini('что за ошибка такая', {
      sessionId: 'conv-safety-run',
      cwd: process.cwd(),
      model: 'gemini-4-neon',
      effort: 'high',
      maxAttempts: 4,
      retryDelaysMs: [10],
      proxyWaitMs: 0,
      _spawnFn: () => {
        calls += 1;
        return createFakeAgyChild((child) => {
          child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'conv-safety-run', init: { model: 'gemini-4-neon' } })}\n`);
          child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-safety-run', step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Сейчас посмотрю скриншот и разберу ошибку (возможно EOF).' } })}\n`);
          child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-safety-run', step_index: 1, state: 'ERROR', step_type: 'agent_response', error_message: 'The response was blocked by content safety filters.' } })}\n`);
          child.stdout.write(`${JSON.stringify({ event: 'result', result: { conversation_id: 'conv-safety-run', status: 'ERROR', response: 'Сейчас посмотрю скриншот и разберу ошибку (возможно EOF).', error: 'The response was blocked by content safety filters.', finished_reason: 'error' } })}\n`);
          child.emit('close', 3);
        });
      },
    }, {
      send: (msg: Record<string, unknown>) => sent.push(msg),
      setSessionId: () => {},
    }),
    /exited with code 3/,
  );

  // Even though assistant prose contained "EOF", safety-filter `result.error` must prevent retries.
  assert.equal(calls, 1);
  const errors = sent.filter((m) => m.kind === 'error');
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]?.content), /Фильтр безопасности Google/);
  assert.doesNotMatch(String(errors[0]?.content), /Сейчас посмотрю скриншот/);
  const completes = sent.filter((m) => m.kind === 'complete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0]?.exitCode, 3);
});

test('spawnGemini resolves Opus Orchestrator presets via providerModelsService.getProviderModels and passes workMode build', async () => {
  const originalGetProviderModels = providerModelsService.getProviderModels;
  const requestedProviders: string[] = [];
  providerModelsService.getProviderModels = async (targetProvider) => {
    requestedProviders.push(targetProvider);
    return {
      models: {
        DEFAULT: 'gemini-4-neon',
        OPTIONS: [
          {
            value: 'claude-opus-5-6',
            label: 'Claude Opus 5.6',
            effort: {
              default: 'medium',
              values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
            },
          },
          {
            value: 'gemini-4-neon',
            label: 'Gemini Neon',
            effort: {
              default: 'high',
              values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
            },
          },
        ],
      },
      cache: {
        updatedAt: '2026-12-28T12:00:00.000Z',
        expiresAt: '2026-12-28T12:01:00.000Z',
        source: 'memory',
      },
    };
  };

  const spawned: Array<{ args: string[]; env: Record<string, string | undefined> }> = [];
  const sent: Array<Record<string, unknown>> = [];

  try {
    await spawnGemini('Сделай лендинг', {
      cwd: process.cwd(),
      model: 'gemini-pro-orchestrator-opus-neon',
      effort: 'default',
      workMode: 'build',
      permissionMode: 'bypassPermissions',
      maxAttempts: 1,
      proxyWaitMs: 0,
      _spawnFn: (_cmd: string, args: string[], opts: { env: Record<string, string | undefined> }) => {
        spawned.push({ args, env: opts.env });
        return createFakeAgyChild((child) => {
          child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'conv-opus-neon-1', init: { model: 'gemini-pro-orchestrator' } })}\n`);
          child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-opus-neon-1', step_index: 1, state: 'DONE', step_type: 'agent_response', text: 'Запускаю автопилот.' } })}\n`);
          child.stdout.write(`${JSON.stringify({ event: 'result', result: { conversation_id: 'conv-opus-neon-1', status: 'SUCCESS', response: 'Запускаю автопилот.' } })}\n`);
          child.emit('close', 0);
        });
      },
    }, {
      send: (msg: Record<string, unknown>) => sent.push(msg),
      setSessionId: () => {},
    });
  } finally {
    providerModelsService.getProviderModels = originalGetProviderModels;
  }

  assert.deepEqual(requestedProviders, ['gemini']);
  assert.equal(spawned.length, 1);
  const { args, env } = spawned[0];
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-pro-orchestrator');
  assert.equal(args.includes('--effort'), false);
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.deepEqual(settings, {
    orchestrator: {
      planner: 'claude-opus-5-6-medium',
      executor: 'gemini-4-neon-high',
    },
  });
  assert.match(String(env.NEO3_WORK_MODE_TEXT), /WORK MODE: AUTOPILOT/);
  const completes = sent.filter((m) => m.kind === 'complete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0]?.exitCode, 0);
});

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildLocalChatMessages,
  buildLocalChatSystemPrompt,
  cleanUserPromptForLocalChat,
  queryLocalOllamaChat,
  readLocalChatHistory,
} from './local-ollama-chat.js';
import { getContextWindow } from './shared/token-pricing.js';

function ndjsonResponse(chunks: Array<Record<string, unknown>>, status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`${JSON.stringify(chunk)}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

test('buildLocalChatSystemPrompt stays compact and includes Moscow time', () => {
  const prompt = buildLocalChatSystemPrompt(new Date('2026-12-23T06:06:00.000Z'));
  assert.ok(prompt.length < 600, 'system prompt must remain lightweight');
  assert.match(prompt, /2026-12-23 09:06 МСК/);
  assert.match(prompt, /обычного чата/);
});

test('cleanUserPromptForLocalChat strips screenshot_context and images_input tags', () => {
  const raw = [
    'Что на этом скрине?',
    '',
    '<screenshot_context>',
    'скриншот image.png, вставлен из буфера',
    '</screenshot_context>',
    '',
    '<images_input>',
    '1. /tmp/a.png (original name: a.png)',
    '</images_input>',
  ].join('\n');
  assert.equal(cleanUserPromptForLocalChat(raw), 'Что на этом скрине?');
});

test('local models expose known context window with zero API cost', () => {
  assert.equal(getContextWindow('local-qwen36-35b'), 49_152);
  assert.equal(getContextWindow('qwen36-uncensored'), 49_152);
  assert.equal(getContextWindow('local-qwen35-9b'), 65_536);
});

test('queryLocalOllamaChat streams thinking + text, passes images and keep_alive, and persists history for follow-up turns', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo3-local-ollama-'));
  const claudeHome = path.join(tmpDir, '.claude');
  const projectDir = path.join(tmpDir, 'workspace');
  await fs.mkdir(projectDir, { recursive: true });

  // Small valid 1x1 PNG inside the allowed workspace root.
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const imagePath = path.join(projectDir, 'shot.png');
  await fs.writeFile(imagePath, pngBytes);

  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    requests.push({ url, body });

    if (requests.length === 1) {
      return ndjsonResponse([
        { message: { role: 'assistant', thinking: 'Смотрю на скрин.' }, done: false },
        { message: { role: 'assistant', content: 'На скриншоте ' }, done: false },
        { message: { role: 'assistant', content: 'пустой пиксель.' }, done: false },
        { message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1420, eval_count: 28 },
      ]);
    }

    return ndjsonResponse([
      { message: { role: 'assistant', content: 'Да, помню прошлый вопрос.' }, done: false },
      { message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1510, eval_count: 12 },
    ]);
  }) as typeof fetch;

  const frames: Array<Record<string, unknown>> = [];
  let boundSessionId: string | null = null;
  const dbRows = new Map<string, { jsonl_path: string }>();
  const ws = {
    userId: 1,
    send: (frame: unknown) => {
      frames.push(frame as Record<string, unknown>);
    },
    setSessionId: (sid: string) => {
      boundSessionId = sid;
    },
  };
  const sessionsStore = {
    getSessionById: (sid: string) => dbRows.get(sid),
    getSessionByProviderSessionId: (sid: string) => dbRows.get(sid),
    createSession: (sid: string, _provider: string, _cwd: string, _name?: string | null, _c?: string | null, _u?: string | null, jsonlPath?: string | null) => {
      if (jsonlPath) dbRows.set(sid, { jsonl_path: jsonlPath });
      return sid;
    },
  };

  try {
    await queryLocalOllamaChat(
      'Что на скрине?\n\n<screenshot_context>вставлен из буфера</screenshot_context>',
      {
        cwd: projectDir,
        model: 'local-qwen36-35b',
        images: [{ path: imagePath, mimeType: 'image/png', name: 'shot.png' }],
      },
      ws,
      {
        ollamaModel: 'qwen36-uncensored',
        baseUrl: 'http://127.0.0.1:11435',
        keepAlive: '5m',
        claudeHome,
        fetchImpl,
        sessionsStore,
        now: () => new Date('2026-12-23T06:10:00.000Z'),
      },
    );

    assert.ok(boundSessionId, 'new local session must allocate a session id');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'http://127.0.0.1:11435/api/chat');
    assert.equal(requests[0].body.model, 'qwen36-uncensored');
    assert.equal(requests[0].body.keep_alive, '5m');
    assert.equal(requests[0].body.think, false);
    assert.equal(requests[0].body.stream, true);
    assert.deepEqual(requests[0].body.options, { num_predict: 4096 });

    const sentMessages = requests[0].body.messages as Array<{ role: string; content: string; images?: string[] }>;
    assert.equal(sentMessages.length, 2);
    assert.equal(sentMessages[0].role, 'system');
    assert.equal(sentMessages[1].role, 'user');
    assert.equal(sentMessages[1].content, 'Что на скрине?');
    assert.deepEqual(sentMessages[1].images, [pngBytes.toString('base64')]);

    // Check emitted Neo3 websocket frames
    assert.equal(frames[0].kind, 'session_created');
    assert.equal(frames.some((f) => f.kind === 'thinking' && f.content === 'Смотрю на скрин.'), true);
    assert.equal(frames.filter((f) => f.kind === 'stream_delta').map((f) => f.content).join(''), 'На скриншоте пустой пиксель.');
    assert.equal(frames.some((f) => f.kind === 'stream_end'), true);
    assert.equal(frames.some((f) => f.kind === 'text' && f.role === 'assistant' && f.content === 'На скриншоте пустой пиксель.'), true);
    const budget = frames.find((f) => f.kind === 'status' && f.text === 'token_budget') as { tokenBudget?: { used: number; total: number } } | undefined;
    assert.equal(budget?.tokenBudget?.used, 1448);
    assert.equal(budget?.tokenBudget?.total, 49_152);
    assert.equal(frames[frames.length - 1].kind, 'complete');

    // Follow-up turn must read history back from JSONL
    const savedPath = dbRows.get(boundSessionId!)?.jsonl_path;
    assert.ok(savedPath, 'jsonl_path must be persisted');
    const history = await readLocalChatHistory(savedPath!);
    assert.equal(history.length, 2);
    assert.equal(history[0].role, 'user');
    assert.equal(history[0].content, 'Что на скрине?');
    assert.equal(history[0].images?.length, 1);
    assert.equal(history[1].role, 'assistant');
    assert.equal(history[1].content, 'На скриншоте пустой пиксель.');

    await queryLocalOllamaChat(
      'А ты помнишь прошлый вопрос?',
      {
        sessionId: boundSessionId!,
        cwd: projectDir,
        model: 'local-qwen36-35b',
      },
      ws,
      {
        ollamaModel: 'qwen36-uncensored',
        baseUrl: 'http://127.0.0.1:11435',
        keepAlive: '5m',
        claudeHome,
        fetchImpl,
        sessionsStore,
      },
    );

    assert.equal(requests.length, 2);
    const secondMessages = requests[1].body.messages as Array<{ role: string; content: string; images?: string[] }>;
    assert.equal(secondMessages.length, 4);
    assert.equal(secondMessages[1].content, 'Что на скрине?');
    assert.equal(secondMessages[2].content, 'На скриншоте пустой пиксель.');
    assert.equal(secondMessages[3].content, 'А ты помнишь прошлый вопрос?');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('queryLocalOllamaChat reports offline Ollama cleanly and supports abort without error banner', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo3-local-err-'));
  const frames: Array<Record<string, unknown>> = [];
  const ws = { send: (f: unknown) => frames.push(f as Record<string, unknown>) };

  try {
    await queryLocalOllamaChat(
      'Привет',
      { cwd: tmpDir, model: 'local-qwen36-35b' },
      ws,
      {
        ollamaModel: 'qwen36-uncensored',
        baseUrl: 'http://127.0.0.1:11435',
        claudeHome: path.join(tmpDir, '.claude'),
        sessionsStore: {},
        fetchImpl: (async () => {
          throw new Error('fetch failed: ECONNREFUSED');
        }) as typeof fetch,
      },
    );

    const errFrame = frames.find((f) => f.kind === 'error');
    assert.ok(errFrame);
    assert.match(String(errFrame.content), /Локальная модель недоступна/);
    const complete = frames.find((f) => f.kind === 'complete');
    assert.equal(complete?.exitCode, 1);

    // Abort case: no error frame emitted
    const abortFrames: Array<Record<string, unknown>> = [];
    const stopper: { fn?: () => Promise<void> } = {};
    const runPromise = queryLocalOllamaChat(
      'Долгий запрос',
      { cwd: tmpDir, model: 'local-qwen36-35b' },
      { send: (f: unknown) => abortFrames.push(f as Record<string, unknown>) },
      {
        ollamaModel: 'qwen36-uncensored',
        baseUrl: 'http://127.0.0.1:11435',
        claudeHome: path.join(tmpDir, '.claude'),
        sessionsStore: {},
        addSession: (_sid, stub) => {
          stopper.fn = stub.interrupt;
        },
        fetchImpl: ((_url: string | URL | Request, init?: RequestInit) => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        })) as typeof fetch,
      },
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(stopper.fn);
    await stopper.fn();
    await runPromise;

    assert.equal(abortFrames.some((f) => f.kind === 'error'), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildLocalChatMessages skips internal system reminders and bounds historical image turns', () => {
  const messages = buildLocalChatMessages(
    [
      { role: 'user', content: 'Turn 1', images: ['img1'] },
      { role: 'assistant', content: 'Reply 1' },
      { role: 'user', content: 'Turn 2', images: ['img2'] },
      { role: 'assistant', content: 'Reply 2' },
      { role: 'user', content: 'Turn 3', images: ['img3'] },
      { role: 'assistant', content: 'Reply 3' },
    ],
    'Turn 4',
    ['img4'],
    { systemPrompt: 'sys' },
  );

  // Only the 2 most recent history image turns (Turn 2 & Turn 3) keep images, plus Turn 4.
  assert.equal(messages[1].images, undefined);
  assert.deepEqual(messages[3].images, ['img2']);
  assert.deepEqual(messages[5].images, ['img3']);
  assert.deepEqual(messages[7].images, ['img4']);
});

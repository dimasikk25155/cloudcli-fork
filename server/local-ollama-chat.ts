/**
 * Direct chat runtime for local Ollama models (e.g. `local-qwen36-35b`).
 *
 * Local models on the Windows RTX 5070 are meant as a fast, private, uncensored
 * chat — not a heavy Claude Code agent. Routing them through the Claude Agent
 * SDK previously injected ~70K tokens of CLAUDE.md, hooks, MCP schemas, and
 * background small-model calls into a 49K context window, dropping user text
 * and screenshots and stalling for minutes.
 *
 * This module talks directly to Ollama's native `/api/chat` endpoint with a
 * tiny chat system prompt, native base64 vision support, streaming thinking +
 * text deltas, `keep_alive: "5m"`, and writes standard Claude-compatible JSONL
 * transcripts so Neo3 history, sidebar, search, and session model detection
 * keep working seamlessly.
 */

import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stripAgentOnlyBlocks } from '../shared/agent-only-blocks.js';

import { sessionsDb } from './modules/database/index.js';
import {
  buildClaudeUserContent,
  normalizeImageDescriptors,
  stripAttachmentReferenceTags,
} from './shared/image-attachments.js';
import { getContextWindow } from './shared/token-pricing.js';
import { createCompleteMessage, createNormalizedMessage } from './shared/utils.js';

export const DEFAULT_LOCAL_OLLAMA_BASE_URL = 'http://127.0.0.1:11435';
export const DEFAULT_LOCAL_KEEP_ALIVE = '5m';
export const DEFAULT_LOCAL_CONTEXT_WINDOW = 49_152;
export const DEFAULT_LOCAL_MAX_OUTPUT_TOKENS = 4096;

const MAX_HISTORY_MESSAGES = 24;
const MAX_HISTORY_CHARS = 48_000;
const MAX_HISTORY_IMAGE_TURNS = 2;

export type OllamaChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[];
};

export type LocalChatHistoryTurn = {
  role: 'user' | 'assistant';
  content: string;
  images?: string[];
};

export type LocalChatOptions = {
  sessionId?: string;
  appSessionId?: string;
  sessionSummary?: string;
  cwd?: string;
  projectPath?: string;
  model?: string;
  images?: unknown;
};

export type LocalChatWriter = {
  userId?: number | null;
  send: (payload: unknown) => void;
  setSessionId?: (sessionId: string) => void;
};

export type LocalChatDeps = {
  ollamaModel: string;
  baseUrl?: string;
  keepAlive?: string;
  think?: boolean;
  maxOutputTokens?: number;
  claudeHome?: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  addSession?: (
    sessionId: string,
    queryInstance: { interrupt: () => Promise<void> },
    writer: LocalChatWriter | null,
    controls: { abortController: AbortController; runState: { finished: boolean } },
  ) => void;
  removeSession?: (sessionId: string) => void;
  abortedSessionIds?: Set<string>;
  notifyRunStopped?: (args: {
    userId: number | null;
    provider: string;
    sessionId: string | null;
    sessionName?: string;
    stopReason: string;
  }) => void;
  notifyRunFailed?: (args: {
    userId: number | null;
    provider: string;
    sessionId: string | null;
    sessionName?: string;
    error: string;
  }) => void;
  recordRunOutcome?: (sessionId: string | null, outcome: { status: string; error?: string }) => void;
  sessionsStore?: {
    getSessionById?: (sessionId: string) => { jsonl_path?: string | null } | null | undefined;
    getSessionByProviderSessionId?: (providerSessionId: string) => { jsonl_path?: string | null } | null | undefined;
    createSession?: (
      providerSessionId: string,
      provider: string,
      projectPath: string,
      customName?: string,
      createdAt?: string,
      updatedAt?: string,
      jsonlPath?: string | null,
    ) => string;
  };
};

function formatMoscowNow(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Moscow',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return parts.replace('T', ' ');
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function buildLocalChatSystemPrompt(now: Date = new Date()): string {
  const msk = formatMoscowNow(now);
  return [
    'Ты прямой, полезный и честный ИИ-собеседник в чате Neo3.',
    'Отвечай на русском языке (если пользователь не просит другой), кратко, понятно и по делу.',
    'Ты работаешь в режиме обычного чата без доступа к файлам, терминалу и внешним инструментам — не выдумывай выполненные команды и не делай вид, что проверил файлы на диске.',
    'Если пользователь приложил изображения или скриншоты, внимательно разбери их содержимое и отвечай по тому, что реально на них видно.',
    `Текущее время: ${msk} МСК.`,
  ].join('\n');
}

export function encodeClaudeProjectDir(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9-]/g, '-');
}

export function cleanUserPromptForLocalChat(rawText: string): string {
  const withoutAttachments = stripAttachmentReferenceTags(rawText);
  return stripAgentOnlyBlocks(withoutAttachments).trim();
}

function isInternalTranscriptText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return (
    trimmed.startsWith('<system-reminder>')
    || trimmed.startsWith('<task-notification>')
    || trimmed.startsWith('<local-command-')
    || trimmed.startsWith('<command-name>')
  );
}

/**
 * Extracts prior human/assistant chat turns from a Claude-format JSONL file.
 * Tool calls, sidechains, and internal system reminders are ignored so a local
 * chat never chokes on agent metadata even when continuing an existing thread.
 */
export async function readLocalChatHistory(jsonlPath: string): Promise<LocalChatHistoryTurn[]> {
  let rawContent: string;
  try {
    rawContent = await fs.readFile(jsonlPath, 'utf8');
  } catch {
    return [];
  }

  const turns: LocalChatHistoryTurn[] = [];
  for (const line of rawContent.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (entry.isSidechain === true || entry.isMeta === true) continue;
    const type = entry.type;
    if (type !== 'user' && type !== 'assistant') continue;

    const message = entry.message as { role?: unknown; content?: unknown } | undefined;
    const role = message?.role === 'user' || message?.role === 'assistant' ? message.role : null;
    if (!role || !message?.content) continue;

    let text = '';
    const images: string[] = [];

    if (typeof message.content === 'string') {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      const textParts: string[] = [];
      for (const block of message.content as Array<Record<string, unknown>>) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          if (!isInternalTranscriptText(block.text)) {
            textParts.push(block.text);
          }
        } else if (
          role === 'user'
          && block?.type === 'image'
          && (block.source as Record<string, unknown> | undefined)?.type === 'base64'
          && typeof (block.source as Record<string, unknown>).data === 'string'
        ) {
          images.push((block.source as { data: string }).data);
        }
      }
      text = textParts.join('\n');
    }

    const cleaned = role === 'user' ? cleanUserPromptForLocalChat(text) : text.trim();
    if (!cleaned && images.length === 0) continue;
    if (role === 'user' && isInternalTranscriptText(cleaned) && images.length === 0) continue;

    turns.push({
      role,
      content: cleaned,
      ...(images.length > 0 ? { images } : {}),
    });
  }

  return turns;
}

/**
 * Builds the Ollama `/api/chat` messages array with a compact system prompt,
 * bounded history, and native base64 images for the current turn (plus recent
 * turns that carried screenshots).
 */
export function buildLocalChatMessages(
  history: LocalChatHistoryTurn[],
  currentPrompt: string,
  currentImages: string[],
  options: { now?: Date; systemPrompt?: string } = {},
): OllamaChatMessage[] {
  const systemPrompt = options.systemPrompt ?? buildLocalChatSystemPrompt(options.now ?? new Date());

  const recentHistory = history.slice(-MAX_HISTORY_MESSAGES);
  const selectedReversed: OllamaChatMessage[] = [];
  let charBudget = MAX_HISTORY_CHARS;
  let imageTurnsKept = 0;

  for (let i = recentHistory.length - 1; i >= 0; i -= 1) {
    const turn = recentHistory[i];
    const cost = turn.content.length + 32;
    if (selectedReversed.length > 0 && charBudget - cost < 0) {
      break;
    }
    charBudget -= cost;

    const msg: OllamaChatMessage = {
      role: turn.role,
      content: turn.content,
    };
    if (turn.role === 'user' && turn.images && turn.images.length > 0 && imageTurnsKept < MAX_HISTORY_IMAGE_TURNS) {
      msg.images = turn.images;
      imageTurnsKept += 1;
    }
    selectedReversed.push(msg);
  }

  const messages: OllamaChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...selectedReversed.reverse(),
    {
      role: 'user',
      content: currentPrompt || (currentImages.length > 0 ? 'Опиши, что на изображении.' : ''),
      ...(currentImages.length > 0 ? { images: currentImages } : {}),
    },
  ];

  return messages;
}

export function resolveLocalSessionJsonlPath(params: {
  sessionId: string;
  appSessionId?: string;
  cwd: string;
  claudeHome?: string;
  sessionsStore?: LocalChatDeps['sessionsStore'];
}): string {
  const store = params.sessionsStore;
  const fromDb = store?.getSessionByProviderSessionId?.(params.sessionId)?.jsonl_path
    ?? (params.appSessionId ? store?.getSessionById?.(params.appSessionId)?.jsonl_path : undefined)
    ?? store?.getSessionById?.(params.sessionId)?.jsonl_path;
  if (typeof fromDb === 'string' && fromDb.trim()) {
    return fromDb;
  }

  const home = params.claudeHome || path.join(os.homedir(), '.claude');
  const encodedDir = encodeClaudeProjectDir(params.cwd);
  return path.join(home, 'projects', encodedDir, `${params.sessionId}.jsonl`);
}

function summarizeTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim();
  if (!singleLine) return 'Локальный чат Qwen';
  return singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
}

function formatOllamaConnectionError(error: unknown, baseUrl: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|timeout/i.test(raw)) {
    return `Локальная модель недоступна (${baseUrl}): проверь, что Windows включён, служба OllamaService запущена и туннель работает. Детали: ${raw}`;
  }
  return `Ошибка локальной модели Ollama: ${raw}`;
}

async function appendJsonlRecords(jsonlPath: string, records: Array<Record<string, unknown>>): Promise<void> {
  await fs.mkdir(path.dirname(jsonlPath), { recursive: true });
  const payload = `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
  await fs.appendFile(jsonlPath, payload, 'utf8');
}

/**
 * Runs one chat turn directly against Ollama `/api/chat`, streaming thinking
 * and text deltas to Neo3 and persisting a standard Claude-compatible JSONL
 * transcript on disk.
 */
export async function queryLocalOllamaChat(
  command: string,
  options: LocalChatOptions = {},
  ws: LocalChatWriter,
  deps: LocalChatDeps,
): Promise<void> {
  const nowFn = deps.now ?? (() => new Date());
  const fetchImpl = deps.fetchImpl ?? fetch;
  const store = deps.sessionsStore ?? sessionsDb;
  const baseUrl = (deps.baseUrl || process.env.LOCAL_LLM_BASE_URL || DEFAULT_LOCAL_OLLAMA_BASE_URL).replace(/\/+$/, '');
  const keepAlive = deps.keepAlive || process.env.LOCAL_LLM_KEEP_ALIVE || DEFAULT_LOCAL_KEEP_ALIVE;
  const thinkEnabled = deps.think ?? (process.env.LOCAL_LLM_THINK === '1');
  const maxOutputTokens = deps.maxOutputTokens ?? DEFAULT_LOCAL_MAX_OUTPUT_TOKENS;
  const cwd = options.cwd || options.projectPath || process.cwd();
  const uiModelId = options.model || 'local-qwen36-35b';
  const existingSessionId = options.sessionId || null;
  const sid = existingSessionId || crypto.randomUUID();
  const isNewSession = !existingSessionId;

  const abortController = new AbortController();
  const runState = { finished: false };
  const queryStub = {
    interrupt: async () => {
      abortController.abort();
    },
  };

  deps.addSession?.(sid, queryStub, ws, { abortController, runState });

  if (isNewSession) {
    ws.setSessionId?.(sid);
    ws.send(createNormalizedMessage({
      kind: 'session_created',
      newSessionId: sid,
      sessionId: sid,
      provider: 'claude',
    }));
  }

  const startIso = nowFn().toISOString();
  const userUuid = crypto.randomUUID();
  const assistantUuid = crypto.randomUUID();
  const jsonlPath = resolveLocalSessionJsonlPath({
    sessionId: sid,
    appSessionId: options.appSessionId,
    cwd,
    claudeHome: deps.claudeHome,
    sessionsStore: store,
  });

  try {
    const cleanPrompt = cleanUserPromptForLocalChat(command || '');
    const hasImages = normalizeImageDescriptors(options.images).length > 0;
    const userContentBlocks: Awaited<ReturnType<typeof buildClaudeUserContent>> = hasImages
      ? await buildClaudeUserContent(cleanPrompt, options.images, cwd)
      : [{ type: 'text', text: cleanPrompt }];

    const currentImages: string[] = [];
    for (const block of userContentBlocks) {
      if (block.type === 'image' && block.source?.data) {
        currentImages.push(block.source.data);
      }
    }

    const history = existingSessionId ? await readLocalChatHistory(jsonlPath) : [];
    const ollamaMessages = buildLocalChatMessages(history, cleanPrompt, currentImages, { now: nowFn() });

    const requestBody = JSON.stringify({
      model: deps.ollamaModel,
      messages: ollamaMessages,
      stream: true,
      think: thinkEnabled,
      keep_alive: keepAlive,
      options: {
        num_predict: maxOutputTokens,
      },
    });

    let response: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const candidate = await fetchImpl(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Connection: 'close',
        },
        body: requestBody,
        signal: abortController.signal,
      });
      if (candidate.ok) {
        response = candidate;
        break;
      }
      const errorText = await candidate.text().catch(() => '');
      const isTransientRunnerCrash =
        candidate.status >= 500
        && /llama-server process has terminated|CUDA error/i.test(errorText);
      if (attempt === 0 && isTransientRunnerCrash && !abortController.signal.aborted) {
        console.warn('[Local Ollama Chat] Transient llama-server startup crash, retrying once in 2s');
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        continue;
      }
      throw new Error(`HTTP ${candidate.status}${errorText ? `: ${errorText.slice(0, 300)}` : ''}`);
    }

    if (!response) {
      throw new Error('Ollama returned no response');
    }

    if (!response.body) {
      throw new Error('Ollama returned an empty response stream');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let fullThinking = '';
    let fullText = '';
    let thinkingStarted = false;
    let thinkingFlushed = false;
    let hasStreamedDelta = false;
    let promptEvalCount = 0;
    let evalCount = 0;
    let streamFinished = false;

    const flushThinking = () => {
      if (thinkingStarted && !thinkingFlushed && fullThinking.trim()) {
        thinkingFlushed = true;
        ws.send(createNormalizedMessage({
          id: `${assistantUuid}_thinking`,
          kind: 'thinking',
          content: fullThinking,
          sessionId: sid,
          provider: 'claude',
        }));
      }
    };

    const handleChunkLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (chunk.error) {
        throw new Error(String(chunk.error));
      }

      const msg = chunk.message as { content?: unknown; thinking?: unknown } | undefined;
      if (typeof msg?.thinking === 'string' && msg.thinking.length > 0) {
        if (!thinkingStarted) {
          thinkingStarted = true;
          ws.send(createNormalizedMessage({
            kind: 'thinking',
            content: '',
            sessionId: sid,
            provider: 'claude',
          }));
        }
        fullThinking += msg.thinking;
      }

      if (typeof msg?.content === 'string' && msg.content.length > 0) {
        flushThinking();
        fullText += msg.content;
        hasStreamedDelta = true;
        ws.send(createNormalizedMessage({
          kind: 'stream_delta',
          content: msg.content,
          sessionId: sid,
          provider: 'claude',
        }));
      }

      if (chunk.done === true) {
        streamFinished = true;
        if (typeof chunk.prompt_eval_count === 'number' && Number.isFinite(chunk.prompt_eval_count)) {
          promptEvalCount = chunk.prompt_eval_count;
        }
        if (typeof chunk.eval_count === 'number' && Number.isFinite(chunk.eval_count)) {
          evalCount = chunk.eval_count;
        }
      }
    };

    while (!streamFinished) {
      const { value, done } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });
      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = lineBuffer.slice(0, newlineIdx);
        lineBuffer = lineBuffer.slice(newlineIdx + 1);
        handleChunkLine(line);
        if (streamFinished) break;
        newlineIdx = lineBuffer.indexOf('\n');
      }
    }
    if (!streamFinished) {
      const tail = lineBuffer + decoder.decode();
      if (tail.trim()) {
        handleChunkLine(tail);
      }
    } else {
      await reader.cancel().catch(() => {});
    }

    flushThinking();

    const finalText = fullText.trim()
      ? fullText
      : fullThinking.trim()
        ? fullThinking.trim()
        : 'Модель вернула пустой ответ.';

    if (hasStreamedDelta) {
      ws.send(createNormalizedMessage({
        kind: 'stream_end',
        sessionId: sid,
        provider: 'claude',
      }));
    }

    const endIso = nowFn().toISOString();

    ws.send(createNormalizedMessage({
      id: `${assistantUuid}_text`,
      kind: 'text',
      role: 'assistant',
      content: finalText,
      sessionId: sid,
      provider: 'claude',
      timestamp: endIso,
    }));

    const totalUsed = promptEvalCount + evalCount;
    if (totalUsed > 0) {
      const contextWindow = getContextWindow(uiModelId) || getContextWindow(deps.ollamaModel) || DEFAULT_LOCAL_CONTEXT_WINDOW;
      ws.send(createNormalizedMessage({
        kind: 'status',
        text: 'token_budget',
        tokenBudget: {
          used: totalUsed,
          total: contextWindow,
          inputTokens: promptEvalCount,
          outputTokens: evalCount,
          model: uiModelId,
        },
        sessionId: sid,
        provider: 'claude',
      }));
    }

    const assistantBlocks: Array<Record<string, unknown>> = [];
    if (fullThinking.trim()) {
      assistantBlocks.push({ type: 'thinking', thinking: fullThinking });
    }
    assistantBlocks.push({ type: 'text', text: finalText });

    await appendJsonlRecords(jsonlPath, [
      {
        type: 'user',
        uuid: userUuid,
        sessionId: sid,
        cwd,
        timestamp: startIso,
        message: {
          role: 'user',
          content: userContentBlocks,
        },
      },
      {
        type: 'assistant',
        uuid: assistantUuid,
        parentUuid: userUuid,
        sessionId: sid,
        cwd,
        timestamp: endIso,
        requestedModel: uiModelId,
        message: {
          id: `msg_${assistantUuid}`,
          type: 'message',
          role: 'assistant',
          model: uiModelId,
          content: assistantBlocks,
          usage: {
            input_tokens: promptEvalCount,
            output_tokens: evalCount,
          },
          stop_reason: 'end_turn',
        },
      },
    ]);

    try {
      store?.createSession?.(
        sid,
        'claude',
        cwd,
        options.sessionSummary || summarizeTitle(cleanPrompt),
        startIso,
        endIso,
        jsonlPath,
      );
    } catch (dbError) {
      console.warn('[Local Ollama Chat] Failed to update sessionsDb:', dbError);
    }

    const wasAborted = deps.abortedSessionIds?.delete(sid) ?? false;
    if (!wasAborted) {
      ws.send(createCompleteMessage({ provider: 'claude', sessionId: sid, exitCode: 0 }));
    }
    deps.notifyRunStopped?.({
      userId: ws?.userId ?? null,
      provider: 'claude',
      sessionId: sid,
      sessionName: options.sessionSummary,
      stopReason: wasAborted ? 'aborted' : 'completed',
    });
    deps.recordRunOutcome?.(sid, { status: wasAborted ? 'aborted' : 'completed' });
  } catch (error) {
    const isAbort = abortController.signal.aborted
      || (error instanceof Error && error.name === 'AbortError')
      || (deps.abortedSessionIds?.has(sid) ?? false);

    if (isAbort) {
      deps.abortedSessionIds?.delete(sid);
      deps.notifyRunStopped?.({
        userId: ws?.userId ?? null,
        provider: 'claude',
        sessionId: sid,
        sessionName: options.sessionSummary,
        stopReason: 'aborted',
      });
      deps.recordRunOutcome?.(sid, { status: 'aborted' });
      return;
    }

    const message = formatOllamaConnectionError(error, baseUrl);
    console.error('[Local Ollama Chat] Run failed:', error);
    ws.send(createNormalizedMessage({
      kind: 'error',
      content: message,
      sessionId: sid,
      provider: 'claude',
    }));
    ws.send(createCompleteMessage({ provider: 'claude', sessionId: sid, exitCode: 1 }));
    deps.notifyRunFailed?.({
      userId: ws?.userId ?? null,
      provider: 'claude',
      sessionId: sid,
      sessionName: options.sessionSummary,
      error: message,
    });
    deps.recordRunOutcome?.(sid, { status: 'failed', error: message });
  } finally {
    runState.finished = true;
    deps.removeSession?.(sid);
  }
}

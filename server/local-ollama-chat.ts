/**
 * Direct Windows-first agent runtime for local Ollama models (e.g. `local-qwen36-35b`).
 *
 * Local models on the Windows RTX 5070 used to be routed through the heavy
 * Claude Agent SDK, which injected ~70K tokens of CLAUDE.md, hooks (persisted
 * to disk and unread), and MCP schemas into a 49K context window and ran every
 * command on the Mac.
 *
 * This module talks directly to Ollama's native `/api/chat` endpoint with:
 * - a compact (~700 token) system prompt carrying Dima's real infrastructure,
 *   Obsidian vault mirror (`C:\Obsidian-Vault\Dimasik`), and `ffx` browser rule;
 * - native Ollama tool calling executed Windows-first (`obsidian_search`,
 *   `obsidian_read`, `windows_exec`, `windows_read_file`, `windows_write_file`)
 *   plus `mac_exec` strictly for Mac Git repos and VPS SSH hops;
 * - native base64 vision support, streaming thinking + text deltas, live
 *   `tool_use` / `tool_result` Neo3 frames, `keep_alive: "5m"`, and standard
 *   Claude-compatible JSONL persistence so Neo3 history, sidebar, search, and
 *   session model detection keep working seamlessly.
 */

import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stripAgentOnlyBlocks } from '../shared/agent-only-blocks.js';

import {
  DEFAULT_WIN_OBSIDIAN_ROOT,
  DEFAULT_WIN_WORK_DIR,
  LOCAL_AGENT_TOOLS,
  executeLocalAgentTool,
  type LocalToolExecutionContext,
  type LocalToolExecutionResult,
} from './local-ollama-tools.js';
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
export const DEFAULT_LOCAL_MAX_TOOL_STEPS = 16;

const MAX_HISTORY_MESSAGES = 24;
const MAX_HISTORY_CHARS = 48_000;
const MAX_HISTORY_IMAGE_TURNS = 2;

export type OllamaToolCall = {
  id?: string;
  type?: 'function';
  function: {
    index?: number;
    name: string;
    arguments: Record<string, unknown>;
  };
};

export type OllamaChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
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
  jail?: { root?: string } | null;
  readOnly?: boolean;
};

export type LocalChatWriter = {
  userId?: number | null;
  send: (payload: unknown) => void;
  setSessionId?: (sessionId: string) => void;
};

export type LocalToolExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
) => Promise<LocalToolExecutionResult>;

export type LocalChatDeps = {
  ollamaModel: string;
  baseUrl?: string;
  keepAlive?: string;
  think?: boolean;
  maxOutputTokens?: number;
  maxToolSteps?: number;
  enableTools?: boolean;
  toolExecutor?: LocalToolExecutor;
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

export function buildLocalChatSystemPrompt(
  now: Date = new Date(),
  options: { toolsEnabled?: boolean; cwd?: string } = {},
): string {
  const msk = formatMoscowNow(now);
  const toolsEnabled = options.toolsEnabled !== false;

  if (!toolsEnabled) {
    return [
      'Ты прямой, полезный и честный ИИ-собеседник в чате Neo3.',
      'Отвечай на русском языке (если пользователь не просит другой), кратко, понятно и по делу.',
      'Ты работаешь в режиме обычного чата без доступа к файлам, терминалу и внешним инструментам — не выдумывай выполненные команды и не делай вид, что проверил файлы на диске.',
      'Если пользователь приложил изображения или скриншоты, внимательно разбери их содержимое и отвечай по тому, что реально на них видно.',
      `Текущее время: ${msk} МСК.`,
    ].join('\n');
  }

  const projectLine = options.cwd
    ? `Текущая папка проекта на Mac: ${options.cwd}.`
    : 'Git-репозитории Димы лежат на Mac в /Users/dimasik/Antigravity Project/.';

  return [
    'Ты локальный ИИ-агент Димы в Neo3 (Qwen на его Windows RTX 5070). Отвечай на русском языке, кратко, прямо и по делу. Если вопрос простой — отвечай сразу без лишних вызовов инструментов.',
    '',
    '## Где ты живёшь и инфраструктура Димы',
    `- Основная рабочая машина — **Windows** (i7-14700F, 32 ГБ, RTX 5070, домашний RU IP). Всё, что можно сделать на Windows (браузер, Obsidian, скрипты, Python/Node, скачивание, файлы для Димы), делай на Windows через \`windows_exec\`, \`windows_read_file\`, \`windows_write_file\`. Рабочая папка: \`${DEFAULT_WIN_WORK_DIR}\`.`,
    `- **Obsidian (память Димы)** — локальное зеркало на Windows: \`${DEFAULT_WIN_OBSIDIAN_ROOT}\` (обновляется автоматически через Syncthing, только чтение). Перед задачей про проекты, серверы, ботов, пароли, настройки или правила **сначала ищи в Obsidian** (\`obsidian_search\`, затем \`obsidian_read\`). Не гадай вслепую и не перебирай URL наугад.`,
    '- **Браузер** — ТОЛЬКО копия Firefox `ffx` на Windows через `windows_exec`: `ffx start`, `ffx open "<url>"`, `ffx read`, `ffx click "<текст/селектор>"`, `ffx type "<селектор>" "<текст>"`, `ffx press Enter`, `ffx shot`, `ffx stop` (справка: `obsidian_read` → `wiki/skills/firefox-twin.md`). НИКОГДА не используй Chrome, Chromium, Edge, Playwright или Safari на Mac и не трогай живой Firefox Димы. Оплаты, сообщения людям и удаление через `ffx` — только после явного «да» Димы (`--yes`).',
    '- **Готовые файлы для Димы** (документы, скрипты, картинки, архивы) сохраняй сразу в `C:\\Users\\Администратор\\Downloads\\<понятная-папка>\\` и указывай этот путь в ответе.',
    `- **Mac и VPS** — используй \`mac_exec\` ТОЛЬКО для работы с исходниками Git-проектов на Mac (\`/Users/dimasik/Antigravity Project/\`) и SSH на серверы (\`ssh vps-fi\` — основной прод VPS 92.118.233.67; \`ssh mitya-vps\` — сервер Мити 45.86.61.144). ${projectLine}`,
    '',
    '## Жёсткие правила',
    '- Никогда не удаляй `~/.claude`, `~/Antigravity Project`, `~/Library/LaunchAgents`, `.secrets*` и не переписывай `C:\\Obsidian-Vault`.',
    '- Никогда не выводи в чат ключи, токены и пароли. Не выдумывай выполненные команды — опирайся только на реальный вывод инструментов и приложенные скриншоты.',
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
 * Tool call/result records and internal system reminders are skipped so follow-up
 * turns stay compact within the local context window.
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

    // Merge consecutive assistant text blocks from multi-step tool turns.
    const prev = turns[turns.length - 1];
    if (role === 'assistant' && prev && prev.role === 'assistant') {
      prev.content = `${prev.content}\n\n${cleaned}`.trim();
    } else {
      turns.push({
        role,
        content: cleaned,
        ...(images.length > 0 ? { images } : {}),
      });
    }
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
  options: { now?: Date; systemPrompt?: string; toolsEnabled?: boolean; cwd?: string } = {},
): OllamaChatMessage[] {
  const systemPrompt = options.systemPrompt
    ?? buildLocalChatSystemPrompt(options.now ?? new Date(), {
      toolsEnabled: options.toolsEnabled,
      cwd: options.cwd,
    });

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
  let fromDb: string | null | undefined;
  try {
    fromDb = store?.getSessionByProviderSessionId?.(params.sessionId)?.jsonl_path
      ?? (params.appSessionId ? store?.getSessionById?.(params.appSessionId)?.jsonl_path : undefined)
      ?? store?.getSessionById?.(params.sessionId)?.jsonl_path;
  } catch {
    fromDb = undefined;
  }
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

function parseToolCallArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function normalizeOllamaToolCalls(rawCalls: unknown): OllamaToolCall[] {
  if (!Array.isArray(rawCalls)) return [];
  const result: OllamaToolCall[] = [];
  for (let i = 0; i < rawCalls.length; i += 1) {
    const item = rawCalls[i] as Record<string, unknown> | null | undefined;
    const fn = item?.function as Record<string, unknown> | null | undefined;
    const name = typeof fn?.name === 'string' ? fn.name.trim() : '';
    if (!name) continue;
    const id = typeof item?.id === 'string' && item.id.trim()
      ? item.id.trim()
      : `local_tc_${crypto.randomUUID().slice(0, 12)}`;
    const index = typeof fn?.index === 'number' ? fn.index : i;
    result.push({
      id,
      type: 'function',
      function: {
        index,
        name,
        arguments: parseToolCallArguments(fn?.arguments),
      },
    });
  }
  return result;
}

async function runSingleOllamaStep(params: {
  baseUrl: string;
  requestBody: string;
  fetchImpl: typeof fetch;
  abortController: AbortController;
  ws: LocalChatWriter;
  sid: string;
  stepUuid: string;
}): Promise<{
  thinking: string;
  text: string;
  toolCalls: OllamaToolCall[];
  hasStreamedDelta: boolean;
  promptEvalCount: number;
  evalCount: number;
}> {
  let response: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const candidate = await params.fetchImpl(`${params.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Connection: 'close',
      },
      body: params.requestBody,
      signal: params.abortController.signal,
    });
    if (candidate.ok) {
      response = candidate;
      break;
    }
    const errorText = await candidate.text().catch(() => '');
    const isTransientRunnerCrash =
      candidate.status >= 500
      && /llama-server process has terminated|CUDA error/i.test(errorText);
    if (attempt === 0 && isTransientRunnerCrash && !params.abortController.signal.aborted) {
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
  const collectedToolCalls: OllamaToolCall[] = [];
  let thinkingStarted = false;
  let thinkingFlushed = false;
  let hasStreamedDelta = false;
  let promptEvalCount = 0;
  let evalCount = 0;
  let streamFinished = false;

  const flushThinking = () => {
    if (thinkingStarted && !thinkingFlushed && fullThinking.trim()) {
      thinkingFlushed = true;
      params.ws.send(createNormalizedMessage({
        id: `${params.stepUuid}_thinking`,
        kind: 'thinking',
        content: fullThinking,
        sessionId: params.sid,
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

    const msg = chunk.message as {
      content?: unknown;
      thinking?: unknown;
      tool_calls?: unknown;
    } | undefined;

    if (typeof msg?.thinking === 'string' && msg.thinking.length > 0) {
      if (!thinkingStarted) {
        thinkingStarted = true;
        params.ws.send(createNormalizedMessage({
          kind: 'thinking',
          content: '',
          sessionId: params.sid,
          provider: 'claude',
        }));
      }
      fullThinking += msg.thinking;
    }

    if (typeof msg?.content === 'string' && msg.content.length > 0) {
      flushThinking();
      fullText += msg.content;
      hasStreamedDelta = true;
      params.ws.send(createNormalizedMessage({
        kind: 'stream_delta',
        content: msg.content,
        sessionId: params.sid,
        provider: 'claude',
      }));
    }

    if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
      flushThinking();
      for (const tc of normalizeOllamaToolCalls(msg.tool_calls)) {
        collectedToolCalls.push(tc);
      }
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

  return {
    thinking: fullThinking,
    text: fullText,
    toolCalls: collectedToolCalls,
    hasStreamedDelta,
    promptEvalCount,
    evalCount,
  };
}

/**
 * Runs one chat/agent turn directly against Ollama `/api/chat`, supporting
 * native tool calls (Windows-first + Obsidian + Mac Git repos), streaming
 * thinking, text, and tool events to Neo3, and persisting standard
 * Claude-compatible JSONL transcripts on disk.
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
  const maxToolSteps = deps.maxToolSteps ?? DEFAULT_LOCAL_MAX_TOOL_STEPS;
  const isRestricted = Boolean(options.jail?.root || options.readOnly);
  const toolsEnabled = deps.enableTools ?? !isRestricted;
  const toolExecutor: LocalToolExecutor = deps.toolExecutor ?? executeLocalAgentTool;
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
    const ollamaMessages = buildLocalChatMessages(history, cleanPrompt, currentImages, {
      now: nowFn(),
      toolsEnabled,
      cwd,
    });

    const jsonlRecords: Array<Record<string, unknown>> = [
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
    ];

    let parentUuid = userUuid;
    let lastPromptEvalCount = 0;
    let lastEvalCount = 0;

    const totalSteps = toolsEnabled ? maxToolSteps + 1 : 1;
    for (let step = 0; step < totalSteps; step += 1) {
      const stepUuid = crypto.randomUUID();
      const allowToolsThisStep = toolsEnabled && step < maxToolSteps;

      if (toolsEnabled && step === maxToolSteps) {
        ollamaMessages.push({
          role: 'user',
          content: 'Достигнут лимит шагов инструментов за один ход. Подведи краткий итог того, что уже найдено/сделано, и что осталось.',
        });
      }

      const payload: Record<string, unknown> = {
        model: deps.ollamaModel,
        messages: ollamaMessages,
        stream: true,
        think: thinkEnabled,
        keep_alive: keepAlive,
        options: {
          num_predict: maxOutputTokens,
        },
      };
      if (allowToolsThisStep) {
        payload.tools = LOCAL_AGENT_TOOLS;
      }

      const stepRes = await runSingleOllamaStep({
        baseUrl,
        requestBody: JSON.stringify(payload),
        fetchImpl,
        abortController,
        ws,
        sid,
        stepUuid,
      });

      lastPromptEvalCount = stepRes.promptEvalCount || lastPromptEvalCount;
      lastEvalCount = stepRes.evalCount || lastEvalCount;

      if (stepRes.hasStreamedDelta) {
        ws.send(createNormalizedMessage({
          kind: 'stream_end',
          sessionId: sid,
          provider: 'claude',
        }));
      }

      const stepIso = nowFn().toISOString();

      if (allowToolsThisStep && stepRes.toolCalls.length > 0) {
        const assistantBlocks: Array<Record<string, unknown>> = [];
        if (stepRes.thinking.trim()) {
          assistantBlocks.push({ type: 'thinking', thinking: stepRes.thinking });
        }
        if (stepRes.text.trim()) {
          assistantBlocks.push({ type: 'text', text: stepRes.text });
          ws.send(createNormalizedMessage({
            id: `${stepUuid}_text`,
            kind: 'text',
            role: 'assistant',
            content: stepRes.text,
            sessionId: sid,
            provider: 'claude',
            timestamp: stepIso,
          }));
        }

        for (let i = 0; i < stepRes.toolCalls.length; i += 1) {
          const tc = stepRes.toolCalls[i];
          const toolId = tc.id || `local_tc_${crypto.randomUUID().slice(0, 12)}`;
          tc.id = toolId;
          assistantBlocks.push({
            type: 'tool_use',
            id: toolId,
            name: tc.function.name,
            input: tc.function.arguments,
          });
          ws.send(createNormalizedMessage({
            id: `${stepUuid}_tu_${i}`,
            kind: 'tool_use',
            toolName: tc.function.name,
            toolInput: tc.function.arguments,
            toolId,
            sessionId: sid,
            provider: 'claude',
            timestamp: stepIso,
          }));
        }

        jsonlRecords.push({
          type: 'assistant',
          uuid: stepUuid,
          parentUuid,
          sessionId: sid,
          cwd,
          timestamp: stepIso,
          requestedModel: uiModelId,
          message: {
            id: `msg_${stepUuid}`,
            type: 'message',
            role: 'assistant',
            model: uiModelId,
            content: assistantBlocks,
            usage: {
              input_tokens: stepRes.promptEvalCount,
              output_tokens: stepRes.evalCount,
            },
            stop_reason: 'tool_use',
          },
        });
        parentUuid = stepUuid;

        ollamaMessages.push({
          role: 'assistant',
          content: stepRes.text,
          tool_calls: stepRes.toolCalls,
        });

        const toolResultBlocks: Array<Record<string, unknown>> = [];
        for (const tc of stepRes.toolCalls) {
          if (abortController.signal.aborted) {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          const toolId = tc.id!;
          const execRes = await toolExecutor(tc.function.name, tc.function.arguments, {
            cwd,
            signal: abortController.signal,
          });
          const resIso = nowFn().toISOString();
          ws.send(createNormalizedMessage({
            id: `${stepUuid}_tr_${toolId}`,
            kind: 'tool_result',
            toolId,
            content: execRes.content,
            isError: execRes.isError,
            sessionId: sid,
            provider: 'claude',
            timestamp: resIso,
          }));
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolId,
            content: execRes.content,
            is_error: execRes.isError,
          });
          ollamaMessages.push({
            role: 'tool',
            tool_name: tc.function.name,
            content: execRes.content,
          });
        }

        const toolResultUuid = crypto.randomUUID();
        jsonlRecords.push({
          type: 'user',
          uuid: toolResultUuid,
          parentUuid,
          sessionId: sid,
          cwd,
          timestamp: nowFn().toISOString(),
          message: {
            role: 'user',
            content: toolResultBlocks,
          },
        });
        parentUuid = toolResultUuid;
        continue;
      }

      // Final assistant response for this turn.
      const finalText = stepRes.text.trim()
        ? stepRes.text
        : stepRes.thinking.trim()
          ? stepRes.thinking.trim()
          : 'Модель вернула пустой ответ.';

      ws.send(createNormalizedMessage({
        id: `${stepUuid}_text`,
        kind: 'text',
        role: 'assistant',
        content: finalText,
        sessionId: sid,
        provider: 'claude',
        timestamp: stepIso,
      }));

      const totalUsed = lastPromptEvalCount + lastEvalCount;
      if (totalUsed > 0) {
        const contextWindow = getContextWindow(uiModelId) || getContextWindow(deps.ollamaModel) || DEFAULT_LOCAL_CONTEXT_WINDOW;
        ws.send(createNormalizedMessage({
          kind: 'status',
          text: 'token_budget',
          tokenBudget: {
            used: totalUsed,
            total: contextWindow,
            inputTokens: lastPromptEvalCount,
            outputTokens: lastEvalCount,
            model: uiModelId,
          },
          sessionId: sid,
          provider: 'claude',
        }));
      }

      const assistantBlocks: Array<Record<string, unknown>> = [];
      if (stepRes.thinking.trim()) {
        assistantBlocks.push({ type: 'thinking', thinking: stepRes.thinking });
      }
      assistantBlocks.push({ type: 'text', text: finalText });

      jsonlRecords.push({
        type: 'assistant',
        uuid: stepUuid,
        parentUuid,
        sessionId: sid,
        cwd,
        timestamp: stepIso,
        requestedModel: uiModelId,
        message: {
          id: `msg_${stepUuid}`,
          type: 'message',
          role: 'assistant',
          model: uiModelId,
          content: assistantBlocks,
          usage: {
            input_tokens: lastPromptEvalCount,
            output_tokens: lastEvalCount,
          },
          stop_reason: 'end_turn',
        },
      });
      break;
    }

    await appendJsonlRecords(jsonlPath, jsonlRecords);

    const endIso = nowFn().toISOString();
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

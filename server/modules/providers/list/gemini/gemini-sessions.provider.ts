import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sessionsDb } from '@/modules/database/index.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import { parseAttachedFilesTag, parseImagesInputTag } from '@/shared/image-attachments.js';
import { getContextWindow } from '@/shared/token-pricing.js';
import { listJailGeminiHomes } from '@/shared/user-jail.js';
import type {
  AnyRecord,
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
} from '@/shared/types.js';
import {
  createNormalizedMessage,
  generateMessageId,
  getGeminiHome,
  readObjectRecord,
  readOptionalString,
  sliceTailPage,
} from '@/shared/utils.js';

import { stripAgentOnlyBlocks } from '../../../../../shared/agent-only-blocks.js';

const PROVIDER = 'gemini' as const;
const MAX_LIVE_SESSIONS = 200;

type PendingGeminiSubagent = {
  toolId: string;
  conversationId: string;
  logUri: string | null;
  startedAtMs: number;
  model: string | null;
};

type LiveSessionState = {
  model: string | null;
  streamingTextOpen: boolean;
  activeTextStepIndex: number | null;
  emittedResponseText: boolean;
  emittedTextSteps: Set<number>;
  emittedStepBudget: boolean;
  lastStepError: string | null;
  thinkingByStep: Map<number, string>;
  emittedToolSteps: Set<number>;
  pendingSubagents: Map<string, PendingGeminiSubagent>;
};

const CONTENT_SAFETY_ERROR_RE = /blocked by content safety filters|content safety filter/i;

export function extractGeminiErrorText(record: AnyRecord | null | undefined): string {
  if (!record || typeof record !== 'object') return '';
  const direct = readOptionalString(record.error)
    ?? readOptionalString(record.error_message)
    ?? readOptionalString(record.errorMessage);
  if (direct) return direct;
  if (record.error && typeof record.error === 'object') {
    const nested = readToolErrorText(record.error).trim();
    if (nested) return nested;
  }
  return '';
}

export function formatGeminiErrorMessage(rawError: string): string {
  const trimmed = rawError.trim();
  if (!trimmed) return '';
  if (CONTENT_SAFETY_ERROR_RE.test(trimmed)) {
    return 'Фильтр безопасности Google заблокировал ответ (content safety filters) — попробуй переформулировать запрос, убрать системные команды (например, исключения Windows Defender) или переключить модель.';
  }
  return trimmed;
}

const safeSessionId = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('..')) return null;
  return /^[a-zA-Z0-9._-]+$/.test(trimmed) ? trimmed : null;
};

const safeLookupSessionRow = (sessionId: string) => {
  try {
    return sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
  } catch {
    return null;
  }
};

const formatToolOutput = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const readToolErrorText = (errorValue: unknown): string => {
  const errObj = readObjectRecord(errorValue);
  if (errObj) {
    return readOptionalString(errObj.message) ?? readOptionalString(errObj.error) ?? formatToolOutput(errObj);
  }
  return typeof errorValue === 'string' ? errorValue : '';
};

const buildGeminiTokenBudget = (usage: AnyRecord, model: string | null): AnyRecord => {
  const freshInput = Number(usage.input_tokens ?? usage.inputTokens ?? 0);
  const cacheReadTokens = Number(usage.cache_read_tokens ?? usage.cacheReadTokens ?? 0);
  const outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
  const inputTokens = freshInput + cacheReadTokens;
  const used = inputTokens + outputTokens;

  return {
    used,
    total: getContextWindow(model || 'gemini'),
    model: model || undefined,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
};

const extractUserPromptFromTranscript = (rawContent: string): {
  text: string;
  images?: Array<{ path: string; name?: string }>;
} => {
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(rawContent);
  const baseText = reqMatch
    ? reqMatch[1]
    : rawContent
        .replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '')
        .replace(/<USER_SETTINGS_CHANGE>[\s\S]*$/i, '');

  const cleaned = stripAgentOnlyBlocks(baseText);
  const imagesParsed = parseImagesInputTag(cleaned);
  const filesParsed = parseAttachedFilesTag(imagesParsed.text);
  const attachments = [...imagesParsed.attachments, ...filesParsed.files];
  return {
    text: filesParsed.text.trim(),
    images: attachments.length > 0 ? attachments : undefined,
  };
};

const stripGenericStepHeader = (content: string): string => {
  const withoutTimestamps = content
    .replace(/^Created At:[^\n]*\n(?:Completed At:[^\n]*\n)?/i, '')
    .trim();
  return withoutTimestamps;
};

const GEMINI_SUBAGENT_TOOL_NAME = 'invoke_subagent';

type GeminiSubagentChildTool = {
  toolId: string;
  toolName: string;
  toolInput: unknown;
  toolResult: { content: string; isError: boolean } | null;
  timestamp: string;
};

type GeminiSubagentTranscriptDetails = {
  model: string | null;
  tools: GeminiSubagentChildTool[];
  startedAtMs: number | null;
  finishedAtMs: number | null;
};

const normalizeSubagentModel = (value: unknown): string | null => {
  const raw = readOptionalString(value);
  if (!raw || raw.toLowerCase() === 'inherit') return null;
  return raw;
};

const readPrimarySubagentEntry = (subagentInfo: AnyRecord | null): AnyRecord | null => {
  if (!subagentInfo) return null;
  if (Array.isArray(subagentInfo.subagents)) {
    const first = readObjectRecord(subagentInfo.subagents[0]);
    if (first) return first;
  }
  return subagentInfo;
};

const normalizeSubagentToolInput = (
  rawParams: AnyRecord | null,
  subagentInfo: AnyRecord | null,
  fallbackModel: string | null,
): AnyRecord => {
  const entry = readPrimarySubagentEntry(subagentInfo);
  const description = readOptionalString(rawParams?.description)
    ?? readOptionalString(rawParams?.Role)
    ?? readOptionalString(rawParams?.role)
    ?? readOptionalString(entry?.role);
  const subagentType = readOptionalString(rawParams?.subagent_type)
    ?? readOptionalString(rawParams?.TypeName)
    ?? readOptionalString(rawParams?.type_name)
    ?? readOptionalString(entry?.type_name);
  const prompt = readOptionalString(rawParams?.prompt)
    ?? readOptionalString(rawParams?.Prompt)
    ?? readOptionalString(entry?.initial_prompt);
  const model = normalizeSubagentModel(rawParams?.model)
    ?? normalizeSubagentModel(rawParams?.Model)
    ?? normalizeSubagentModel(entry?.model)
    ?? fallbackModel;
  const conversationId = readOptionalString(entry?.conversation_id)
    ?? readOptionalString(rawParams?.conversationId);
  const logUri = readOptionalString(entry?.log_uri)
    ?? readOptionalString(rawParams?.logUri);

  return {
    ...(rawParams ?? {}),
    ...(description ? { description } : {}),
    ...(subagentType ? { subagent_type: subagentType } : {}),
    ...(prompt ? { prompt } : {}),
    ...(model ? { model } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(logUri ? { logUri } : {}),
  };
};

const parseSubagentLaunchFromGeneric = (
  content: string,
): { conversationId: string | null; logUri: string | null } => {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = readObjectRecord(JSON.parse(content.slice(start, end + 1)));
      if (parsed) {
        return {
          conversationId: readOptionalString(parsed.conversationId) ?? readOptionalString(parsed.conversation_id) ?? null,
          logUri: readOptionalString(parsed.logAbsoluteUri) ?? readOptionalString(parsed.logUri) ?? readOptionalString(parsed.log_uri) ?? null,
        };
      }
    } catch {
      // Fall through to regex extraction.
    }
  }
  const convMatch = /"conversationId"\s*:\s*"([^"]+)"/.exec(content);
  const logMatch = /"logAbsoluteUri"\s*:\s*"([^"]+)"/.exec(content);
  return {
    conversationId: convMatch?.[1] ?? null,
    logUri: logMatch?.[1] ?? null,
  };
};

const parseSubagentMessage = (
  content: string,
): { sender: string; timestamp: string | null; body: string } | null => {
  const match = /\[Message\]\s+timestamp=([^\s]+)\s+sender=([^\s]+)\s+priority=[^\s]+\s+content=([\s\S]*)$/.exec(content);
  if (!match) return null;
  const body = match[3].replace(/\s*<\/SYSTEM_MESSAGE>\s*$/i, '').trim();
  return {
    timestamp: match[1] || null,
    sender: match[2],
    body,
  };
};

const resolveSubagentLogPath = (subagentId: string | null, logUri: string | null): string | null => {
  if (logUri) {
    try {
      const filePath = logUri.startsWith('file://') ? fileURLToPath(logUri) : logUri;
      const dir = path.dirname(filePath);
      const fullCandidate = path.join(dir, 'transcript_full.jsonl');
      if (fsSync.existsSync(fullCandidate)) return fullCandidate;
      if (fsSync.existsSync(filePath)) return filePath;
    } catch {
      // Fall through to brain id lookup.
    }
  }
  if (subagentId) {
    return resolveGeminiTranscriptPath(subagentId);
  }
  return null;
};

const readSubagentTranscriptDetails = (
  subagentId: string | null,
  logUri: string | null,
): GeminiSubagentTranscriptDetails => {
  const empty: GeminiSubagentTranscriptDetails = {
    model: null,
    tools: [],
    startedAtMs: null,
    finishedAtMs: null,
  };
  const filePath = resolveSubagentLogPath(subagentId, logUri);
  if (!filePath) return empty;

  let rawContent: string;
  try {
    rawContent = fsSync.readFileSync(filePath, 'utf8');
  } catch {
    return empty;
  }

  let model: string | null = null;
  let startedAtMs: number | null = null;
  let finishedAtMs: number | null = null;
  const tools: GeminiSubagentChildTool[] = [];
  const pending: GeminiSubagentChildTool[] = [];

  for (const line of rawContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row: AnyRecord | null;
    try {
      row = readObjectRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!row) continue;

    const createdAt = readOptionalString(row.created_at);
    const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN;
    if (Number.isFinite(createdMs)) {
      if (startedAtMs === null) startedAtMs = createdMs;
      finishedAtMs = createdMs;
    }

    const source = readOptionalString(row.source);
    const type = readOptionalString(row.type);
    const stepIndex = typeof row.step_index === 'number' ? row.step_index : tools.length;

    if (source === 'MODEL' && type === 'PLANNER_RESPONSE') {
      pending.length = 0;
      const rowModel = readOptionalString(row.model);
      if (rowModel) model = rowModel;
      if (Array.isArray(row.tool_calls)) {
        row.tool_calls.forEach((rawCall, idx) => {
          const call = readObjectRecord(rawCall);
          if (!call) return;
          const toolName = readOptionalString(call.name) ?? 'Tool';
          const entry: GeminiSubagentChildTool = {
            toolId: `agy_sub_${subagentId ?? 'child'}_${stepIndex}_${idx}`,
            toolName,
            toolInput: call.args ?? call.parameters ?? {},
            toolResult: null,
            timestamp: createdAt ?? new Date().toISOString(),
          };
          tools.push(entry);
          pending.push(entry);
        });
      }
      continue;
    }

    if (source === 'MODEL' && type === 'GENERIC') {
      const target = pending.shift();
      if (target) {
        const isError = row.status === 'ERROR' || Boolean(row.error);
        const rawResult = typeof row.content === 'string'
          ? stripGenericStepHeader(row.content)
          : formatToolOutput(row.error ?? '');
        target.toolResult = {
          content: rawResult || (typeof row.error === 'string' ? row.error : ''),
          isError,
        };
      }
    }
  }

  return { model, tools, startedAtMs, finishedAtMs };
};

const findParentSubagentReplies = (
  parentConvId: string | null,
  subagentIds: ReadonlySet<string>,
): Map<string, { timestamp: string | null; body: string }> => {
  const replies = new Map<string, { timestamp: string | null; body: string }>();
  if (!parentConvId || subagentIds.size === 0) return replies;
  const transcriptPath = resolveGeminiTranscriptPath(parentConvId);
  if (!transcriptPath) return replies;

  let rawContent: string;
  try {
    rawContent = fsSync.readFileSync(transcriptPath, 'utf8');
  } catch {
    return replies;
  }

  for (const line of rawContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row: AnyRecord | null;
    try {
      row = readObjectRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!row || row.type !== 'SYSTEM_MESSAGE' || row.source !== 'SYSTEM') continue;
    if (typeof row.content !== 'string') continue;
    const parsed = parseSubagentMessage(row.content);
    if (!parsed || !subagentIds.has(parsed.sender)) continue;
    replies.set(parsed.sender, {
      timestamp: parsed.timestamp ?? readOptionalString(row.created_at) ?? null,
      body: parsed.body,
    });
  }

  return replies;
};

/**
 * Resolves the on-disk transcript path (`transcript_full.jsonl` preferred,
 * `transcript.jsonl` fallback) for an Antigravity CLI / app conversation.
 */
export function resolveGeminiTranscriptPath(
  sessionId: string,
  options: { providerSessionId?: string | null; jsonlPath?: string | null } = {},
): string | null {
  const row = safeLookupSessionRow(sessionId);
  const explicitPaths = [options.jsonlPath, row?.jsonl_path];
  for (const candidate of explicitPaths) {
    if (typeof candidate === 'string' && candidate.trim() && fsSync.existsSync(candidate)) {
      return candidate;
    }
  }

  const geminiHomes = [getGeminiHome()];
  if (!process.env.GEMINI_HOME?.trim()) {
    for (const jailedHome of listJailGeminiHomes()) {
      if (!geminiHomes.includes(jailedHome)) geminiHomes.push(jailedHome);
    }
  }
  const idCandidates = Array.from(new Set(
    [options.providerSessionId, row?.provider_session_id, sessionId]
      .map((id) => safeSessionId(id))
      .filter((id): id is string => Boolean(id)),
  ));

  const subdirs = ['antigravity-cli', 'antigravity'];
  const fileNames = ['transcript_full.jsonl', 'transcript.jsonl'];
  for (const id of idCandidates) {
    for (const geminiHome of geminiHomes) {
      for (const dir of subdirs) {
        for (const fileName of fileNames) {
          const candidate = path.join(geminiHome, dir, 'brain', id, '.system_generated', 'logs', fileName);
          if (fsSync.existsSync(candidate)) {
            return candidate;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Reads the latest context occupancy snapshot from an Antigravity CLI
 * transcript (accepts either a direct `.jsonl` path or a session id).
 */
export async function readGeminiSessionBudget(
  sessionIdOrPath: string,
  options: { providerSessionId?: string | null; jsonlPath?: string | null } = {},
): Promise<Record<string, unknown>> {
  const directPath = sessionIdOrPath.endsWith('.jsonl') || sessionIdOrPath.includes(path.sep)
    ? (fsSync.existsSync(sessionIdOrPath) ? sessionIdOrPath : null)
    : resolveGeminiTranscriptPath(sessionIdOrPath, options);

  if (!directPath) {
    return { used: null };
  }

  let content: string;
  try {
    content = await readFile(directPath, 'utf8');
  } catch {
    return { used: null };
  }

  const lines = content.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      const row = readObjectRecord(JSON.parse(line));
      if (!row || row.type !== 'PLANNER_RESPONSE') continue;
      const hasTokens =
        typeof row.input_tokens === 'number'
        || typeof row.cache_read_tokens === 'number'
        || typeof row.output_tokens === 'number';
      if (!hasTokens) continue;
      const model = readOptionalString(row.model) ?? null;
      return buildGeminiTokenBudget(row, model);
    } catch {
      // Skip malformed trailing lines.
    }
  }
  return { used: null };
}

/**
 * Antigravity CLI (`agy -p --output-format stream-json`) event reader and
 * disk transcript loader (`transcript_full.jsonl` / `transcript.jsonl`).
 */
export class GeminiSessionsProvider implements IProviderSessions {
  private readonly liveStates = new Map<string, LiveSessionState>();

  private getState(sessionKey: string): LiveSessionState {
    let state = this.liveStates.get(sessionKey);
    if (!state) {
      if (this.liveStates.size >= MAX_LIVE_SESSIONS) {
        const oldest = this.liveStates.keys().next().value;
        if (oldest !== undefined) this.liveStates.delete(oldest);
      }
      state = {
        model: null,
        streamingTextOpen: false,
        activeTextStepIndex: null,
        emittedResponseText: false,
        emittedTextSteps: new Set(),
        emittedStepBudget: false,
        lastStepError: null,
        thinkingByStep: new Map(),
        emittedToolSteps: new Set(),
        pendingSubagents: new Map(),
      };
      this.liveStates.set(sessionKey, state);
    }
    return state;
  }

  private collectCompletedPendingSubagents(
    convId: string | null,
    state: LiveSessionState,
    out: NormalizedMessage[],
  ): void {
    if (state.pendingSubagents.size === 0) return;
    const replies = findParentSubagentReplies(convId, new Set(state.pendingSubagents.keys()));
    if (replies.size === 0) return;

    for (const [subagentId, reply] of replies.entries()) {
      const pending = state.pendingSubagents.get(subagentId);
      if (!pending) continue;
      state.pendingSubagents.delete(subagentId);

      const details = readSubagentTranscriptDetails(subagentId, pending.logUri);
      for (const child of details.tools) {
        out.push(createNormalizedMessage({
          id: `${child.toolId}_call`,
          sessionId: convId,
          provider: PROVIDER,
          kind: 'tool_use',
          toolName: child.toolName,
          toolInput: child.toolInput,
          toolId: child.toolId,
          parentToolUseId: pending.toolId,
          timestamp: child.timestamp,
        }));
        if (child.toolResult) {
          out.push(createNormalizedMessage({
            id: `${child.toolId}_result`,
            sessionId: convId,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId: child.toolId,
            parentToolUseId: pending.toolId,
            content: child.toolResult.content,
            isError: child.toolResult.isError,
            timestamp: child.timestamp,
          }));
        }
      }

      const replyMs = reply.timestamp ? Date.parse(reply.timestamp) : Date.now();
      const durationMs = Number.isFinite(replyMs) && replyMs >= pending.startedAtMs
        ? replyMs - pending.startedAtMs
        : (details.startedAtMs !== null && details.finishedAtMs !== null && details.finishedAtMs >= details.startedAtMs
          ? details.finishedAtMs - details.startedAtMs
          : undefined);

      out.push(createNormalizedMessage({
        id: `${pending.toolId}_notification`,
        sessionId: convId,
        provider: PROVIDER,
        kind: 'task_notification',
        toolId: pending.toolId,
        status: 'completed',
        summary: reply.body || 'Subagent finished',
        timestamp: reply.timestamp ?? new Date().toISOString(),
        usage: {
          toolUses: details.tools.length > 0 ? details.tools.length : undefined,
          durationMs,
        },
      }));
    }
  }

  private flushThinkingStep(
    state: LiveSessionState,
    stepIndex: number,
    out: NormalizedMessage[],
    sessionId: string | null,
    convKey: string,
  ): void {
    const buffered = state.thinkingByStep.get(stepIndex);
    if (!buffered || !buffered.trim()) {
      state.thinkingByStep.delete(stepIndex);
      return;
    }
    state.thinkingByStep.delete(stepIndex);
    out.push(createNormalizedMessage({
      id: `agy_thinking_${convKey}_${stepIndex}`,
      sessionId,
      provider: PROVIDER,
      kind: 'thinking',
      content: buffered,
    }));
  }

  private flushAllThinking(
    state: LiveSessionState,
    out: NormalizedMessage[],
    sessionId: string | null,
    convKey: string,
  ): void {
    for (const stepIndex of Array.from(state.thinkingByStep.keys())) {
      this.flushThinkingStep(state, stepIndex, out, sessionId, convKey);
    }
  }

  private flushTextStream(state: LiveSessionState, out: NormalizedMessage[], sessionId: string | null): void {
    if (!state.streamingTextOpen) return;
    state.streamingTextOpen = false;
    state.activeTextStepIndex = null;
    out.push(createNormalizedMessage({
      kind: 'stream_end',
      sessionId,
      provider: PROVIDER,
    }));
  }

  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (!raw) {
      return [];
    }

    if (raw.event === 'init') {
      const convId = readOptionalString(raw.conversation_id);
      const stateKey = convId || sessionId || 'default';
      const state = this.getState(stateKey);
      const initObj = readObjectRecord(raw.init);
      const initModel = readOptionalString(initObj?.model);
      if (initModel) {
        state.model = initModel;
      }
      state.streamingTextOpen = false;
      state.activeTextStepIndex = null;
      state.emittedResponseText = false;
      state.emittedTextSteps.clear();
      state.emittedStepBudget = false;
      state.lastStepError = null;
      state.thinkingByStep.clear();
      state.emittedToolSteps.clear();
      state.pendingSubagents.clear();
      if (convId) {
        return [createNormalizedMessage({
          kind: 'session_created',
          newSessionId: convId,
          sessionId: convId,
          provider: PROVIDER,
        })];
      }
      return [];
    }

    if (raw.event === 'step_update') {
      const step = readObjectRecord(raw.step_update);
      if (!step) return [];

      const convId = readOptionalString(step.conversation_id) ?? sessionId;
      const convKey = convId || 'default';
      const state = this.getState(convKey);
      const stepType = readOptionalString(step.step_type);
      const stepIndex = typeof step.step_index === 'number' ? step.step_index : -1;
      const stepState = readOptionalString(step.state);
      const out: NormalizedMessage[] = [];

      if (stepType === 'agent_response') {
        if (typeof step.thinking_delta === 'string' && step.thinking_delta) {
          const prev = state.thinkingByStep.get(stepIndex) ?? '';
          state.thinkingByStep.set(stepIndex, prev + step.thinking_delta);
        } else if (typeof step.thinking === 'string' && step.thinking.trim() && !state.thinkingByStep.has(stepIndex)) {
          state.thinkingByStep.set(stepIndex, step.thinking);
        }

        if (typeof step.text_delta === 'string' && step.text_delta) {
          if (state.streamingTextOpen && stepIndex >= 0 && state.activeTextStepIndex !== null && state.activeTextStepIndex !== stepIndex) {
            this.flushTextStream(state, out, convId);
          }
          this.flushThinkingStep(state, stepIndex, out, convId, convKey);
          state.streamingTextOpen = true;
          state.emittedResponseText = true;
          if (stepIndex >= 0) {
            state.activeTextStepIndex = stepIndex;
            state.emittedTextSteps.add(stepIndex);
          }
          out.push(createNormalizedMessage({
            kind: 'stream_delta',
            content: step.text_delta,
            sessionId: convId,
            provider: PROVIDER,
          }));
        }

        if (stepState === 'DONE') {
          this.flushThinkingStep(state, stepIndex, out, convId, convKey);
          const fallbackStepText = typeof step.text === 'string' && step.text.trim()
            ? step.text
            : (typeof step.content === 'string' && step.content.trim() ? step.content : null);
          if (fallbackStepText && (stepIndex < 0 ? !state.streamingTextOpen : !state.emittedTextSteps.has(stepIndex))) {
            state.streamingTextOpen = true;
            state.emittedResponseText = true;
            if (stepIndex >= 0) {
              state.activeTextStepIndex = stepIndex;
              state.emittedTextSteps.add(stepIndex);
            }
            out.push(createNormalizedMessage({
              kind: 'stream_delta',
              content: fallbackStepText,
              sessionId: convId,
              provider: PROVIDER,
            }));
          }
          this.flushTextStream(state, out, convId);
          const usage = readObjectRecord(step.usage);
          if (usage) {
            state.emittedStepBudget = true;
            out.push(createNormalizedMessage({
              sessionId: convId,
              provider: PROVIDER,
              kind: 'status',
              text: 'token_budget',
              tokenBudget: buildGeminiTokenBudget(usage, state.model),
            }));
          }
        } else if (stepState === 'ERROR') {
          this.flushThinkingStep(state, stepIndex, out, convId, convKey);
          this.flushTextStream(state, out, convId);
          const stepError = extractGeminiErrorText(step);
          if (stepError) {
            state.lastStepError = stepError;
          }
          const usage = readObjectRecord(step.usage);
          if (usage) {
            state.emittedStepBudget = true;
            out.push(createNormalizedMessage({
              sessionId: convId,
              provider: PROVIDER,
              kind: 'status',
              text: 'token_budget',
              tokenBudget: buildGeminiTokenBudget(usage, state.model),
            }));
          }
        }
        return out;
      }

      if (stepType === 'system_message' && stepState === 'DONE') {
        this.collectCompletedPendingSubagents(convId, state, out);
        return out;
      }

      if (stepType === 'tool' || stepType === 'subagent') {
        this.flushAllThinking(state, out, convId, convKey);
        this.flushTextStream(state, out, convId);

        const toolInfo = readObjectRecord(step.tool_info);
        const subagentInfo = readObjectRecord(step.subagent_info);
        const toolName = readOptionalString(step.tool_name)
          ?? readOptionalString(toolInfo?.name)
          ?? (stepType === 'subagent' ? GEMINI_SUBAGENT_TOOL_NAME : 'Tool');
        const isSubagent = stepType === 'subagent' || toolName === GEMINI_SUBAGENT_TOOL_NAME;
        const rawParams = readObjectRecord(toolInfo?.parameters);
        const toolInput = isSubagent
          ? normalizeSubagentToolInput(rawParams, subagentInfo, state.model)
          : (toolInfo?.parameters ?? {});
        const toolId = `agy_tool_${convKey}_${stepIndex >= 0 ? stepIndex : generateMessageId(PROVIDER)}`;
        const subagentConvId = isSubagent ? (readOptionalString(toolInput.conversationId) ?? null) : null;
        const subagentLogUri = isSubagent ? (readOptionalString(toolInput.logUri) ?? null) : null;

        if (isSubagent && subagentConvId && !state.pendingSubagents.has(subagentConvId)) {
          state.pendingSubagents.set(subagentConvId, {
            toolId,
            conversationId: subagentConvId,
            logUri: subagentLogUri,
            startedAtMs: Date.now(),
            model: readOptionalString(toolInput.model) ?? state.model,
          });
        }

        if (stepState === 'ACTIVE') {
          if (stepIndex >= 0) {
            state.emittedToolSteps.add(stepIndex);
          }
          out.push(createNormalizedMessage({
            id: `${toolId}_call`,
            sessionId: convId,
            provider: PROVIDER,
            kind: 'tool_use',
            toolName,
            toolInput,
            toolId,
          }));
        } else if (stepState === 'DONE' || stepState === 'ERROR') {
          if (stepIndex < 0 || !state.emittedToolSteps.has(stepIndex)) {
            if (stepIndex >= 0) {
              state.emittedToolSteps.add(stepIndex);
            }
            out.push(createNormalizedMessage({
              id: `${toolId}_call`,
              sessionId: convId,
              provider: PROVIDER,
              kind: 'tool_use',
              toolName,
              toolInput,
              toolId,
            }));
          }

          const isError = stepState === 'ERROR';
          if (isSubagent && isError && subagentConvId) {
            state.pendingSubagents.delete(subagentConvId);
          }
          const resultContent = isError
            ? (readToolErrorText(toolInfo?.error) || formatToolOutput(toolInfo?.output ?? toolInfo?.result) || 'Tool failed')
            : formatToolOutput(toolInfo?.output ?? toolInfo?.result ?? subagentInfo ?? '');

          const subagentModel = isSubagent
            ? (readOptionalString(toolInput.model) ?? state.model ?? PROVIDER)
            : undefined;
          out.push(createNormalizedMessage({
            id: `${toolId}_result`,
            sessionId: convId,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId,
            content: resultContent,
            isError,
            ...(isSubagent && !isError
              ? {
                  toolUseResult: {
                    isAsync: true,
                    status: 'async_launched',
                    resolvedModel: subagentModel,
                    ...(subagentConvId ? { conversationId: subagentConvId } : {}),
                  },
                }
              : {}),
          }));
        }
        return out;
      }

      if (stepState === 'ERROR') {
        const stepError = extractGeminiErrorText(step);
        if (stepError) {
          state.lastStepError = stepError;
        }
      }

      return [];
    }

    if (raw.event === 'result') {
      const result = readObjectRecord(raw.result);
      const convId = readOptionalString(result?.conversation_id) ?? sessionId;
      const convKey = convId || 'default';
      const state = this.getState(convKey);
      const out: NormalizedMessage[] = [];

      this.flushAllThinking(state, out, convId, convKey);
      this.collectCompletedPendingSubagents(convId, state, out);

      const usage = readObjectRecord(result?.usage);
      // Prefer the last per-step occupancy emitted by `step_update`; `result.usage`
      // is cumulative across tool steps and should only act as a single-step fallback.
      if (usage && !state.emittedStepBudget) {
        out.push(createNormalizedMessage({
          sessionId: convId,
          provider: PROVIDER,
          kind: 'status',
          text: 'token_budget',
          tokenBudget: buildGeminiTokenBudget(usage, state.model),
        }));
      }
      state.emittedStepBudget = false;

      const status = readOptionalString(result?.status) ?? '';
      const responseText = typeof result?.response === 'string' ? result.response.trim() : '';
      const explicitError = extractGeminiErrorText(result) || extractGeminiErrorText(raw);
      const deniedActions = Array.isArray(result?.denied_actions) ? result.denied_actions : [];

      if (deniedActions.length > 0 && !responseText && !explicitError) {
        this.flushTextStream(state, out, convId);
        const names = deniedActions
          .map((item) => {
            const rec = readObjectRecord(item);
            return readOptionalString(rec?.display_name) ?? readOptionalString(rec?.action) ?? 'tool';
          })
          .join(', ');
        out.push(createNormalizedMessage({
          kind: 'error',
          content: `Antigravity CLI отклонил вызов (${names}) в headless-режиме без интерактивного подтверждения. Переключите режим на «Обход разрешений» или добавьте allow-правило в ~/.gemini/antigravity-cli/settings.json.`,
          sessionId: convId,
          provider: PROVIDER,
        }));
      } else if (status && status !== 'SUCCESS') {
        this.flushTextStream(state, out, convId);
        // On partial-response failures (exit code 3), `agy` puts previously
        // streamed assistant text into `result.response` and the real failure
        // reason into `result.error`. Never echo assistant text as an error.
        const rawDetail = explicitError
          || state.lastStepError
          || (!state.emittedResponseText && responseText ? responseText : '')
          || readOptionalString(result?.finished_reason)
          || status;
        out.push(createNormalizedMessage({
          kind: 'error',
          content: formatGeminiErrorMessage(rawDetail),
          sessionId: convId,
          provider: PROVIDER,
        }));
      } else if (responseText && !state.emittedResponseText) {
        out.push(createNormalizedMessage({
          kind: 'stream_delta',
          content: responseText,
          sessionId: convId,
          provider: PROVIDER,
        }));
        out.push(createNormalizedMessage({
          kind: 'stream_end',
          sessionId: convId,
          provider: PROVIDER,
        }));
      }

      this.liveStates.delete(convKey);
      return out;
    }

    const text = this.readText(raw);
    if (!text) {
      return [];
    }

    return [createNormalizedMessage({
      kind: 'stream_delta',
      content: text,
      sessionId,
      provider: PROVIDER,
    })];
  }

  private readText(raw: Record<string, unknown>): string | null {
    for (const key of ['content', 'text', 'delta', 'message']) {
      const value = raw[key];
      if (typeof value === 'string' && value.trim()) {
        return value;
      }
    }
    return null;
  }

  async fetchHistory(sessionId: string, options: FetchHistoryOptions = {}): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    const transcriptPath = resolveGeminiTranscriptPath(sessionId, {
      providerSessionId: options.providerSessionId,
    });

    if (!transcriptPath) {
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    let rawContent: string;
    try {
      rawContent = await readFile(transcriptPath, 'utf8');
    } catch {
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    const normalized: NormalizedMessage[] = [];
    const pendingTools: NormalizedMessage[] = [];
    const launchedSubagents = new Map<string, {
      toolId: string;
      startedAtMs: number;
      toolUses: number;
    }>();
    let lastParentModel: string | null = null;
    const providerId = options.providerSessionId || sessionId;

    for (const line of rawContent.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let row: AnyRecord | null;
      try {
        row = readObjectRecord(JSON.parse(trimmed));
      } catch {
        continue;
      }
      if (!row) continue;

      const stepIndex = typeof row.step_index === 'number' ? row.step_index : normalized.length;
      const timestamp = readOptionalString(row.created_at) ?? new Date().toISOString();
      const source = readOptionalString(row.source);
      const type = readOptionalString(row.type);

      if (source === 'USER_EXPLICIT' && type === 'USER_INPUT') {
        const rawUserText = typeof row.content === 'string' ? row.content : '';
        const { text, images } = extractUserPromptFromTranscript(rawUserText);
        if (text || (images && images.length > 0)) {
          normalized.push(createNormalizedMessage({
            id: `agy_hist_${sessionId}_${stepIndex}_user`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'text',
            role: 'user',
            content: text,
            images,
          }));
        }
        continue;
      }

      if (source === 'SYSTEM' && type === 'SYSTEM_MESSAGE' && typeof row.content === 'string') {
        const parsed = parseSubagentMessage(row.content);
        const launched = parsed ? launchedSubagents.get(parsed.sender) : undefined;
        if (parsed && launched) {
          launchedSubagents.delete(parsed.sender);
          const replyTs = parsed.timestamp ?? timestamp;
          const replyMs = Date.parse(replyTs);
          const durationMs = Number.isFinite(replyMs) && replyMs >= launched.startedAtMs
            ? replyMs - launched.startedAtMs
            : undefined;
          normalized.push(createNormalizedMessage({
            id: `agy_hist_${sessionId}_${stepIndex}_subagent_done`,
            sessionId,
            timestamp: replyTs,
            provider: PROVIDER,
            kind: 'task_notification',
            toolId: launched.toolId,
            status: 'completed',
            summary: parsed.body || 'Subagent finished',
            usage: {
              toolUses: launched.toolUses > 0 ? launched.toolUses : undefined,
              durationMs,
            },
          }));
        }
        continue;
      }

      if (source === 'MODEL' && type === 'PLANNER_RESPONSE') {
        pendingTools.length = 0;
        const rowModel = readOptionalString(row.model);
        if (rowModel) lastParentModel = rowModel;

        if (typeof row.thinking === 'string' && row.thinking.trim()) {
          normalized.push(createNormalizedMessage({
            id: `agy_hist_${sessionId}_${stepIndex}_thinking`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'thinking',
            content: row.thinking,
          }));
        }

        if (typeof row.content === 'string' && row.content.trim()) {
          normalized.push(createNormalizedMessage({
            id: `agy_hist_${sessionId}_${stepIndex}_assistant`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'text',
            role: 'assistant',
            content: row.content,
          }));
        }

        if (Array.isArray(row.tool_calls)) {
          row.tool_calls.forEach((rawCall, idx) => {
            const call = readObjectRecord(rawCall);
            if (!call) return;
            const toolId = `agy_tool_${providerId}_${stepIndex}_${idx}`;
            const toolName = readOptionalString(call.name) ?? 'Tool';
            const rawInput = readObjectRecord(call.args ?? call.parameters);
            const toolInput = toolName === GEMINI_SUBAGENT_TOOL_NAME
              ? normalizeSubagentToolInput(rawInput, null, lastParentModel)
              : (call.args ?? call.parameters ?? {});
            const toolMsg = createNormalizedMessage({
              id: `agy_hist_${sessionId}_${stepIndex}_tool_${idx}`,
              sessionId,
              timestamp,
              provider: PROVIDER,
              kind: 'tool_use',
              toolName,
              toolInput,
              toolId,
            });
            normalized.push(toolMsg);
            pendingTools.push(toolMsg);
          });
        }

        const rowError = extractGeminiErrorText(row);
        if (row.status === 'ERROR' && rowError) {
          normalized.push(createNormalizedMessage({
            id: `agy_hist_${sessionId}_${stepIndex}_error`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'error',
            content: formatGeminiErrorMessage(rowError),
          }));
        }
        continue;
      }

      if (source === 'MODEL' && type === 'GENERIC') {
        const targetTool = pendingTools.shift();
        if (targetTool) {
          const isError = row.status === 'ERROR' || Boolean(row.error);
          const rawResult = typeof row.content === 'string'
            ? stripGenericStepHeader(row.content)
            : formatToolOutput(row.error ?? '');
          const resultContent = rawResult || (typeof row.error === 'string' ? row.error : '');
          if (targetTool.toolName === GEMINI_SUBAGENT_TOOL_NAME && !isError) {
            const { conversationId, logUri } = parseSubagentLaunchFromGeneric(resultContent);
            const details = readSubagentTranscriptDetails(conversationId, logUri);
            const existingInput = readObjectRecord(targetTool.toolInput);
            const resolvedModel = details.model
              ?? normalizeSubagentModel(existingInput?.model)
              ?? lastParentModel
              ?? PROVIDER;
            if (details.tools.length > 0) {
              targetTool.subagentTools = details.tools;
            }
            targetTool.toolResult = {
              content: resultContent,
              isError: false,
              toolUseResult: {
                isAsync: true,
                status: 'async_launched',
                resolvedModel,
                ...(conversationId ? { conversationId } : {}),
              },
            };
            if (conversationId && targetTool.toolId) {
              const startedMs = Date.parse(targetTool.timestamp ?? timestamp);
              launchedSubagents.set(conversationId, {
                toolId: targetTool.toolId,
                startedAtMs: Number.isFinite(startedMs) ? startedMs : Date.now(),
                toolUses: details.tools.length,
              });
            }
          } else {
            targetTool.toolResult = {
              content: resultContent,
              isError,
            };
          }
        }
      }
    }

    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);
    const total = normalized.length;
    const { page, hasMore } = sliceTailPage(normalized, normalizedLimit, normalizedOffset);

    return {
      messages: page,
      total,
      hasMore,
      offset: normalizedOffset,
      limit: normalizedLimit,
    };
  }
}

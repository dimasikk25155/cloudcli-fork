import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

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

type LiveSessionState = {
  model: string | null;
  streamingTextOpen: boolean;
  activeTextStepIndex: number | null;
  emittedResponseText: boolean;
  emittedTextSteps: Set<number>;
  emittedStepBudget: boolean;
  thinkingByStep: Map<number, string>;
  emittedToolSteps: Set<number>;
};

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
        thinkingByStep: new Map(),
        emittedToolSteps: new Set(),
      };
      this.liveStates.set(sessionKey, state);
    }
    return state;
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
      state.thinkingByStep.clear();
      state.emittedToolSteps.clear();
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
        }
        return out;
      }

      if (stepType === 'tool' || stepType === 'subagent') {
        this.flushAllThinking(state, out, convId, convKey);
        this.flushTextStream(state, out, convId);

        const toolInfo = readObjectRecord(step.tool_info);
        const subagentInfo = readObjectRecord(step.subagent_info);
        const toolName = readOptionalString(step.tool_name)
          ?? readOptionalString(toolInfo?.name)
          ?? (stepType === 'subagent' ? 'Agent' : 'Tool');
        const toolInput = toolInfo?.parameters
          ?? (subagentInfo ? { conversationId: subagentInfo.conversation_id, logUri: subagentInfo.log_uri } : {});
        const toolId = `agy_tool_${convKey}_${stepIndex >= 0 ? stepIndex : generateMessageId(PROVIDER)}`;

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
          const resultContent = isError
            ? (readToolErrorText(toolInfo?.error) || formatToolOutput(toolInfo?.output ?? toolInfo?.result) || 'Tool failed')
            : formatToolOutput(toolInfo?.output ?? toolInfo?.result ?? subagentInfo ?? '');

          out.push(createNormalizedMessage({
            id: `${toolId}_result`,
            sessionId: convId,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId,
            content: resultContent,
            isError,
          }));
        }
        return out;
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
      const deniedActions = Array.isArray(result?.denied_actions) ? result.denied_actions : [];

      if (deniedActions.length > 0 && !responseText) {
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
        const detail = responseText || status;
        out.push(createNormalizedMessage({
          kind: 'error',
          content: detail,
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

      if (source === 'MODEL' && type === 'PLANNER_RESPONSE') {
        pendingTools.length = 0;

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
            const toolMsg = createNormalizedMessage({
              id: `agy_hist_${sessionId}_${stepIndex}_tool_${idx}`,
              sessionId,
              timestamp,
              provider: PROVIDER,
              kind: 'tool_use',
              toolName: readOptionalString(call.name) ?? 'Tool',
              toolInput: call.args ?? call.parameters ?? {},
              toolId,
            });
            normalized.push(toolMsg);
            pendingTools.push(toolMsg);
          });
        }

        if (row.status === 'ERROR' && typeof row.error === 'string' && row.error.trim() && !row.content) {
          normalized.push(createNormalizedMessage({
            id: `agy_hist_${sessionId}_${stepIndex}_error`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'error',
            content: row.error,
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
          targetTool.toolResult = {
            content: rawResult || (typeof row.error === 'string' ? row.error : ''),
            isError,
          };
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

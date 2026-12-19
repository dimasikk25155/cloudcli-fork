/**
 * Threads (треды): an agent opens real chats of its own project and hands
 * them tasks. A thread is an ordinary chat — in the sidebar with «↳ тред от»,
 * openable and writable by Dima — linked to its parent (`relation:'thread'`).
 *
 * Every tool call is authorised by the thread token of the parent's run
 * (see thread-tokens.ts): the token names the chat and the user, the role and
 * the project access are re-read from the database on every call.
 *
 * Rules (R24i, R25i, R17): threads live only in the parent's project and run
 * as the parent's user; at most 3 threads of a parent work at once; a thread
 * cannot open threads; Claude threads obey the 5-hour guard (local models
 * bypass it — they do not spend the subscription).
 *
 * «Треды готовы» (story 26a): once the parent is idle and every thread of the
 * current batch has settled, the parent gets one message with the results —
 * unless it already read them through thread_status.
 */

import { agentsDb, sessionAttentionDb, sessionLinksDb, sessionsDb, sessionThreadsDb } from '@/modules/database/index.js';
import { agentsService as defaultAgentsService, type AgentsService, type AgentView } from '@/modules/agents/index.js';
import { assertCanLinkNewChild, linkSession } from '@/modules/session-links/index.js';
import { isModOn as defaultIsModOn, MOD_OFF, modOffMessage, type IsModOn } from '@/shared/mods.js';
import { canAccessSession } from '@/shared/project-access.js';
import type { LLMProvider } from '@/shared/types.js';

import { withAgentBrief } from '../../../shared/agent-brief.js';
import { lastReplyTurn, type ReplyTurnMessage } from '../../../shared/reply-turn.js';
import type { RunPhase } from '../../../shared/run-phase.js';
import { threadTokens as defaultThreadTokens, type ThreadTokenOwner, type ThreadTokens } from './thread-tokens.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export const MAX_WORKING_THREADS = 3;
export const MAX_THREAD_WAIT_SEC = 600;
export const THREAD_PROVIDERS = ['claude', 'codex', 'grok', 'gemini'] as const;
export type ThreadProvider = (typeof THREAD_PROVIDERS)[number];

export const DEFAULT_THREAD_PROVIDER: ThreadProvider = 'grok';
export const DEFAULT_THREAD_MODELS: Record<ThreadProvider, string> = {
  grok: 'grok-4.7-build-fast',
  claude: 'opus[1m]',
  codex: 'gpt-6-sol',
  gemini: 'gemini-4-neon',
};
/** Neo3 local models run on the Claude engine (Ollama speaks its protocol). */
export const LOCAL_THREAD_MODELS = ['local-qwen35-9b', 'local-ornith-9b', 'local-qwen36-35b'] as const;

const CLAUDE_THREAD_MODELS = ['opus[1m]', 'sonnet[1m]', 'fable', ...LOCAL_THREAD_MODELS];
const GROK_THREAD_MODELS = ['grok-4.7', 'grok-4.7-build-fast'];
const CODEX_THREAD_MODEL = /^gpt-\d+(?:\.\d+)*-(?:astra|sol)$/;
const GEMINI_THREAD_MODEL = /^(?:gemini-[a-z0-9._-]+|claude-(?:opus|sonnet)-[a-z0-9._-]+)$/i;

export type ThreadState = 'working' | 'waiting' | 'done' | 'failed';

export type ThreadStatusItem = {
  threadId: string;
  title: string | null;
  provider: string;
  model: string | null;
  state: ThreadState;
  reason: string | null;
  /** waiting: what the thread asks. */
  question?: string;
  /** failed: short error. */
  error?: string;
  /** Last assistant text of the thread (clipped), null while there is none. */
  lastReply: string | null;
};

export type ThreadStatusResult = {
  threads: ThreadStatusItem[];
  working: number;
  /** True when `wait` ran out with threads still working. */
  timedOut: boolean;
};

export type SpawnThreadResult = {
  threadId: string;
  title: string;
  provider: ThreadProvider;
  model: string;
  state: 'working';
};

/** One run the threads module asks the chat gateway to start. */
export type ThreadRunStart = {
  sessionId: string;
  userId: number;
  /** Parent chat the run is done for (the thread's parent, or the parent itself). */
  parentSessionId: string;
  content: string;
  options: Record<string, unknown>;
};

/** The chat gateway's side: same run registry, indicator and Stop as a typed message. */
export type ThreadRunControl = {
  /** True when the run was registered and started. */
  start(input: ThreadRunStart): boolean;
  /** Stops the session's live run; false when nothing was running. */
  abort(sessionId: string, actorUserId: number): Promise<boolean>;
};

export type ThreadAttention = {
  state: string;
  reason?: string | null;
  detail?: Record<string, unknown> | null;
};

export type ThreadsDependencies = {
  tokens?: ThreadTokens;
  now?: () => Date;
  isProcessing?: (sessionId: string) => boolean;
  /**
   * Phase of a chat's live run, null = none. A Claude run kept for its
   * background («Фон доживает до конца») is alive for up to two hours while
   * its turn is long over. Absent = every live run is in a turn (`isProcessing`).
   */
  runPhase?: (sessionId: string) => RunPhase | null;
  attentionOf?: (sessionId: string) => ThreadAttention | null;
  fetchMessages?: (sessionId: string) => Promise<ReplyTurnMessage[]>;
  /** Claude 5-hour guard; fails open (an unknown usage never blocks). */
  checkClaudeLimit?: () => Promise<{ blocked: boolean; notice?: string }>;
  /** Model ids of the backend catalog for an engine ([] = unknown). */
  listModels?: (provider: ThreadProvider) => Promise<string[]>;
  /** Re-sends sidebar cards (new thread, parent's «треды: N»). */
  broadcastUpsert?: (sessionId: string) => void;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /** «Треды» switched off for the user → no new thread or message; running ones finish. */
  isModOn?: IsModOn;
  /** «Агенты»: the helpers `spawn_thread{agent}` opens by name. */
  agents?: Pick<AgentsService, 'findByName' | 'list' | 'briefFor'>;
};

export class ThreadsError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ThreadsError';
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const TITLE_MAX = 60;
const REPLY_MAX = 4000;
const SUMMARY_REPLY_MAX = 400;

function refuse(code: string, message: string, status: number): never {
  throw new ThreadsError(code, message, status);
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

function titleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split('\n')[0]?.trim() ?? '';
  return clip(firstLine || 'Тред', TITLE_MAX);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isThreadProvider(value: string): value is ThreadProvider {
  return (THREAD_PROVIDERS as readonly string[]).includes(value);
}

function isAllowedModel(provider: ThreadProvider, model: string): boolean {
  if (provider === 'claude') return CLAUDE_THREAD_MODELS.includes(model);
  if (provider === 'grok') return GROK_THREAD_MODELS.includes(model);
  if (provider === 'gemini') return GEMINI_THREAD_MODEL.test(model);
  return CODEX_THREAD_MODEL.test(model);
}

function isLocalModel(model: string): boolean {
  return (LOCAL_THREAD_MODELS as readonly string[]).includes(model);
}

async function defaultFetchMessages(sessionId: string): Promise<ReplyTurnMessage[]> {
  const { sessionsService } = await import('@/modules/providers/index.js');
  const history = await sessionsService.fetchHistory(sessionId, { limit: 60, offset: 0 });
  return history.messages as ReplyTurnMessage[];
}

async function defaultCheckClaudeLimit(): Promise<{ blocked: boolean; notice?: string }> {
  try {
    const { checkUsageGuard, buildUsageGuardNotice } = await import('@/shared/claude-usage.js');
    const guard = await checkUsageGuard();
    return guard.blocked ? { blocked: true, notice: buildUsageGuardNotice(guard) } : { blocked: false };
  } catch {
    return { blocked: false };
  }
}

async function defaultListModels(provider: ThreadProvider): Promise<string[]> {
  try {
    const { providerModelsService } = await import('@/modules/providers/index.js');
    const result = await providerModelsService.getProviderModels(provider as LLMProvider);
    return (result.models?.OPTIONS ?? []).map((option: { value: string }) => option.value);
  } catch {
    return [];
  }
}

function defaultAttentionOf(sessionId: string): ThreadAttention | null {
  const row = sessionAttentionDb.get(sessionId);
  if (!row) return null;
  let detail: Record<string, unknown> | null = null;
  try {
    detail = row.detail_json ? JSON.parse(row.detail_json) as Record<string, unknown> : null;
  } catch {
    detail = null;
  }
  return { state: row.state, reason: row.reason, detail };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createThreadsService(dependencies: ThreadsDependencies = {}) {
  const tokens = dependencies.tokens ?? defaultThreadTokens;
  const now = dependencies.now ?? (() => new Date());
  const attentionOf = dependencies.attentionOf ?? defaultAttentionOf;
  const isModOn = dependencies.isModOn ?? defaultIsModOn;
  const agents = dependencies.agents ?? defaultAgentsService;
  const fetchMessages = dependencies.fetchMessages ?? defaultFetchMessages;
  const checkClaudeLimit = dependencies.checkClaudeLimit ?? defaultCheckClaudeLimit;
  const listModels = dependencies.listModels ?? defaultListModels;
  const sleep = dependencies.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const pollMs = dependencies.pollMs ?? 2000;
  const broadcastUpsert = dependencies.broadcastUpsert ?? ((sessionId: string) => {
    void import('@/modules/websocket/index.js')
      .then(({ chatRunRegistry }) => chatRunRegistry.broadcastSessionUpsert(sessionId))
      .catch(() => {});
  });

  // The registry lookup is synchronous once loaded; tests inject their own.
  let registryRunPhase: ((sessionId: string) => RunPhase | null) | null = null;
  const phaseNow = (sessionId: string): RunPhase | null => {
    if (dependencies.runPhase) return dependencies.runPhase(sessionId);
    if (dependencies.isProcessing) return dependencies.isProcessing(sessionId) ? 'running' : null;
    return registryRunPhase ? registryRunPhase(sessionId) : null;
  };
  /** The chat has a live run — «Стоп» has something to stop. */
  const isProcessingNow = (sessionId: string): boolean => phaseNow(sessionId) !== null;
  /**
   * A turn is going: nothing can be written to the chat. A held run between
   * turns («ждёт помощников», parked) takes a message into its live process.
   */
  const isInTurnNow = (sessionId: string): boolean => phaseNow(sessionId) === 'running';
  /**
   * The thread still works: in a turn, or waiting for its own helpers. A
   * parked one has answered — only a background command of its own lives on.
   */
  const isWorkingNow = (sessionId: string): boolean => {
    const phase = phaseNow(sessionId);
    return phase === 'running' || phase === 'waiting_helpers';
  };
  const ensureRegistry = async (): Promise<void> => {
    if (dependencies.runPhase || dependencies.isProcessing || registryRunPhase) return;
    const { chatRunRegistry } = await import('@/modules/websocket/index.js');
    registryRunPhase = (sessionId) => chatRunRegistry.runPhase(sessionId);
  };

  let runControl: ThreadRunControl | null = null;
  /** Parents a «Треды готовы» message is being prepared for (one at a time). */
  const notifying = new Set<string>();
  /** Threads being opened per parent (reserved places under the limit of 3). */
  const openingByParent = new Map<string, number>();

  function requireRunControl(): ThreadRunControl {
    if (!runControl) refuse('THREADS_UNAVAILABLE', 'Треды сейчас недоступны: сервер ещё запускается', 503);
    return runControl;
  }

  /** Token → its chat and user, with the project access re-checked now. */
  function authorize(token: unknown): ThreadTokenOwner {
    const owner = tokens.resolve(token);
    if (!owner) refuse('TOKEN_INVALID', 'Токен треда недействителен или истёк — тред недоступен в этом прогоне', 401);
    if (!sessionsDb.getSessionById(owner.sessionId)) refuse('SESSION_NOT_FOUND', 'Чат, которому выдан токен, не найден', 404);
    if (!canAccessSession({ id: owner.userId }, owner.sessionId)) refuse('ACCESS_DENIED', 'Нет доступа к этому чату', 403);
    return owner;
  }

  /**
   * New work for threads (open one, write to one) only while the user keeps
   * «Треды» on. Status and stop stay available: running threads finish.
   */
  function requireThreadsOn(owner: ThreadTokenOwner): void {
    if (!isModOn(owner.userId, 'modThreads')) {
      refuse(MOD_OFF, `${modOffMessage('modThreads')}. Сделай работу сам в этом чате.`, 409);
    }
  }

  /** A thread of the token's chat, or THREAD_NOT_FOUND. */
  function ownThread(owner: ThreadTokenOwner, threadId: unknown) {
    const id = readString(threadId);
    const row = id ? sessionThreadsDb.get(id) : null;
    if (!row || row.parent_session_id !== owner.sessionId || !sessionsDb.getSessionById(id)) {
      refuse('THREAD_NOT_FOUND', 'У этого чата нет такого треда', 404);
    }
    return row;
  }

  /**
   * The agent a `spawn_thread{agent}` names, or undefined without `agent`.
   * Mod «Агенты» off → MOD_OFF; unknown name → AGENT_NOT_FOUND with the names;
   * non-admin → the agents service refuses (ADMIN_ONLY).
   */
  function resolveAgent(owner: ThreadTokenOwner, rawName: unknown): AgentView | undefined {
    const name = readString(rawName);
    if (!name) return undefined;
    if (!isModOn(owner.userId, 'modAgents')) {
      refuse(MOD_OFF, `${modOffMessage('modAgents')}. Сделай работу сам или открой обычный тред без agent.`, 409);
    }
    try {
      const found = agents.findByName(owner.userId, name);
      if (found) return found;
      const names = agents.list(owner.userId).map((agent) => agent.name);
      refuse(
        'AGENT_NOT_FOUND',
        `Агента «${name}» нет. ${names.length ? `Есть: ${names.join(', ')}` : 'Агентов пока нет — их создаёт человек в панели «Агенты»'}`,
        404,
      );
    } catch (error) {
      if (error instanceof ThreadsError) throw error;
      const known = error as { code?: unknown; message?: unknown; statusCode?: unknown };
      if (typeof known.code === 'string') {
        refuse(known.code, typeof known.message === 'string' ? known.message : 'Агенты недоступны', typeof known.statusCode === 'number' ? known.statusCode : 403);
      }
      throw error;
    }
  }

  async function resolveEngine(rawProvider: string, rawModel: string): Promise<{ provider: ThreadProvider; model: string }> {
    let providerName = rawProvider.toLowerCase();
    let model = rawModel;
    if (providerName === 'local') {
      providerName = 'claude';
      model = model || LOCAL_THREAD_MODELS[0];
    }
    if (!providerName && isLocalModel(model)) providerName = 'claude';
    const provider = providerName || DEFAULT_THREAD_PROVIDER;
    if (!isThreadProvider(provider)) {
      refuse('PROVIDER_NOT_ALLOWED', `Тред можно открыть только на gemini, claude, codex, grok или local, а не на «${provider}»`, 400);
    }

    const catalog = await listModels(provider);
    if (!model) {
      const fallback = DEFAULT_THREAD_MODELS[provider];
      model = provider === 'codex' || provider === 'gemini'
        ? (catalog.includes(fallback) ? fallback : catalog.find((value) => isAllowedModel(provider, value)) ?? fallback)
        : fallback;
    }
    const inCatalog = catalog.length === 0 || catalog.includes(model) || isLocalModel(model);
    if (!isAllowedModel(provider, model) || !inCatalog) {
      const allowed = provider === 'claude'
        ? CLAUDE_THREAD_MODELS.join(', ')
        : provider === 'grok'
          ? GROK_THREAD_MODELS.join(', ')
          : provider === 'gemini'
            ? (catalog.filter((value) => isAllowedModel('gemini', value)).join(', ') || DEFAULT_THREAD_MODELS.gemini)
            : (catalog.filter((value) => isAllowedModel('codex', value)).join(', ') || 'семейства astra/sol');
      refuse('MODEL_NOT_ALLOWED', `Модель «${model}» для ${provider} не разрешена. Можно: ${allowed}`, 400);
    }
    return { provider, model };
  }

  async function statusOf(threadId: string): Promise<ThreadStatusItem> {
    const session = sessionsDb.getSessionById(threadId);
    const row = sessionThreadsDb.get(threadId);
    const working = isWorkingNow(threadId);
    const attention = working ? null : attentionOf(threadId);
    const rawState = attention?.state;
    const state: ThreadState = working
      ? 'working'
      : rawState === 'waiting' || rawState === 'failed' || rawState === 'done'
        ? rawState
        : rawState === 'working' ? 'working' : 'done';

    let lastReply: string | null = null;
    try {
      const turn = lastReplyTurn(await fetchMessages(threadId));
      lastReply = turn ? clip(turn.assistant, REPLY_MAX) : null;
    } catch {
      lastReply = null;
    }

    const item: ThreadStatusItem = {
      threadId,
      title: session?.custom_name?.trim() || null,
      provider: session?.provider ?? row?.provider ?? 'unknown',
      model: row?.model ?? null,
      state,
      reason: working ? null : (attention?.reason ?? null),
      lastReply,
    };
    const detail = attention?.detail ?? null;
    if (state === 'waiting') {
      const question = readString(detail?.question) || readString(detail?.excerpt);
      if (question) item.question = clip(question, 1000);
    }
    if (state === 'failed') {
      const error = readString(detail?.error);
      if (error) item.error = clip(error, 500);
    }
    return item;
  }

  function startRun(input: ThreadRunStart): boolean {
    const control = requireRunControl();
    try {
      return control.start(input);
    } catch (error) {
      console.error('[Threads] Run failed to start', {
        sessionId: input.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  // --- tools ---------------------------------------------------------------

  async function spawnThread(token: unknown, input: Record<string, unknown>): Promise<SpawnThreadResult> {
    await ensureRegistry();
    // Everything from here to the reservation is synchronous: parallel calls
    // cannot all pass the limit before any of them has started its thread.
    const owner = authorize(token);
    requireThreadsOn(owner);
    const prompt = readString(input.prompt);
    if (!prompt) refuse('PROMPT_REQUIRED', 'Нужна задача для треда (prompt)', 400);

    const parentLink = sessionLinksDb.getRow(owner.sessionId);
    if (parentLink?.relation === 'thread' && parentLink.parent_session_id) {
      refuse('NESTED_THREAD', 'Тред не может открывать свои треды — вернись с итогом к родителю', 403);
    }

    const working = sessionThreadsDb.listByParent(owner.sessionId).filter((row) => isWorkingNow(row.thread_session_id)).length;
    const opening = openingByParent.get(owner.sessionId) ?? 0;
    if (working + opening >= MAX_WORKING_THREADS) {
      refuse(
        'THREAD_LIMIT',
        `Уже работают или открываются ${working + opening} треда из ${MAX_WORKING_THREADS} — дождись, пока какой-нибудь закончит (thread_status с wait), или останови его`,
        429,
      );
    }
    // The place is held until the thread's run has started (then it counts as
    // working) or the attempt failed.
    openingByParent.set(owner.sessionId, opening + 1);
    try {
      return await openThread(owner, prompt, input);
    } finally {
      const left = (openingByParent.get(owner.sessionId) ?? 1) - 1;
      if (left > 0) openingByParent.set(owner.sessionId, left);
      else openingByParent.delete(owner.sessionId);
    }
  }

  async function openThread(owner: ThreadTokenOwner, prompt: string, input: Record<string, unknown>): Promise<SpawnThreadResult> {
    const parent = sessionsDb.getSessionById(owner.sessionId);
    const projectPath = parent?.project_path ?? '';
    if (!projectPath) refuse('PROJECT_REQUIRED', 'У чата нет проекта — тред открыть негде', 400);

    const agent = resolveAgent(owner, input.agent);
    const explicitProvider = readString(input.provider);
    const explicitModel = readString(input.model);
    const inheritGemini = !explicitProvider && !agent && parent?.provider === 'gemini';
    const { provider, model } = await resolveEngine(
      explicitProvider || agent?.provider || (inheritGemini ? 'gemini' : ''),
      explicitModel
        || (agent && (!explicitProvider || explicitProvider === agent.provider) ? agent.model : '')
        || (inheritGemini && parent?.model && isAllowedModel('gemini', parent.model) ? parent.model : ''),
    );
    // The agent's effort belongs to its own engine and model only.
    const agentEffort = agent?.effort && provider === agent.provider && model === agent.model ? agent.effort : null;
    if (provider === 'claude' && !isLocalModel(model)) {
      const guard = await checkClaudeLimit();
      if (guard.blocked) {
        refuse(
          'CLAUDE_LIMIT',
          `Тред на Claude не открыт: 5-часовой лимит подписки почти исчерпан. ${guard.notice ?? ''} Открой тред на gemini, grok или local.`.trim(),
          429,
        );
      }
    }

    const user = { id: owner.userId };
    try {
      assertCanLinkNewChild({ parentSessionId: owner.sessionId, relation: 'thread', projectPath, user });
    } catch (error) {
      refuse('ACCESS_DENIED', error instanceof Error ? error.message : 'Нет доступа', 403);
    }

    const { sessionsService } = await import('@/modules/providers/index.js');
    const created = sessionsService.createAppSession(provider, projectPath);
    const threadId = created.sessionId;
    const baseTitle = readString(input.title) || titleFromPrompt(prompt);
    const title = clip(agent ? `${agent.name}: ${baseTitle}` : baseTitle, TITLE_MAX);
    const stamp = now().toISOString();
    try {
      linkSession({ childSessionId: threadId, parentSessionId: owner.sessionId, relation: 'thread', user });
      sessionsDb.updateSessionCustomName(threadId, title);
      sessionThreadsDb.insert({
        thread_session_id: threadId,
        parent_session_id: owner.sessionId,
        user_id: owner.userId,
        provider,
        model,
        permission_mode: owner.permissionMode,
        created_at: stamp,
        started_at: stamp,
        seen_at: null,
        notified_at: null,
      });
      if (agent) agentsDb.linkSession(threadId, agent.id, owner.userId);
    } catch (error) {
      if (agent) agentsDb.unlinkSession(threadId);
      sessionThreadsDb.delete(threadId);
      sessionsDb.deleteSessionById(threadId);
      throw error;
    }

    // The role and memory travel as a hidden block the chat never shows (story 3).
    const content = agent ? withAgentBrief(agents.briefFor(owner.userId, agent.id), prompt) : prompt;
    const options: Record<string, unknown> = { model, projectPath };
    if (owner.permissionMode) options.permissionMode = owner.permissionMode;
    if (agentEffort) options.effort = agentEffort;
    // Local models spend no subscription: the 5-hour guard is not theirs.
    if (isLocalModel(model)) options.usageGuardOverride = true;
    const started = startRun({ sessionId: threadId, userId: owner.userId, parentSessionId: owner.sessionId, content, options });
    if (!started) {
      if (agent) agentsDb.unlinkSession(threadId);
      sessionThreadsDb.delete(threadId);
      sessionsDb.deleteSessionById(threadId);
      refuse('RUN_NOT_STARTED', 'Тред создан, но прогон не запустился — попробуй ещё раз', 500);
    }

    broadcastUpsert(threadId);
    broadcastUpsert(owner.sessionId);
    return { threadId, title, provider, model, state: 'working' };
  }

  async function threadStatus(token: unknown, input: Record<string, unknown>): Promise<ThreadStatusResult> {
    const owner = authorize(token);
    await ensureRegistry();
    const targets = input.threadId !== undefined && input.threadId !== null && input.threadId !== ''
      ? [ownThread(owner, input.threadId).thread_session_id]
      : sessionThreadsDb.listByParent(owner.sessionId).map((row) => row.thread_session_id);

    const requested = Number(input.wait);
    const waitMs = Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_THREAD_WAIT_SEC) * 1000 : 0;
    const deadline = now().getTime() + waitMs;
    const anyWorking = () => targets.some((id) => isWorkingNow(id));
    while (waitMs > 0 && anyWorking() && now().getTime() < deadline) {
      await sleep(Math.min(pollMs, Math.max(0, deadline - now().getTime())));
    }

    const threads = await Promise.all(targets.map((id) => statusOf(id)));
    const settled = threads.filter((thread) => thread.state !== 'working').map((thread) => thread.threadId);
    sessionThreadsDb.markSeen(settled, now().toISOString());
    const working = threads.length - settled.length;
    return { threads, working, timedOut: waitMs > 0 && working > 0 };
  }

  async function messageThread(token: unknown, input: Record<string, unknown>): Promise<{ threadId: string; state: 'working' }> {
    const owner = authorize(token);
    requireThreadsOn(owner);
    await ensureRegistry();
    const row = ownThread(owner, input.threadId);
    const text = readString(input.text);
    if (!text) refuse('TEXT_REQUIRED', 'Нужен текст сообщения для треда (text)', 400);
    if (isInTurnNow(row.thread_session_id)) {
      refuse('THREAD_BUSY', 'Тред занят — дождись конца его хода (thread_status с wait) или останови его (stop_thread)', 409);
    }
    const options: Record<string, unknown> = {};
    if (row.model) options.model = row.model;
    if (row.permission_mode) options.permissionMode = row.permission_mode;
    if (row.model && isLocalModel(row.model)) options.usageGuardOverride = true;
    const started = startRun({
      sessionId: row.thread_session_id,
      userId: owner.userId,
      parentSessionId: owner.sessionId,
      content: text,
      options,
    });
    if (!started) refuse('THREAD_BUSY', 'Тред занят — сообщение не отправлено', 409);
    sessionThreadsDb.markStarted(row.thread_session_id, now().toISOString());
    return { threadId: row.thread_session_id, state: 'working' };
  }

  async function stopThread(token: unknown, input: Record<string, unknown>): Promise<{ threadId: string; stopped: boolean }> {
    const owner = authorize(token);
    await ensureRegistry();
    const row = ownThread(owner, input.threadId);
    if (!isProcessingNow(row.thread_session_id)) {
      return { threadId: row.thread_session_id, stopped: false };
    }
    const stopped = await requireRunControl().abort(row.thread_session_id, owner.userId);
    return { threadId: row.thread_session_id, stopped };
  }

  async function callTool(token: unknown, name: string, input: Record<string, unknown>): Promise<unknown> {
    if (name === 'workspace_action') {
      const owner = authorize(token);
      const { callWorkspaceTool } = await import('../agent-workspace/index.js');
      return callWorkspaceTool(owner.userId, owner.sessionId, input);
    }
    switch (name) {
      case 'spawn_thread': return spawnThread(token, input);
      case 'thread_status': return threadStatus(token, input);
      case 'message_thread': return messageThread(token, input);
      case 'stop_thread': return stopThread(token, input);
      default: return refuse('UNKNOWN_TOOL', `Нет такого инструмента: ${name}`, 404);
    }
  }

  // --- «Треды готовы» --------------------------------------------------------

  function describeForParent(item: ThreadStatusItem, index: number): string {
    const head = `${index + 1}. «${item.title ?? 'Тред'}» (${item.provider}${item.model ? ` · ${item.model}` : ''})`;
    if (item.state === 'failed') {
      return `${head} — ошибка: ${clip(item.error ?? 'прогон не удался', SUMMARY_REPLY_MAX)}`;
    }
    if (item.state === 'waiting') {
      return `${head} — ждёт ответа: ${clip(item.question ?? item.lastReply ?? 'вопрос в чате треда', SUMMARY_REPLY_MAX)}`;
    }
    return `${head} — готово: ${item.lastReply ? clip(item.lastReply, SUMMARY_REPLY_MAX) : 'без текста ответа'}`;
  }

  /**
   * In a turn, or waiting for a human (a question, a plan, an approval, a
   * question in text). A parent whose process is only kept for its background
   * is between turns — free: the message goes into that live process.
   */
  function parentIsBusy(parentSessionId: string): boolean {
    if (isInTurnNow(parentSessionId)) return true;
    return attentionOf(parentSessionId)?.state === 'waiting';
  }

  async function notifyParentIfReady(parentSessionId: string): Promise<void> {
    if (notifying.has(parentSessionId) || !runControl) return;
    notifying.add(parentSessionId);
    try {
      if (parentIsBusy(parentSessionId)) return;
      const pending = sessionThreadsDb.listByParent(parentSessionId)
        .filter((row) => row.seen_at === null && row.notified_at === null);
      if (pending.length === 0) return;
      if (pending.some((row) => isWorkingNow(row.thread_session_id))) return;

      const items = await Promise.all(pending.map((row) => statusOf(row.thread_session_id)));
      if (items.some((item) => item.state === 'working') || parentIsBusy(parentSessionId)) return;

      const content = [
        'Треды готовы:',
        ...items.map(describeForParent),
        '',
        'Полные ответы — thread_status; дописать в тред — message_thread.',
      ].join('\n');
      const options: Record<string, unknown> = {};
      const mode = pending[pending.length - 1].permission_mode;
      if (mode) options.permissionMode = mode;
      // Synchronous start: nothing can slip in before the batch is marked.
      // Not started (someone wrote to the parent meanwhile) → the batch waits
      // for the end of that run.
      const started = startRun({
        sessionId: parentSessionId,
        userId: pending[0].user_id,
        parentSessionId,
        content,
        options,
      });
      if (started) {
        sessionThreadsDb.markNotified(pending.map((row) => row.thread_session_id), now().toISOString());
      }
    } finally {
      notifying.delete(parentSessionId);
    }
  }

  /**
   * Any status change: a thread settled, or a parent finished its turn. Also
   * the gateway's turn boundary (server/index.js): a held run that went
   * between turns or ended may change no status at all.
   */
  async function handleAttentionChange(sessionId: string): Promise<void> {
    try {
      await ensureRegistry();
      const asThread = sessionThreadsDb.get(sessionId);
      if (asThread) {
        await notifyParentIfReady(asThread.parent_session_id);
        return;
      }
      if (sessionThreadsDb.listByParent(sessionId).length > 0) {
        await notifyParentIfReady(sessionId);
      }
    } catch (error) {
      console.error('[Threads] «Треды готовы» check failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    spawnThread,
    threadStatus,
    messageThread,
    stopThread,
    callTool,
    handleAttentionChange,
    setRunControl(control: ThreadRunControl): void {
      runControl = control;
    },
  };
}

export type ThreadsService = ReturnType<typeof createThreadsService>;

export const threadsService: ThreadsService = createThreadsService();

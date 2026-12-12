import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { getArtifactAutoPublish } from '@/modules/artifacts/index.js';
import { improvementIdeas, createIdeaCollector } from '@/modules/improvement-ideas/index.js';
import { agentsDb, projectsDb, sessionsDb, runDurationsDb, answerHash } from '@/modules/database/index.js';
import { generateDisplayName } from '@/modules/projects/index.js';
import { linksOfRow } from '@/modules/session-links/index.js';
import { sessionAttention } from '@/modules/session-attention/index.js';
import { ChatSessionWriter } from '@/modules/websocket/services/chat-session-writer.service.js';
import { broadcastProjectEvent } from '@/modules/websocket/services/project-access.service.js';
import { logChatEvent } from '@/shared/chat-event-log.js';
import { isModOn, type IsModOn, type ModUserId } from '@/shared/mods.js';
import type {
  LLMProvider,
  NormalizedMessage,
  RealtimeClientConnection,
} from '@/shared/types.js';

import type { RunPhase } from '../../../../shared/run-phase.js';

type ChatRunStatus = 'running' | 'completed';

/**
 * One live (or recently finished) provider run for a single app session.
 *
 * State notes — why each mutable field is essential:
 * - `providerSessionId`: the provider-native id captured mid-run. The abort
 *   handler needs it to address the provider runtime, and the DB mapping is
 *   written from it so history/resume work after the run.
 * - `status`: drives `chat_subscribed.isProcessing`, prevents double sends
 *   into the same session, and guards the synthetic-complete fallback in the
 *   chat handler (only emitted when a runtime died without completing).
 * - `lastSeq` / `events`: the per-run event log. Every live event gets a
 *   monotonically increasing `seq` and is buffered so a reconnecting client
 *   can replay exactly the events it missed via `chat.subscribe`.
 */
type ChatRun = {
  runId: string;
  monotonicStart: number;
  /** Monotonic clock of the run (`performance.now` outside tests). */
  now: () => number;
  /**
   * «Время размышления»: when the previous main-thread event passed, the
   * thinking summed so far, and whether the turn showed any thinking at all.
   */
  lastEventAt: number;
  thinkingMs: number;
  sawThinking: boolean;
  /**
   * Gap between the previous event and the first `stream_delta` of a streamed
   * assistant block. Engines that only report hidden thinking at step end
   * (Antigravity `usage.thinking_tokens`) consume this gap via an empty
   * `thinking` marker emitted right before `stream_end`.
   */
  preStreamGapMs: number | null;
  lastAnswer: string | null;
  /** Accumulated assistant text for streaming-only engines (`gemini`, `opencode`). */
  streamBuffer: string;
  appSessionId: string;
  provider: LLMProvider;
  providerSessionId: string | null;
  status: ChatRunStatus;
  lastSeq: number;
  events: NormalizedMessage[];
  writer: ChatSessionWriter;
  startedAt: number;
  completedAt: number | null;
  /**
   * Abort that arrived before the runtime announced its native session id —
   * fired the moment it does (see `armPendingAbort`).
   */
  pendingAbort: ((providerSessionId: string) => void) | null;
  /** Who started the run and in which project — owner of the session status row. */
  userId: string | number | null;
  projectId: string | null;
  /** The engine can stop a background task (it has a stop in stopTaskFns). */
  canStopTasks: boolean;
  ideas: ReturnType<typeof createIdeaCollector>;
  /**
   * «Фон доживает до конца»: where a held Claude run is, by its last
   * `run_phase` frame. `running` for every run that reports no phases.
   */
  phase: RunPhase;
  /** The run was between turns at least once — its end may change no status at all. */
  wasHeld: boolean;
};

const RUN_PHASES: ReadonlySet<string> = new Set<RunPhase>(['running', 'waiting_helpers', 'parked']);

/**
 * Turn boundaries of live runs that session-attention may stay silent about:
 * a held run went between turns («ждёт помощников» changes no status), or a
 * run that was held ended (parked «готово» → «готово»). The message queue
 * listens — see server/index.js.
 */
const turnBoundaryListeners = new Set<(appSessionId: string) => void>();

function announceTurnBoundary(appSessionId: string): void {
  for (const listener of turnBoundaryListeners) {
    try {
      listener(appSessionId);
    } catch (error) {
      console.error('[ChatRunRegistry] Turn boundary listener failed', {
        appSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * How long a completed run stays available for replay. Covers the window
 * between a run finishing and the client refreshing history over REST (for
 * example when the browser tab was asleep while the run completed).
 */
const COMPLETED_RUN_RETENTION_MS = 5 * 60 * 1000;

/**
 * Upper bound on buffered events per run so a very long tool-heavy run cannot
 * grow memory unbounded. When exceeded, the oldest events are dropped —
 * a reconnecting client whose `lastSeq` predates the buffer falls back to a
 * REST history refresh, which is always the authoritative source.
 */
const MAX_BUFFERED_EVENTS_PER_RUN = 5000;

/**
 * Active and recently-completed runs keyed by app session id.
 *
 * This map is the single in-memory source of truth for "is something running
 * for this session" — the chat websocket handler, abort path, and subscribe
 * path all consult it instead of asking each provider runtime individually.
 */
const runs = new Map<string, ChatRun>();

/** «Агенты»: `{agentName}` for a chat of an agent, nothing for other chats. */
function agentNameOf(sessionId: string): { agentName?: string } {
  const name = agentsDb.agentOfSession(sessionId)?.name;
  return name ? { agentName: name } : {};
}

async function broadcastCanonicalSessionUpsert(appSessionId: string): Promise<void> {
  const row = sessionsDb.getSessionById(appSessionId);
  if (!row || row.isArchived) {
    return;
  }

  const projectPath = row.project_path;
  const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;
  const displayName = project?.custom_project_name?.trim()
    ? project.custom_project_name
    : await generateDisplayName(path.basename(projectPath ?? '') || (projectPath ?? ''), projectPath);

  const payload = JSON.stringify({
    kind: 'session_upserted',
    sessionId: row.session_id,
    providerSessionId: row.provider_session_id,
    provider: row.provider,
    session: {
      id: row.session_id,
      summary: row.custom_name || '',
      messageCount: 0,
      createdAt: row.created_at ?? row.updated_at ?? new Date().toISOString(),
      lastActivity: row.updated_at ?? row.created_at ?? new Date().toISOString(),
      lastPromptAt: row.last_prompt_at ?? null,
      links: linksOfRow(row),
      // «Агенты»: the sidebar marks a chat of an agent with its name.
      ...agentNameOf(row.session_id),
    },
    project: project
      ? {
        projectId: project.project_id,
        path: project.project_path,
        fullPath: project.project_path,
        displayName,
        isStarred: Boolean(project.isStarred),
      }
      : null,
    timestamp: new Date().toISOString(),
  });

  broadcastProjectEvent(payload, project?.project_id ?? null);
}

function evictRunLater(appSessionId: string): void {
  const timer = setTimeout(() => {
    const run = runs.get(appSessionId);
    if (run && run.status === 'completed') {
      runs.delete(appSessionId);
    }
  }, COMPLETED_RUN_RETENTION_MS);

  // Never keep the process alive just to evict a buffered run.
  timer.unref?.();
}

/**
 * Decorates one outbound live event for a run and records it in the event log.
 *
 * Responsibilities:
 * 1. Remap `sessionId` (and `actualSessionId` on `complete`) to the stable
 *    app session id — provider-native ids never leave the backend.
 * 2. Assign the next `seq` so clients can detect/replay gaps.
 * 3. Buffer the event for `chat.subscribe` replay.
 * 4. Flip the run to `completed` when the terminal `complete` event passes by.
 */
/**
 * «Пульт фона» of a user — the one check of the websocket module: the
 * background task frames of a run, the list on subscribe and «Стоп» all ask it.
 */
export function backgroundConsoleOn(userId: ModUserId, using: IsModOn = isModOn): boolean {
  return using(userId, 'modBackgroundConsole');
}

/**
 * Thinking of one turn, measured the same way for every engine: none of them
 * stamps its events, so the interval «previous event → thinking event» is the
 * time the model spent thinking before it said so. Consecutive thinking
 * events (Grok streams chunks) extend the interval; the turn sums them.
 * Codex reports reasoning only on `item.completed`, which this covers — the
 * interval starts at whatever came before. Helpers' (crabs') events are
 * their own work and neither count nor cut the main thread's interval.
 */
function recordTurnTiming(run: ChatRun, message: NormalizedMessage): void {
  if (message.parentToolUseId) return;
  const at = run.now();
  if (message.kind === 'stream_delta' && run.streamBuffer === '' && run.preStreamGapMs === null) {
    run.preStreamGapMs = Math.max(0, at - run.lastEventAt);
  }
  if (message.kind === 'thinking') {
    const isHiddenMarker = !message.content?.trim();
    if (isHiddenMarker && run.preStreamGapMs !== null) {
      run.thinkingMs += run.preStreamGapMs;
      run.preStreamGapMs = null;
    } else {
      run.thinkingMs += Math.max(0, at - run.lastEventAt);
      run.preStreamGapMs = null;
    }
    run.sawThinking = true;
  } else if (message.kind !== 'stream_delta') {
    run.preStreamGapMs = null;
  }
  run.lastEventAt = at;
}

/**
 * Promotes any buffered streamed assistant text to `lastAnswer` and resets
 * the buffer so engines that stream via `stream_delta`/`stream_end` without a
 * trailing `text` frame (Antigravity/Gemini, OpenCode) still measure and save
 * turn timings.
 */
function flushStreamAnswer(run: ChatRun): void {
  if (run.streamBuffer.trim()) run.lastAnswer = run.streamBuffer;
  run.streamBuffer = '';
}

function decorateAndRecordEvent(run: ChatRun, message: NormalizedMessage): NormalizedMessage | null {
  // Nothing escapes a finished run — this is what makes Stop mean stop.
  // Cancelling a run is not instantaneous: `interrupt()` is advisory (the CLI
  // finishes the block it was writing), a killed process still drains its
  // stdout buffer, and both keep streaming for seconds after the terminal
  // `complete` went out. Forwarding any of it paints text on screen after the
  // user pressed Stop, which reads as "the button did nothing". Dropping every
  // late event also subsumes the old exactly-one-complete rule (a killed
  // runtime emitting its own `complete` from its exit handler).
  if (run.status === 'completed') {
    return null;
  }

  // «Пульт фона» switched off: background task lists are neither sent nor
  // kept for replay — for every engine, since all of them write through here.
  if ((message.kind as string) === 'background_tasks' && !backgroundConsoleOn(run.userId)) {
    return null;
  }

  run.lastSeq += 1;
  recordTurnTiming(run, message);

  // Before the status hook below: whoever hears the status change already
  // sees the phase the run is in.
  const phase = (message.kind as string) === 'run_phase' ? (message as Record<string, unknown>).phase : null;
  if (typeof phase === 'string' && RUN_PHASES.has(phase)) {
    run.phase = phase as RunPhase;
    if (run.phase !== 'running') run.wasHeld = true;
  }

  const outbound: NormalizedMessage = {
    ...message,
    sessionId: run.appSessionId,
    seq: run.lastSeq,
    runId: run.runId,
  };
  // «Стоп» for a background task exists only when the engine has a stop.
  if ((message.kind as string) === 'background_tasks') {
    (outbound as Record<string, unknown>).stoppable = run.canStopTasks;
  }

  if (message.kind === 'complete') {
    // The provider may report its own id here; the frontend only ever knows
    // the app id, so the "actual" id is by definition the app id as well.
    outbound.actualSessionId = run.appSessionId;
    run.status = 'completed';
    run.completedAt = Date.now();
    logChatEvent('run_complete', {
      sessionId: run.appSessionId,
      userId: run.userId,
      exitCode: typeof message.exitCode === 'number' ? message.exitCode : 0,
      aborted: message.aborted === true,
      durationMs: Math.max(0, run.completedAt - run.startedAt),
      events: run.lastSeq,
    });
    flushStreamAnswer(run);
    if (!message.aborted && message.success !== false
      && (message.exitCode === undefined || message.exitCode === 0) && run.lastAnswer) {
      const durationMs = Math.max(0, Math.round(run.now() - run.monotonicStart));
      outbound.completionDurationMs = durationMs;
      const thinkingMs = run.sawThinking ? Math.min(durationMs, Math.round(run.thinkingMs)) : null;
      if (thinkingMs !== null) outbound.thinkingDurationMs = thinkingMs;
      try {
        runDurationsDb.save({ run_id: run.runId, session_id: run.appSessionId,
          started_at: run.startedAt, finished_at: run.completedAt, duration_ms: durationMs,
          answer_hash: answerHash(run.lastAnswer), thinking_ms: thinkingMs });
      } catch {
        console.warn('[ChatRunRegistry] Could not save response duration');
      }
    }
    evictRunLater(run.appSessionId);
  }

  if (!message.parentToolUseId) {
    if (message.kind === 'stream_delta' && typeof message.content === 'string') {
      run.streamBuffer += message.content;
    } else if (message.kind === 'stream_end') {
      flushStreamAnswer(run);
    } else if (message.kind === 'text' && message.role === 'assistant') {
      if (message.content?.trim()) run.lastAnswer = message.content;
      run.streamBuffer = '';
    } else if (message.kind === 'tool_use' || message.kind === 'tool_result' || message.kind === 'thinking') {
      flushStreamAnswer(run);
    }
  }

  try {
    run.ideas.event(outbound);
    if (outbound.kind === 'complete' && !outbound.aborted && (outbound.exitCode === undefined || outbound.exitCode === 0)) {
      void improvementIdeas.capture(run.appSessionId, run.userId, run.ideas.texts()).catch(() => {
        console.warn('[ImprovementIdeas] Capture failed');
      });
    }
  } catch { /* Optional suggestions must never break the chat stream. */ }

  run.events.push(outbound);
  if (run.events.length > MAX_BUFFERED_EVENTS_PER_RUN) {
    run.events.splice(0, run.events.length - MAX_BUFFERED_EVENTS_PER_RUN);
  }

  // «Результаты» fill themselves: HTML/SVG the agent writes become artifacts
  // of this chat, for every engine. Never breaks the stream.
  try {
    void getArtifactAutoPublish().observe(run, outbound)?.catch(() => undefined);
  } catch (error) {
    console.warn('[ChatRunRegistry] Artifact auto-publish failed', error instanceof Error ? error.message : String(error));
  }

  // "Ждут тебя": every engine's events pass here, so the session status is fed
  // from this single point. A status failure must never break the stream.
  try {
    sessionAttention.recordRunEvent(run, outbound);
  } catch (error) {
    console.error('[ChatRunRegistry] Session attention update failed', {
      appSessionId: run.appSessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (((message.kind as string) === 'run_phase' && run.phase !== 'running')
    || (message.kind === 'complete' && run.wasHeld)) {
    announceTurnBoundary(run.appSessionId);
  }

  return outbound;
}

/**
 * Records the provider-native session id for a run and persists the
 * app-id-to-provider-id mapping so history fetches and future resumes can
 * address the provider transcript.
 *
 * Called from the gateway writer when the runtime either calls
 * `setSessionId(...)` or emits its `session_created` event — whichever
 * happens first wins; later calls with the same id are no-ops.
 */
function recordProviderSessionId(run: ChatRun, providerSessionId: string): void {
  if (!providerSessionId || run.providerSessionId === providerSessionId) {
    return;
  }

  run.providerSessionId = providerSessionId;

  // A Stop pressed before this id existed could not be delivered to the
  // runtime — deliver it now, first thing, so the run is killed within
  // milliseconds of becoming addressable instead of running on.
  const pendingAbort = run.pendingAbort;
  run.pendingAbort = null;
  if (pendingAbort) {
    try {
      pendingAbort(providerSessionId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatRunRegistry] Deferred abort failed', {
        appSessionId: run.appSessionId,
        providerSessionId,
        error: message,
      });
    }
  }

  try {
    sessionsDb.assignProviderSessionId(run.appSessionId, providerSessionId);
    void broadcastCanonicalSessionUpsert(run.appSessionId).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatRunRegistry] Failed to broadcast canonical session mapping', {
        appSessionId: run.appSessionId,
        providerSessionId,
        error: message,
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[ChatRunRegistry] Failed to persist provider session id mapping', {
      appSessionId: run.appSessionId,
      providerSessionId,
      error: message,
    });
  }
}

/**
 * Registry of live provider runs keyed by the stable app session id.
 *
 * The registry is what makes the websocket protocol provider-independent:
 * every run gets a `ChatSessionWriter` that remaps provider-native session
 * ids to the app id, assigns `seq` numbers, and buffers events for replay —
 * regardless of which provider runtime produced them.
 */
export const chatRunRegistry = {
  /**
   * Re-sends one session's sidebar card (`session_upserted`, with its chat
   * links) to every client allowed to see it. Best effort: failures are logged.
   */
  broadcastSessionUpsert(appSessionId: string): void {
    void broadcastCanonicalSessionUpsert(appSessionId).catch((error) => {
      console.error('[ChatRunRegistry] Failed to broadcast session upsert', {
        appSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  },

  /**
   * Starts tracking a run and returns it, or `null` when a run is already in
   * progress for the session (callers must reject the duplicate send).
   */
  startRun(input: {
    appSessionId: string;
    provider: LLMProvider;
    providerSessionId: string | null;
    connection: RealtimeClientConnection;
    userId: string | number | null;
    projectId?: string | null;
    /** Decided by the gateway from stopTaskFns; absent = no «Стоп». */
    canStopTasks?: boolean;
    /** Monotonic clock (ms); tests pass a fake one. */
    now?: () => number;
  }): ChatRun | null {
    const existing = runs.get(input.appSessionId);
    if (existing && existing.status === 'running') {
      return null;
    }

    const now = input.now ?? (() => performance.now());
    const monotonicStart = now();
    const run: ChatRun = {
      runId: randomUUID(),
      monotonicStart,
      now,
      lastEventAt: monotonicStart,
      thinkingMs: 0,
      sawThinking: false,
      preStreamGapMs: null,
      lastAnswer: null,
      streamBuffer: '',
      appSessionId: input.appSessionId,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      status: 'running',
      lastSeq: 0,
      events: [],
      writer: null as unknown as ChatSessionWriter,
      startedAt: Date.now(),
      completedAt: null,
      pendingAbort: null,
      userId: input.userId,
      projectId: input.projectId ?? null,
      canStopTasks: input.canStopTasks === true,
      ideas: createIdeaCollector(),
      phase: 'running',
      wasHeld: false,
    };

    run.writer = new ChatSessionWriter({
      connection: input.connection,
      userId: input.userId,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      onProviderSessionId: (providerSessionId) => {
        recordProviderSessionId(run, providerSessionId);
      },
      decorateOutboundEvent: (message) => decorateAndRecordEvent(run, message),
    });

    runs.set(input.appSessionId, run);
    logChatEvent('run_start', {
      sessionId: run.appSessionId,
      userId: run.userId,
      provider: run.provider,
      resume: Boolean(run.providerSessionId),
    });

    // «По моим сообщениям»: a run starts with the user's turn, so the chat
    // moves up now; the agent's replies never touch this time.
    try {
      sessionsDb.markSessionPrompted(run.appSessionId);
      void broadcastCanonicalSessionUpsert(run.appSessionId).catch(() => {});
    } catch (error) {
      console.error('[ChatRunRegistry] Prompt time failed', {
        appSessionId: run.appSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      sessionAttention.recordRunStart({
        appSessionId: run.appSessionId,
        userId: run.userId,
        provider: run.provider,
        projectId: run.projectId,
      });
    } catch (error) {
      console.error('[ChatRunRegistry] Session attention start failed', {
        appSessionId: run.appSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return run;
  },

  getRun(appSessionId: string): ChatRun | undefined {
    return runs.get(appSessionId);
  },

  /**
   * Delivers an abort to the provider runtime, even when the run is not
   * addressable yet.
   *
   * During the first seconds of a brand-new chat the runtime has not announced
   * its native session id, and that id is the only handle the provider abort
   * functions take. A Stop pressed in that window used to end the run for the
   * UI only, while the agent kept working (and kept editing files). The
   * callback is armed here and fires from `recordProviderSessionId` the moment
   * the id lands.
   *
   * @returns `false` when the session has no tracked run at all.
   */
  armPendingAbort(appSessionId: string, abort: (providerSessionId: string) => void): boolean {
    const run = runs.get(appSessionId);
    if (!run) {
      return false;
    }

    if (run.providerSessionId) {
      abort(run.providerSessionId);
      return true;
    }

    run.pendingAbort = abort;
    return true;
  },

  isProcessing(appSessionId: string): boolean {
    return runs.get(appSessionId)?.status === 'running';
  },

  /**
   * Phase of the session's live run: `running` while the agent is in a turn
   * (and for every engine that reports no phases), `waiting_helpers` /
   * `parked` while a held Claude run is between turns. Null = no live run.
   */
  runPhase(appSessionId: string): RunPhase | null {
    const run = runs.get(appSessionId);
    return run && run.status === 'running' ? run.phase : null;
  },

  /**
   * A message went into the live process of a run that was between turns: the
   * bookkeeping of a run start without a new run. The chat moves up («Новые /
   * Недавние» — it is the user's message), and the sender's socket, when
   * there is one, follows the run from here. The status goes back to
   * «работает» by the runtime's own `run_phase: running` frame.
   */
  continueRun(appSessionId: string, connection: RealtimeClientConnection | null): boolean {
    const run = runs.get(appSessionId);
    if (!run || run.status !== 'running') {
      return false;
    }
    if (connection) {
      run.writer.updateWebSocket(connection);
    }
    try {
      sessionsDb.markSessionPrompted(run.appSessionId);
      void broadcastCanonicalSessionUpsert(run.appSessionId).catch(() => {});
    } catch (error) {
      console.error('[ChatRunRegistry] Prompt time failed', {
        appSessionId: run.appSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  },

  /** Subscribes to turn boundaries of held runs (see `announceTurnBoundary`). Returns the unsubscribe. */
  onTurnBoundary(listener: (appSessionId: string) => void): () => void {
    turnBoundaryListeners.add(listener);
    return () => { turnBoundaryListeners.delete(listener); };
  },

  /**
   * Latest occupied context of the session's last run — the `used` of its
   * last `token_budget` status (the number TokenUsageSummary shows) — and
   * the model it reported. Nulls when the run is gone or reported none.
   */
  lastContextUsage(appSessionId: string): { usedTokens: number | null; model: string | null } {
    const events = runs.get(appSessionId)?.events ?? [];
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index] as NormalizedMessage & { tokenBudget?: unknown };
      if (event.kind !== 'status' || event.text !== 'token_budget' || !event.tokenBudget || typeof event.tokenBudget !== 'object') {
        continue;
      }
      const budget = event.tokenBudget as { used?: unknown; model?: unknown };
      const used = typeof budget.used === 'number' && Number.isFinite(budget.used) && budget.used >= 0 ? budget.used : null;
      if (used === null) continue;
      return { usedTokens: used, model: typeof budget.model === 'string' ? budget.model : null };
    }
    return { usedTokens: null, model: null };
  },

  listRunningRuns(): Array<{
    sessionId: string;
    provider: LLMProvider;
    startedAt: number;
    lastSeq: number;
  }> {
    return Array.from(runs.values())
      .filter((run) => run.status === 'running')
      .map((run) => ({
        sessionId: run.appSessionId,
        provider: run.provider,
        startedAt: run.startedAt,
        lastSeq: run.lastSeq,
      }));
  },

  /**
   * Re-attaches a run's outbound stream to a (new) websocket connection.
   *
   * This is the generic replacement for the Claude-only writer reconnect:
   * after a page refresh the new socket subscribes and immediately starts
   * receiving the still-running stream, for every provider.
   */
  attachConnection(appSessionId: string, connection: RealtimeClientConnection): boolean {
    const run = runs.get(appSessionId);
    if (!run) {
      return false;
    }

    run.writer.updateWebSocket(connection);
    return true;
  },

  /**
   * Returns buffered events with `seq` greater than `afterSeq` for replay.
   *
   * An empty array with `run.lastSeq > afterSeq` not covered by the buffer
   * means the buffer was truncated; the client should refresh over REST.
   */
  replayEvents(appSessionId: string, afterSeq: number, clientRunId?: string | null): NormalizedMessage[] {
    const run = runs.get(appSessionId);
    if (!run) {
      return [];
    }

    const effectiveAfterSeq = (clientRunId && clientRunId !== run.runId) || afterSeq > run.lastSeq
      ? 0
      : afterSeq;
    return run.events.filter((event) => typeof event.seq === 'number' && event.seq > effectiveAfterSeq);
  },

  /**
   * Emits a synthetic terminal `complete` if (and only if) the run is still
   * marked running. Used when a provider runtime throws or resolves without
   * having produced its own terminal event, and by the abort path.
   */
  completeRun(
    appSessionId: string,
    opts: { exitCode: number; aborted?: boolean; killedBackground?: { agents: number; shells: number } },
  ): void {
    const run = runs.get(appSessionId);
    if (!run || run.status !== 'running') {
      return;
    }

    run.writer.sendComplete(opts);
  },

  /**
   * Safety-net variant of `completeRun` scoped to one specific run: a no-op
   * unless `run` is still the session's current, running run. A runtime
   * promise can resolve after its own `complete` already streamed AND a new
   * run has replaced it in the registry (a queued message sends within
   * milliseconds of the previous turn ending) — the session-keyed
   * `completeRun` would terminate that newer run.
   */
  completeRunIfCurrent(run: ChatRun, opts: { exitCode: number; aborted?: boolean }): void {
    if (runs.get(run.appSessionId) !== run || run.status !== 'running') {
      return;
    }

    run.writer.sendComplete(opts);
  },

  /**
   * Test-only escape hatch: clears every tracked run.
   */
  clearAll(): void {
    runs.clear();
  },
};

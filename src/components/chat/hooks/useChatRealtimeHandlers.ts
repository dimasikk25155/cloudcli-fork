import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { applyContextBudgetEvent } from '../utils/contextBudget';
import type { ServerEvent } from '../../../contexts/WebSocketContext';
import { showCompletionTitleIndicator } from '../../../utils/pageTitleNotification';
import { playChatCompletionSound, playNotificationSound } from '../../../utils/notificationSound';
import type { MarkSessionIdle, MarkSessionProcessing } from '../../../hooks/useSessionProtection';
import type { PendingPermissionRequest } from '../types/types';
import type { ProjectSession, LLMProvider } from '../../../types/app';
import { CHAT_ROW_KINDS } from '../../../stores/useSessionStore';
import type { SessionStore, NormalizedMessage } from '../../../stores/useSessionStore';
import { classifyIdleAck, CONNECTION_LOST_MESSAGE, hasCompletedTurnTail } from '../utils/idleAck';
import { activityPatchForPhase, killedBackgroundLine, parseRunPhaseFrame, phaseTranslate } from '../utils/runPhase';
import { resetSessionSteps, stepsFor } from '../utils/stepTimer';
import { backgroundTasksStore } from '../view/subcomponents/BackgroundTasksStore';
import { classifySequencedFrame, flushStreamBuffer, routeStreamFrame, shouldHandleSubscribedAck, type StreamBuffers } from '../utils/streamBuffers';

const isActionablePermissionRequest = (request: { toolName?: unknown } | null | undefined): boolean => {
  return request?.toolName !== 'ExitPlanMode' && request?.toolName !== 'exit_plan_mode';
};

const hasActionablePermissionRequests = (requests: Array<{ toolName?: unknown }> | null | undefined): boolean => {
  return Array.isArray(requests) && requests.some((request) => isActionablePermissionRequest(request));
};

interface UseChatRealtimeHandlersArgs {
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  provider: LLMProvider;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  setTokenBudget: Dispatch<SetStateAction<Record<string, unknown> | null>>;
  refreshTokenUsage?: () => Promise<void> | void;
  pendingPermissionRequests: PendingPermissionRequest[];
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  /** Live stream text per session (see utils/streamBuffers). */
  streamBuffers: StreamBuffers;
  /**
   * A chat inside a canvas tab: no page-wide sounds or title marks, and the
   * processing map is touched only for its own session — the main chat
   * already does it for every session.
   */
  isEmbedded?: boolean;
  /**
   * Highest live `seq` observed per session. Essential for reconnect catch-up:
   * `chat.subscribe` sends this value as `lastSeq` so the server replays only
   * the events this client actually missed. Written here on every sequenced
   * frame; read wherever a `chat.subscribe` is sent (session open, reconnect).
   */
  lastSeqRef: MutableRefObject<Map<string, number>>;
  /** Run id of the last live event per session; shared with `chat.subscribe`. */
  lastRunIdRef?: MutableRefObject<Map<string, string>>;
  /** When each session's `chat.subscribe` was last sent; guards stale idle acks. */
  statusCheckSentAtRef: MutableRefObject<Map<string, number>>;
  onSessionProcessing?: MarkSessionProcessing;
  onSessionIdle?: MarkSessionIdle;
  onWebSocketReconnect?: () => void;
  hasPendingSend?: (sessionId: string) => boolean;
  sessionStore: SessionStore;
}

/* ------------------------------------------------------------------ */
/*  Hook                                                              */
/* ------------------------------------------------------------------ */

/**
 * Routes server events into the session store and processing-state map.
 *
 * This is intentionally a thin reducer over the unified `kind`-based
 * protocol: every frame is keyed by the stable app session id, so there is
 * no session-id handoff, no provider branching, and no navigation here.
 * Sidebar events (`session_upserted`, `loading_progress`) are handled by
 * `useProjectsState`, not in this hook.
 */
export function useChatRealtimeHandlers({
  subscribe,
  provider,
  selectedSession,
  currentSessionId,
  setTokenBudget,
  refreshTokenUsage,
  pendingPermissionRequests,
  setPendingPermissionRequests,
  streamBuffers,
  isEmbedded = false,
  lastSeqRef,
  lastRunIdRef: sharedLastRunIdRef,
  statusCheckSentAtRef,
  onSessionProcessing: markProcessing,
  onSessionIdle: markIdle,
  onWebSocketReconnect,
  hasPendingSend,
  sessionStore,
}: UseChatRealtimeHandlersArgs) {
  const { t } = useTranslation('chat');

  // Session switches can send `chat.subscribe` before this effect has a chance
  // to rebind the websocket listener. Read the visible session id from a ref
  // so a fast `chat_subscribed` ack is matched against the current view, not
  // the previous render's closed-over selection.
  const activeViewSessionIdRef = useRef<string | null>(selectedSession?.id || currentSessionId || null);
  activeViewSessionIdRef.current = selectedSession?.id || currentSessionId || null;

  // Keep the latest pending-permission snapshot available to the websocket
  // listener so back-to-back permission events can dedupe and re-arm the
  // notification sound before React finishes a rerender.
  const pendingPermissionRequestsRef = useRef(pendingPermissionRequests);
  const fallbackLastRunIdRef = useRef(new Map<string, string>());
  const lastRunIdRef = sharedLastRunIdRef ?? fallbackLastRunIdRef;
  const liveActivityGenRef = useRef(new Map<string, number>());

  useEffect(() => {
    pendingPermissionRequestsRef.current = pendingPermissionRequests;
  }, [pendingPermissionRequests]);

  useEffect(() => {
    const handleEvent = (msg: ServerEvent) => {
      if (!msg.kind) {
        return;
      }

      const activeViewSessionId = activeViewSessionIdRef.current;
      const sid = (typeof msg.sessionId === 'string' && msg.sessionId) || activeViewSessionId;
      // The embedded chat marks only its own session; the main one marks all.
      const ownsProcessingOf = (sessionId: string | null | undefined) => !isEmbedded || sessionId === activeViewSessionId;
      const onSessionProcessing: MarkSessionProcessing | undefined = markProcessing && ((sessionId, activity) => {
        if (ownsProcessingOf(sessionId)) markProcessing(sessionId, activity);
      });
      const onSessionIdle: MarkSessionIdle | undefined = markIdle && ((sessionId, opts) => (
        ownsProcessingOf(sessionId) ? markIdle(sessionId, opts) : 'already_idle'
      ));

      // Record replay progress for every sequenced live event and drop
      // duplicate replayed frames for the same run before they can double-append
      // into streamBuffers or realtimeMessages.
      if (sid && typeof msg.seq === 'number') {
        const msgRunId = typeof msg.runId === 'string' && msg.runId ? msg.runId : null;
        const seqDecision = classifySequencedFrame(
          lastSeqRef.current,
          lastRunIdRef.current,
          sid,
          msg.seq,
          msgRunId,
        );
        if (seqDecision === 'duplicate') {
          return;
        }
        if (seqDecision === 'new_run') {
          const streamProvider = (typeof msg.provider === 'string' && msg.provider ? msg.provider : provider) as LLMProvider;
          flushStreamBuffer(sid, streamProvider, streamBuffers, sessionStore);
        }
        liveActivityGenRef.current.set(sid, (liveActivityGenRef.current.get(sid) ?? 0) + 1);
      }

      switch (msg.kind) {
        case 'websocket_reconnected':
          onWebSocketReconnect?.();
          return;

        case 'heartbeat':
        case 'pong':
        case 'chat_send_ack':
          return;

        case 'chat_subscribed': {
          // Ack for chat.subscribe: authoritative processing state plus any
          // pending tool-permission prompts for the run. Every chat on the
          // page hears every ack: act only on the subscribes this one sent.
          if (!sid || !shouldHandleSubscribedAck(statusCheckSentAtRef.current, sid)) return;

          const serverRunId = typeof msg.runId === 'string' && msg.runId ? msg.runId : null;
          if (msg.isProcessing) {
            if (serverRunId && serverRunId !== lastRunIdRef.current.get(sid)) {
              flushStreamBuffer(sid, provider, streamBuffers, sessionStore);
              lastRunIdRef.current.set(sid, serverRunId);
              lastSeqRef.current.set(sid, 0);
            }
            onSessionProcessing?.(sid);
          } else if (hasPendingSend?.(sid)) {
            // A `chat.send` for this session is still waiting for server ACK /
            // being replayed on reconnect — keep processing active and do not
            // emit a false connection-lost error before the send lands.
            onSessionProcessing?.(sid);
          } else {
            resetSessionSteps(sid);
            // Idle ack: the server lastSeq is authoritative for a run that
            // finished while this socket was down. Classify before warning —
            // a seq gap or changed runId means "refresh the tail", and even on
            // an apparent orphan (e.g. run evicted after 5 min) refresh
            // history first before surfacing a connection-lost warning.
            const knownSeq = lastSeqRef.current.get(sid) ?? 0;
            const knownRunId = lastRunIdRef.current.get(sid) ?? null;
            const serverLastSeq = typeof msg.lastSeq === 'number' ? msg.lastSeq : null;
            const idleResult = onSessionIdle?.(sid, {
              ifStartedBefore: statusCheckSentAtRef.current.get(sid),
            }) ?? 'already_idle';
            const decision = classifyIdleAck({
              locallyProcessing: idleResult === 'cleared',
              ackIsStale: idleResult === 'stale',
              knownSeq,
              serverLastSeq,
              knownRunId,
              serverRunId,
            });
            if (serverRunId) {
              lastRunIdRef.current.set(sid, serverRunId);
            }

            if (decision.refreshHistory) {
              if (serverLastSeq !== null) {
                lastSeqRef.current.set(sid, serverLastSeq);
              }
              // Refresh persisted history before deciding whether a run died:
              // runs completed >5 min ago are evicted from server memory so
              // serverLastSeq=0 even when the full answer is already on disk.
              const ackGen = liveActivityGenRef.current.get(sid) ?? 0;
              void sessionStore.refreshFromServer(sid).then((slot) => {
                const stillIdle = (liveActivityGenRef.current.get(sid) ?? 0) === ackGen;
                if (stillIdle && decision.warnOrphaned && !(slot && hasCompletedTurnTail(slot.merged))) {
                  sessionStore.appendRealtime(sid, {
                    id: `run_orphaned_${Date.now()}`,
                    sessionId: sid,
                    timestamp: new Date().toISOString(),
                    provider,
                    kind: 'error',
                    content: CONNECTION_LOST_MESSAGE,
                  } as NormalizedMessage);
                }
              });
            } else if (decision.warnOrphaned) {
              sessionStore.appendRealtime(sid, {
                id: `run_orphaned_${Date.now()}`,
                sessionId: sid,
                timestamp: new Date().toISOString(),
                provider,
                kind: 'error',
                content: CONNECTION_LOST_MESSAGE,
              } as NormalizedMessage);
            }
          }

          const isViewedSession = sid === activeViewSessionId;
          if (isViewedSession && Array.isArray(msg.pendingPermissions)) {
            const nextPendingPermissionRequests = msg.pendingPermissions as PendingPermissionRequest[];
            const hadActionablePermissionRequests = hasActionablePermissionRequests(pendingPermissionRequestsRef.current);
            const hasPendingActionablePermissionRequests = hasActionablePermissionRequests(nextPendingPermissionRequests);

            pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
            setPendingPermissionRequests(nextPendingPermissionRequests);

            if (hasPendingActionablePermissionRequests && !hadActionablePermissionRequests && !isEmbedded) {
              void playNotificationSound();
            }
          }
          return;
        }

        case 'protocol_error': {
          console.error('[Chat] Protocol error:', msg.code, msg.error);
          if (sid) {
            // Surface the failure in the conversation and stop the spinner —
            // the run never started (or was rejected), so no `complete` follows.
            onSessionIdle?.(sid);
            resetSessionSteps(sid);
            sessionStore.appendRealtime(sid, {
              id: `protocol_error_${Date.now()}`,
              sessionId: sid,
              timestamp: new Date().toISOString(),
              provider,
              kind: 'error',
              content: String(msg.error || 'Request failed'),
            } as NormalizedMessage);
          }
          return;
        }

        // Sidebar/global events — owned by useProjectsState.
        case 'session_upserted':
        case 'loading_progress':
          return;

        // Content-free "re-read" signals — owned by useAttentionSync and the
        // memory-suggestions hub. They carry a sessionId but are not chat rows:
        // stored as a message they broke the history merge (no id), so a
        // session opened from «Ждут тебя» rendered empty.
        // «Авто-перенос» status — owned by useAutoRelay; settings saved on
        // another device (`ui_preferences_changed`) — owned by useUiPreferencesSync;
        // sidebar groups changed on another device — owned by useSidebarGroupsSync;
        // «Safari вживую» binding changed — owned by the Safari tab hooks.
        case 'attention_changed':
        case 'memory_suggestions_changed':
        case 'auto_relay':
        case 'ui_preferences_changed':
        case 'sidebar_groups_changed':
        case 'goals_board_changed':
        case 'safari_live_changed':
          return;

        // Phase of the live run (in a turn / waiting for helpers / parked on
        // background commands): a status frame, never a chat row. Without these
        // frames (an older server) nothing changes: the indicator stays «идёт ход».
        case 'run_phase': {
          const phaseFrame = parseRunPhaseFrame(msg);
          if (phaseFrame && sid) {
            const { resetSteps, patch } = activityPatchForPhase(phaseFrame);
            // Between turns a step still open is a lost tool_result, not work
            // (the «Bash… 1ч07м» that never went away).
            if (resetSteps) resetSessionSteps(sid);
            onSessionProcessing?.(sid, patch);
          }
          return;
        }

        // «Фон: N» — status frames, never chat rows.
        case 'background_tasks':
          if (sid) backgroundTasksStore.setTasks(sid, msg.tasks, { stoppable: msg.stoppable, provider: msg.provider });
          return;
        case 'background_task_stop':
          if (sid && typeof msg.taskId === 'string') {
            backgroundTasksStore.recordStopResult(sid, msg.taskId, msg.ok === true, typeof msg.reason === 'string' ? msg.reason : undefined);
          }
          return;

        default:
          break;
      }

      /* -------------------------------------------------------------- */
      /*  Provider NormalizedMessage handling                            */
      /* -------------------------------------------------------------- */

      // --- Streaming: buffer for performance (active and background sessions alike) ---
      if (routeStreamFrame(msg, sid, provider, streamBuffers, sessionStore)) {
        return;
      }

      // --- Conversation rows: route to store (allowlist, see CHAT_ROW_KINDS) ---
      if (sid && CHAT_ROW_KINDS.has(msg.kind)) {
        const isMainStreamBoundary = !msg.parentToolUseId && (
          msg.kind === 'tool_use'
          || msg.kind === 'text'
          || msg.kind === 'error'
          || msg.kind === 'interactive_prompt'
        );
        if (isMainStreamBoundary) {
          const streamProvider = (typeof msg.provider === 'string' && msg.provider ? msg.provider : provider) as LLMProvider;
          flushStreamBuffer(sid, streamProvider, streamBuffers, sessionStore);
        }
        sessionStore.appendRealtime(sid, msg as unknown as NormalizedMessage);
      }

      // --- UI side effects for specific kinds ---
      switch (msg.kind) {
        case 'complete': {
          // Flush this session's remaining stream; other chats keep theirs.
          const streamStartedAt = sid ? streamBuffers.startedAt(sid) : undefined;
          const streamed = sid ? streamBuffers.take(sid) : '';
          if (sid && streamed) {
            const streamProvider = (typeof msg.provider === 'string' && msg.provider ? msg.provider : provider) as LLMProvider;
            sessionStore.updateStreaming(sid, streamed, streamProvider, streamStartedAt);
            sessionStore.finalizeStreaming(sid);
          }
          // «Думал N с · ответ за N с» right as the turn ends, not after a re-read.
          if (sid && !msg.aborted && typeof msg.completionDurationMs === 'number') {
            sessionStore.recordAnswerTiming(sid, {
              completionDurationMs: msg.completionDurationMs,
              ...(typeof msg.thinkingDurationMs === 'number' ? { thinkingDurationMs: msg.thinkingDurationMs } : {}),
            });
          }
          if (sid) {
            resetSessionSteps(sid);
            backgroundTasksStore.clear(sid);
          }
          // «Стоп» killed background work that will not wake the agent: say so
          // at the place it stopped (a row of this tab only, like run_orphaned).
          const killedLine = killedBackgroundLine(
            msg.killedBackground as { agents: number; shells: number } | undefined,
            phaseTranslate(t),
          );
          if (sid && killedLine) {
            sessionStore.appendRealtime(sid, {
              id: `run_killed_background_${Date.now()}`,
              sessionId: sid,
              timestamp: new Date().toISOString(),
              provider,
              kind: 'error',
              content: killedLine,
            } as NormalizedMessage);
          }

          // `complete` is the unified terminal event — every provider run ends
          // with exactly one, regardless of success, failure, or abort. The
          // indicator derives from the processing map, so deleting the entry
          // hides it immediately and atomically.
          onSessionIdle?.(sid);
          if (sid === activeViewSessionId) {
            // Never wipe an unanswered permission prompt just because a turn-level
            // `complete` arrived — that would hide the only way to respond and
            // silently skip the action. An actionable request is removed ONLY by an
            // explicit `permission_cancelled` (server abort/resolve) or by the user
            // answering it. Keep ExitPlanMode too: Grok emits it AFTER the process
            // exits, so complete would otherwise drop the Build/Revise buttons.
            const nextPending = pendingPermissionRequestsRef.current.filter(
              (request) => (
                isActionablePermissionRequest(request)
                || request.toolName === 'ExitPlanMode'
                || request.toolName === 'exit_plan_mode'
              ),
            );
            pendingPermissionRequestsRef.current = nextPending;
            setPendingPermissionRequests(nextPending);
          }

          if (msg.aborted) {
            // Abort was requested — the complete event confirms it. No
            // further UI action is needed beyond clearing the entry above.
            break;
          }

          // Celebrate only successful runs (failed runs end with success: false).
          if (msg.success !== false && !isEmbedded) {
            showCompletionTitleIndicator();
            void playChatCompletionSound();
          }

          // The session id is stable for the whole conversation (allocated
          // before the first send), so the only follow-up is syncing the
          // viewed conversation with the now-persisted transcript.
          if (sid && (sid === activeViewSessionId || sessionStore.has(sid))) {
            const completedGen = liveActivityGenRef.current.get(sid) ?? 0;
            void sessionStore.refreshFromServer(sid).then((slot) => {
              // If JSONL flush lagged slightly behind `complete`, live tools/plan
              // could still sit in realtimeMessages; re-sync once after 600 ms
              // only if no newer live activity has arrived for this session.
              if (slot && slot.realtimeMessages.length > 0) {
                window.setTimeout(() => {
                  const stillIdle = (liveActivityGenRef.current.get(sid) ?? 0) === completedGen;
                  const currentRealtimeLen = sessionStore.getSessionSlot(sid)?.realtimeMessages.length ?? 0;
                  if (stillIdle && currentRealtimeLen > 0) {
                    void sessionStore.refreshFromServer(sid);
                  }
                }, 600);
              }
            });
          }
          if (sid && sid === activeViewSessionId) {
            // Grok's composer chip reads the disk snapshot, not the stream.
            // Wait a beat so turn_completed lands in updates.jsonl first.
            window.setTimeout(() => {
              if (sid === activeViewSessionIdRef.current) {
                void refreshTokenUsage?.();
              }
            }, 400);
          }

          break;
        }

        // 'error' is an informational message row, not a terminal event —
        // providers emit it for mid-run stderr output too. Run teardown is
        // always signalled by the unified 'complete' that follows.

        case 'permission_request': {
          if (!msg.requestId) break;
          if (isActionablePermissionRequest({ toolName: msg.toolName }) && !isEmbedded) {
            void playNotificationSound();
          }

          if (sid === activeViewSessionId) {
            const previousPendingPermissionRequests = pendingPermissionRequestsRef.current;
            if (!previousPendingPermissionRequests.some((request) => request.requestId === msg.requestId)) {
              const nextPendingPermissionRequests = [...previousPendingPermissionRequests, {
                requestId: msg.requestId as string,
                toolName: (msg.toolName as string) || 'UnknownTool',
                input: msg.input,
                context: msg.context,
                sessionId: sid || null,
                receivedAt: new Date(),
              }];

              pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
              setPendingPermissionRequests(nextPendingPermissionRequests);
            }
          }
          if (sid) {
            onSessionProcessing?.(sid);
          }
          break;
        }

        case 'permission_cancelled': {
          if (msg.requestId && sid === activeViewSessionId) {
            const nextPendingPermissionRequests = pendingPermissionRequestsRef.current.filter(
              (request: PendingPermissionRequest) => request.requestId !== msg.requestId,
            );

            pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
            setPendingPermissionRequests(nextPendingPermissionRequests);
          }
          break;
        }

        case 'status': {
          if (msg.text === 'token_budget' && msg.tokenBudget) {
            // Budget updates stream from every running session; only the one
            // being viewed may drive the composer counter, otherwise numbers
            // from background runs "jump" into the current chat.
            if (msg.sessionId && msg.sessionId === activeViewSessionId) {
              const incoming = msg.tokenBudget as Record<string, unknown>;
              setTokenBudget((prev) => applyContextBudgetEvent(prev, incoming, msg.sessionId, activeViewSessionIdRef.current));
            }
          } else if (msg.text && sid) {
            onSessionProcessing?.(sid, {
              statusText: msg.text as string,
              canInterrupt: msg.canInterrupt !== false,
            });
          }
          break;
        }

        case 'thinking':
          if (sid) {
            onSessionProcessing?.(sid, { activityKind: 'thinking', toolName: null });
          }
          break;

        case 'tool_use':
          if (sid) {
            const toolName = typeof msg.toolName === 'string' && msg.toolName.trim()
              ? msg.toolName
              : null;
            // Steps are the agent's own calls; a subagent's inner calls run
            // inside its Agent step and do not restart the timer.
            const isTopLevel = !msg.parentToolUseId;
            const step = isTopLevel && typeof msg.toolId === 'string' && msg.toolId
              ? stepsFor(sid).update(msg.toolId, toolName ?? 'Tool', msg.status, Date.now())
              : undefined;
            onSessionProcessing?.(sid, {
              activityKind: step === null ? 'thinking' : 'tools',
              toolName: step === null ? null : step?.name ?? toolName,
              ...(step !== undefined ? { step } : {}),
            });
          }
          break;

        case 'tool_result': {
          const steps = sid ? stepsFor(sid) : undefined;
          if (sid && steps && !msg.parentToolUseId && typeof msg.toolId === 'string') {
            const before = steps.current();
            const step = steps.finish(msg.toolId);
            if (step !== before) {
              onSessionProcessing?.(sid, {
                step, activityKind: step ? 'tools' : 'thinking', toolName: step?.name ?? null,
              });
            }
          }
          break;
        }

        // text, interactive_prompt, task_notification
        // → already routed to store above, no UI side effects needed
        default:
          break;
      }
    };

    return subscribe(handleEvent);
  }, [
    subscribe,
    provider,
    selectedSession,
    currentSessionId,
    setTokenBudget,
    refreshTokenUsage,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    streamBuffers,
    isEmbedded,
    lastSeqRef,
    lastRunIdRef,
    statusCheckSentAtRef,
    markProcessing,
    markIdle,
    onWebSocketReconnect,
    hasPendingSend,
    sessionStore,
    t,
  ]);
}

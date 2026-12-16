import React, { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownIcon } from 'lucide-react';

import { GEMINI_MENU_FALLBACK, SELECTABLE_PROVIDERS, selectableModels } from '../../../utils/providerSelectionPolicy';
import {
  COMPOSER_MODEL_GROUP_LABELS,
  OPENCODE_MODELS_NOTICE_EVENT,
  listProviderInComposer,
  readOpenCodeModelsVisible,
  subscribeOpenCodeModelsVisible,
} from '../utils/openCodeModelMenu';
import { useAuth } from '../../../contexts/AuthContext';
import { voiceRecoveryScope } from '../../../lib/voiceRecovery';
import { useWebSocket } from '../../../contexts/WebSocketContext';
import PermissionContext, { type PermissionContextValue } from '../../../contexts/PermissionContext';
import { QuickSettingsPanel } from '../../quick-settings-panel';
import type { ChatInterfaceProps, Provider  } from '../types/types';
import { useChatProviderState, readDefaultChatProvider } from '../hooks/useChatProviderState';
import { useChatSessionState } from '../hooks/useChatSessionState';
import { useChatRealtimeHandlers } from '../hooks/useChatRealtimeHandlers';
import { useChatComposerState } from '../hooks/useChatComposerState';
import { useConnectionWatchdog } from '../hooks/useConnectionWatchdog';
import { useModEnabled } from '../../../hooks/useModEnabled';
import { useSessionStore } from '../../../stores/useSessionStore';
import { decisionExitsPlanMode, permissionModeAfterPlanApproval } from '../utils/planMode';
import { AUTO_PLAN_MODE, autoApprovedRequestIds, isAutoPlanMode } from '../utils/autoPlanMode';
import {
  RelayBand,
  contextOccupancy,
  useAutoRelay,
  useRelaySuggestion,
} from '../../relay';
import { attentionStore, useAttentionItem } from '../../attention/useAttention';
import { isSeenable } from '../../attention/utils/attentionModel';
import { createStreamBuffers, shouldSkipDuplicateSubscribe, type SubscribeDedupeEntry } from '../utils/streamBuffers';
import { isBetweenTurns } from '../utils/runPhase';
import { chatPointerOwner, isEscapeForInstance, whenPageVisible } from '../utils/chatInstance';
import { lastModelActivityAt, latestTimestamp, promptCacheApplies } from '../../../utils/promptCache';

// Engines whose models share one list in the composer's model chip: picking
// "Grok 4.6" right under "Fable 5.1" starts the chat on Grok, and picking Opus
// from a Grok chip switches back — no trip through the provider dialog. Order
// is preserved, and the current engine's own models always come first.
// Only applies to a chat that has no session yet: an existing session belongs
// to exactly one CLI and cannot change engines mid-flight.
// 17.09.2026: Codex joined — every subscription model of the three vendors
// (Anthropic / OpenAI / xAI) is one tap away, filed under a vendor header.
// OpenCode's long catalog is a fourth header, off until a voice phrase
// (see openCodeModelMenu.ts) — it used to render with no header under xAI.
const COMPOSER_CROSS_ENGINE_PROVIDERS = SELECTABLE_PROVIDERS;

import ChatMessagesPane from './subcomponents/ChatMessagesPane';
import PinnedUserMessage from './subcomponents/PinnedUserMessage';
import ThreadsBar from '../../threads/ThreadsBar';
import SessionHubBar from '../../session-hub/SessionHubBar';
import CrabSquadBand from '../../crabs/CrabSquadBand';
import { IdeaCards } from '../../improvement-ideas/IdeaCards';
import { currentSessionLinks } from '../../threads/threadsBarModel';
import { workbenchStore } from '../../workbench/useWorkbench';
import ChatComposer from './subcomponents/ChatComposer';
import CommandResultModal from './subcomponents/CommandResultModal';

function ChatInterface({
  embedded,
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  onFileOpen,
  onInputFocusChange,
  onSessionProcessing,
  onSessionIdle,
  processingSessions,
  onNavigateToSession,
  onSessionEstablished,
  onShowSettings,
  showRawParameters,
  showThinking,
  sendByCtrlEnter,
  sendByDoubleEnter,
  externalMessageUpdate,
  newSessionTrigger,
  onStartNewChat,
}: ChatInterfaceProps) {
  const { subscribe, isConnected, getLastFrameAt, forceReconnect, hasPendingSend } = useWebSocket();
  const { t } = useTranslation('chat');
  const { user } = useAuth();

  const sessionStore = useSessionStore();
  // A chat inside a canvas tab (see ChatEmbedding): fixed for the instance's life.
  const isEmbedded = Boolean(embedded);
  const chatRootRef = useRef<HTMLDivElement | null>(null);
  // Who got the last pointerdown (see chatPointerOwner): the document listener
  // runs first and clears it, then this chat's React handler (which also sees
  // its portaled menus) claims it.
  const instanceId = useId();
  const claimPointer = useCallback(() => chatPointerOwner.claim(instanceId), [instanceId]);
  useEffect(() => {
    const release = () => chatPointerOwner.release();
    document.addEventListener('pointerdown', release, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', release, { capture: true });
      if (chatPointerOwner.current() === instanceId) chatPointerOwner.release();
    };
  }, [instanceId]);
  // Live stream text per session: two chats streaming at once never mix.
  const [streamBuffers] = useState(createStreamBuffers);
  // When each session's `chat.subscribe` was last sent; idle acks older than
  // a later local request are discarded as stale.
  const statusCheckSentAtRef = useRef(new Map<string, number>());
  // Highest live `seq` observed per session. Written by the realtime handler
  // on every sequenced frame, read whenever a `chat.subscribe` is sent so the
  // server replays only the events this client actually missed.
  const lastSeqRef = useRef(new Map<string, number>());
  const lastRunIdRef = useRef(new Map<string, string>());
  const lastSubscribeRef = useRef(new Map<string, SubscribeDedupeEntry>());

  const resetStreamingState = useCallback((sessionId?: string | null) => {
    streamBuffers.reset(sessionId);
  }, [streamBuffers]);

  const {
    provider,
    setProvider,
    cursorModel,
    setCursorModel,
    claudeModel,
    setClaudeModel,
    codexModel,
    setCodexModel,
    currentProviderEffort,
    currentProviderEffortOptions,
    opencodeModel,
    setOpenCodeModel,
    kimiModel,
    setKimiModel,
    geminiModel,
    setGeminiModel,
    grokModel,
    setGrokModel,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    cyclePermissionMode,
    selectPermissionMode,
    workMode,
    selectWorkMode,
    resetComposerModesAfterSend,
    supportsWorkModeForProvider,
    commitWorkModeToSession,
    availablePermissionModes,
    providerModels,
    providerModelCatalog,
    providerModelCacheCatalog,
    providerModelsLoading,
    providerModelsRefreshing,
    hardRefreshProviderModels,
    selectProviderModel,
    selectProviderEffort,
    resolvePermissionModeForProvider,
    commitPermissionModeToSession,
    commitSessionModelAndEffort,
  } = useChatProviderState({
    selectedSession,
    selectedProject,
    isEmbedded,
  });

  // Claude's "plan + bypass" auto-approves ExitPlanMode during the SAME run
  // that was started in that mode. The chip snaps back to ordinary + bypass
  // the moment the send is dispatched, so auto-approve reads this latch
  // instead of the chip — otherwise the plan prompt would sit waiting for
  // a tap the user never meant to make.
  const autoPlanRunActiveRef = useRef(false);

  const {
    chatMessages,
    addMessage,
    sessionActivity,
    isProcessing,
    canAbortSession,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages,
    isUserScrolledUp,
    setIsUserScrolledUp,
    tokenBudget,
    setTokenBudget,
    refreshTokenUsage,
    visibleMessageCount,
    visibleMessages,
    loadEarlierMessages,
    loadAllMessages,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    showLoadAllOverlay,
    createDiff,
    scrollContainerRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleScroll,
  } = useChatSessionState({
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    onSessionIdle,
    resetStreamingState,
    statusCheckSentAtRef,
    lastSeqRef,
    lastRunIdRef,
    lastSubscribeRef,
    sessionStore,
  });

  // "New chat" pressed: if Settings names an engine every new chat opens on,
  // move the composer there. Only on the explicit trigger — a provider picked
  // by hand for the draft afterwards is never snapped back (no other deps).
  const appliedNewSessionTriggerRef = useRef(newSessionTrigger);
  useEffect(() => {
    if (newSessionTrigger === appliedNewSessionTriggerRef.current) {
      return;
    }
    appliedNewSessionTriggerRef.current = newSessionTrigger;
    const preferred = readDefaultChatProvider();
    if (preferred && preferred !== provider) {
      setProvider(preferred);
      localStorage.setItem('selected-provider', preferred);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire only when the trigger moves
  }, [newSessionTrigger]);

  // Brand-new conversation: the composer allocated a stable session id via
  // the session gateway before the first send. Record it locally and put it
  // in the URL — this id never changes again, so there is no later handoff.
  const handleSessionEstablished = useCallback((
    sessionId: string,
    context: Parameters<NonNullable<ChatInterfaceProps['onSessionEstablished']>>[1],
  ) => {
    setCurrentSessionId(sessionId);
    // The chips picked while composing (no session id yet) become this
    // chat's own record right now — see commitPermissionModeToSession.
    // The send path then one-shot-resets them to ordinary + bypass, so
    // this commit is the mode of the FIRST message, not a sticky default.
    commitPermissionModeToSession(sessionId);
    commitWorkModeToSession(sessionId);
    // Same story for the model and thinking level picked on the empty screen:
    // in-chat picks are session-scoped now, so they need a session to land on.
    void commitSessionModelAndEffort(sessionId);
    onSessionEstablished?.(sessionId, context);
    if (embedded) {
      // A canvas tab follows its chat; the route (the main chat) stays put.
      embedded.onRetarget(sessionId);
      return;
    }
    workbenchStore.moveDraftTabs(sessionId); // canvas tabs of the new chat follow it
    onNavigateToSession?.(sessionId);
  }, [setCurrentSessionId, commitPermissionModeToSession, commitWorkModeToSession, commitSessionModelAndEffort, onSessionEstablished, onNavigateToSession, embedded]);

  // Every "go to another chat" of this instance: the route for the main chat,
  // the tab itself for a chat on the canvas.
  const openOtherChat = useCallback((sessionId: string) => {
    if (embedded) {
      embedded.onRetarget(sessionId);
      return;
    }
    onNavigateToSession?.(sessionId);
  }, [embedded, onNavigateToSession]);

  const handleComposerModesConsumed = useCallback((sessionId: string) => {
    if (isAutoPlanMode(permissionMode)) {
      autoPlanRunActiveRef.current = true;
    }
    resetComposerModesAfterSend(sessionId);
  }, [permissionMode, resetComposerModesAfterSend]);

  const composerBusy = isProcessing && !isBetweenTurns(sessionActivity?.phase);
  // The server sent the queued message (maybe a run started while this tab sat
  // idle): subscribe again so the run's indicator and its first bubble appear.
  // Keep `lastSeq`/`lastRunId`: the server automatically replays from 0 when a
  // new `runId` started, and keeping them avoids replaying the current run twice.
  const resubscribeActiveSession = useCallback(() => {
    const id = selectedSession?.id || currentSessionId;
    if (!id) return;
    const seq = lastSeqRef.current.get(id) ?? 0;
    const runId = lastRunIdRef.current.get(id) ?? null;
    shouldSkipDuplicateSubscribe(lastSubscribeRef.current, id, seq, runId, { force: true });
    statusCheckSentAtRef.current.set(id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{
        sessionId: id,
        lastSeq: seq,
        runId,
      }],
    });
  }, [selectedSession?.id, currentSessionId, sendMessage]);

  const {
    input,
    setInput,
    textareaRef,
    inputHighlightRef,
    isTextareaExpanded,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedImages,
    setAttachedImages,
    replaceAttachedImage,
    uploadingImages,
    imageErrors,
    dropNotice,
    dismissDropNotice,
    workspaceHandoffError,
    cancelWorkspaceHandoff,
    getRootProps,
    getInputProps,
    isDragActive,
    openImagePicker,
    handleSubmit,
    queuedDraft,
    editQueuedDraft,
    deleteQueuedDraft,
    handleVoiceTranscript,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handleAppendNow,
    isAppendPending,
    handlePermissionDecision: sendPermissionDecision,
    handleGrantToolPermission,
    handleInputFocusChange,
    isInputFocused,
    commandModalPayload,
    closeCommandModal,
    showCostModal,
  } = useChatComposerState({
    selectedProject,
    selectedSession,
    currentSessionId,
    embedded,
    provider,
    permissionMode,
    workMode,
    cyclePermissionMode,
    cursorModel,
    claudeModel,
    codexModel,
    currentProviderEffort,
    opencodeModel,
    kimiModel,
    geminiModel,
    grokModel,
    // Between turns (the server keeps the run alive for its background work) the
    // agent is not in a turn: a message goes out as an ordinary chat.send instead
    // of landing in the queue. «Прервать» stays on the activity bar.
    isLoading: composerBusy,
    canAbortSession,
    onQueueConsumed: resubscribeActiveSession,
    tokenBudget,
    lastSeqRef,
    lastRunIdRef,
    sendMessage,
    sendByCtrlEnter,
    sendByDoubleEnter,
    onSessionProcessing,
    onSessionEstablished: handleSessionEstablished,
    onComposerModesConsumed: handleComposerModesConsumed,
    onInputFocusChange,
    onFileOpen,
    onShowSettings,
    scrollToBottom,
    addMessage,
    setIsUserScrolledUp,
    setPendingPermissionRequests,
    resolvePermissionModeForProvider,
  });

  // Active session of this chat — same order as the session store's active id
  // (useChatSessionState).
  const chipsSessionId = selectedSession?.id || currentSessionId || null;
  // Built-in mods («Настройки → Плагины → Встроенные моды»): a mod switched
  // off shows nothing and asks the server for nothing.
  const cacheTimerOn = useModEnabled('modCacheTimer');
  const relayOn = useModEnabled('modRelay');
  const threadsOn = useModEnabled('modThreads');
  const screenshotsOn = useModEnabled('modScreenshots');
  // Prompt-cache timer («Кэш N мин»): counted from the newest model output —
  // the transcript's last assistant message (history or live) or the server's
  // turn-end record in «Ждут тебя», whichever is newer. Never from the send.
  // Claude on Anthropic models only (Codex/Grok cache differently).
  const attentionEntry = useAttentionItem(chipsSessionId);
  // The chat on the canvas is on screen and its turn is over → seen, like the
  // route's chat (useAttentionSync does that one).
  const embeddedVisible = Boolean(embedded?.isVisible);
  useEffect(() => {
    if (!embeddedVisible || !chipsSessionId || !attentionEntry) return undefined;
    if (!attentionEntry.unread || !isSeenable(attentionEntry)) return undefined;
    // Now if the page is shown, otherwise when it comes back.
    return whenPageVisible(typeof document === 'undefined' ? undefined : document, () => {
      void attentionStore.markSeen({ sessionIds: [chipsSessionId] });
    });
  }, [embeddedVisible, chipsSessionId, attentionEntry]);
  const transcriptModelAt = useMemo(
    () => (chipsSessionId ? lastModelActivityAt(sessionStore.getMessages(chipsSessionId)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chipsSessionId, chatMessages, sessionStore],
  );
  const composerModel = providerModels[provider];
  const promptCache = useMemo(
    () => (cacheTimerOn && chipsSessionId && promptCacheApplies(provider, composerModel)
      ? { lastModelAt: latestTimestamp(transcriptModelAt, attentionEntry?.lastModelAt), isRunning: isProcessing }
      : null),
    [cacheTimerOn, chipsSessionId, provider, composerModel, transcriptModelAt, attentionEntry?.lastModelAt, isProcessing],
  );

  // On WebSocket reconnect, re-subscribe so missed live events replay and a
  // still-running stream re-attaches to this socket. Do NOT REST-refresh
  // while a run is in flight: JSONL lags the live stream, and merging that
  // snapshot into the pane was the "looks broken until I reload" bug.
  const handleWebSocketReconnect = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    if (!isProcessing) {
      await sessionStore.refreshFromServer(selectedSession.id);
    }
    const seq = lastSeqRef.current.get(selectedSession.id) ?? 0;
    const runId = lastRunIdRef.current.get(selectedSession.id) ?? null;
    shouldSkipDuplicateSubscribe(lastSubscribeRef.current, selectedSession.id, seq, runId, { force: true });
    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{
        sessionId: selectedSession.id,
        lastSeq: seq,
        runId,
      }],
    });
  }, [selectedProject, selectedSession, sendMessage, sessionStore, isProcessing]);

  // Detects half-open sockets (mobile sleep, network blips) that never fire
  // `onclose` and would otherwise freeze the UI mid-run.
  // One watchdog per page (the main chat's): a forced reconnect re-syncs every
  // chat through `websocket_reconnected`.
  useConnectionWatchdog({
    enabled: !isEmbedded,
    isProcessing,
    isConnected,
    getLastFrameAt,
    forceReconnect,
    onWake: handleWebSocketReconnect,
  });

  useChatRealtimeHandlers({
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
    onSessionProcessing,
    onSessionIdle,
    onWebSocketReconnect: handleWebSocketReconnect,
    hasPendingSend,
    sessionStore,
  });

  // Stopping the model takes two Escape presses in quick succession. A single
  // Escape only "arms" the stop and, crucially, does NOT preventDefault — so
  // that same press can still close an open image preview / popover without
  // killing the running turn. This kills the "Esc to close the image → oops,
  // the model stopped" trap.
  const escapeArmedAtRef = useRef<number | null>(null);
  const escapeHintTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showStopHint, setShowStopHint] = useState(false);

  const clearEscapeArm = useCallback(() => {
    escapeArmedAtRef.current = null;
    if (escapeHintTimeoutRef.current) {
      clearTimeout(escapeHintTimeoutRef.current);
      escapeHintTimeoutRef.current = null;
    }
    setShowStopHint(false);
  }, []);

  useEffect(() => {
    if (!canAbortSession) {
      // Turn ended (or cannot be aborted): drop any half-armed stop + hint.
      clearEscapeArm();
      return;
    }

    const DOUBLE_ESCAPE_WINDOW_MS = 2000;

    const handleGlobalEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) {
        return;
      }
      // Two chats on the page: Esc belongs to the one it was pressed in.
      if (!isEscapeForInstance(event.target, chatRootRef.current, isEmbedded, { self: instanceId, owner: chatPointerOwner.current() })) {
        return;
      }

      const now = Date.now();
      const armedAt = escapeArmedAtRef.current;

      if (armedAt !== null && now - armedAt <= DOUBLE_ESCAPE_WINDOW_MS) {
        // Second Escape within the window → actually stop the model.
        event.preventDefault();
        clearEscapeArm();
        handleAbortSession();
        return;
      }

      // First Escape: arm the stop and show a hint. No preventDefault here.
      escapeArmedAtRef.current = now;
      setShowStopHint(true);
      if (escapeHintTimeoutRef.current) {
        clearTimeout(escapeHintTimeoutRef.current);
      }
      escapeHintTimeoutRef.current = setTimeout(() => {
        escapeArmedAtRef.current = null;
        escapeHintTimeoutRef.current = null;
        setShowStopHint(false);
      }, DOUBLE_ESCAPE_WINDOW_MS);
    };

    document.addEventListener('keydown', handleGlobalEscape, { capture: true });
    return () => {
      document.removeEventListener('keydown', handleGlobalEscape, { capture: true });
    };
  }, [canAbortSession, handleAbortSession, clearEscapeArm, isEmbedded, instanceId]);

  useEffect(() => {
    return () => {
      resetStreamingState();
    };
  }, [resetStreamingState]);

  // Approving the plan leaves plan mode behind and hands the agent the rights
  // to actually carry it out: the SDK gets an explicit setMode on approval (see
  // claude-sdk.js) and the chip follows it, or the NEXT message would be sent
  // read-only again — or worse, land in "ask" and stop on every step of a plan
  // the user just approved. Denying ("revise") keeps plan mode.
  const handlePermissionDecision = useCallback<PermissionContextValue['handlePermissionDecision']>(
    (requestIds, decision) => {
      if (decisionExitsPlanMode(permissionMode, pendingPermissionRequests, requestIds, decision?.allow)) {
        selectPermissionMode(permissionModeAfterPlanApproval(availablePermissionModes));
      }

      sendPermissionDecision(requestIds, decision);
    },
    [
      permissionMode,
      pendingPermissionRequests,
      availablePermissionModes,
      selectPermissionMode,
      sendPermissionDecision,
    ],
  );

  // "Plan + auto-run": the whole point of the mode is that nobody has to tap
  // anything, so the client answers the prompts itself — first the plan, then
  // whatever the approved plan needs. Answered ids are remembered because the
  // decision only removes them from `pendingPermissionRequests` on the next
  // render, and a double answer to one requestId is a protocol error.
  const autoAnsweredRequestIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const modeForAutoApprove = autoPlanRunActiveRef.current ? AUTO_PLAN_MODE : permissionMode;
    const ids = autoApprovedRequestIds(modeForAutoApprove, pendingPermissionRequests)
      .filter((requestId) => !autoAnsweredRequestIdsRef.current.has(requestId));
    if (ids.length === 0) {
      return;
    }

    ids.forEach((requestId) => autoAnsweredRequestIdsRef.current.add(requestId));
    handlePermissionDecision(ids, { allow: true });
  }, [permissionMode, pendingPermissionRequests, handlePermissionDecision]);

  const wasProcessingRef = useRef(isProcessing);
  useEffect(() => {
    const wasProcessing = wasProcessingRef.current;
    wasProcessingRef.current = isProcessing;
    if (wasProcessing && !isProcessing && pendingPermissionRequests.length === 0) {
      autoPlanRunActiveRef.current = false;
    }
  }, [isProcessing, pendingPermissionRequests]);

  useEffect(() => {
    // Ids are unique per run; a new chat starts with a clean slate so the set
    // can't grow without bound across a long-lived tab.
    autoAnsweredRequestIdsRef.current = new Set();
  }, [selectedSession?.id]);

  // Models flagged `hidden` in the catalog stay wired but out of the picker
  // (the local RTX models and the BYO gateways, 21.08.2026).
  // Cross-engine models are listed in every chat, not just empty ones — hiding
  // them inside a running chat read as "Grok disappeared". In a running chat
  // the label says where the pick lands, because it opens a new chat there.
  const showOpenCodeModels = useSyncExternalStore(
    subscribeOpenCodeModelsVisible,
    readOpenCodeModelsVisible,
    () => false,
  );
  const [openCodeNotice, setOpenCodeNotice] = useState<string | null>(null);
  useEffect(() => {
    const onNotice = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      if (typeof text === 'string' && text) setOpenCodeNotice(text);
    };
    window.addEventListener(OPENCODE_MODELS_NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(OPENCODE_MODELS_NOTICE_EVENT, onNotice);
  }, []);
  useEffect(() => {
    if (!openCodeNotice) return undefined;
    const timer = window.setTimeout(() => setOpenCodeNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [openCodeNotice]);

  const { options: composerModelOptions, providerByModel: composerModelProviders } = useMemo(() => {
    const visibleModels = (target: typeof provider) => {
      const listed = selectableModels(target, providerModelCatalog[target]);
      // The menu must show Gemini 4 even before the catalog request returns,
      // and even if a stale catalog still lists the retired Gemini CLI ids.
      const options = target === 'gemini' && listed.length === 0
        ? [GEMINI_MENU_FALLBACK]
        : listed;
      return options.map((option) => ({ ...option, group: COMPOSER_MODEL_GROUP_LABELS[target] }));
    };
    const hasRunningSession = Boolean(currentSessionId || selectedSession?.id);
    const providerByModel = new Map<string, typeof provider>();
    const options = listProviderInComposer(provider, showOpenCodeModels)
      ? visibleModels(provider)
      : [];
    options.forEach((option) => providerByModel.set(option.value, provider));
    // A chat on the canvas cannot open «в новом чате»: its own engine only.
    if (isEmbedded) {
      return { options, providerByModel };
    }

    COMPOSER_CROSS_ENGINE_PROVIDERS.forEach((candidate) => {
      if (candidate === provider || !listProviderInComposer(candidate, showOpenCodeModels)) {
        return;
      }
      visibleModels(candidate).forEach((option) => {
        if (providerByModel.has(option.value)) {
          return;
        }
        providerByModel.set(option.value, candidate);
        options.push(hasRunningSession
          ? {
            ...option,
            label: `${option.label} · ${t('input.inANewChat', { defaultValue: 'в новом чате' })}`,
          }
          : option);
      });
    });

    return { options, providerByModel };
  }, [providerModelCatalog, provider, currentSessionId, selectedSession?.id, t, isEmbedded, showOpenCodeModels]);

  // «Авто-перенос» and «Перенести»: the server moves a grown chat — by the
  // switch or by the button — and this tab follows the open chat to its
  // continuation when the move finishes.
  const followMovedChat = useCallback((childId: string) => {
    openOtherChat(childId);
  }, [openOtherChat]);
  const relaySessionId = relayOn ? chipsSessionId : null;
  const autoRelay = useAutoRelay(relaySessionId, followMovedChat);
  // Relay (src/components/relay): the band offers «Перенести в новый чат» once
  // the context has grown; the continuation keeps this chat's project,
  // engine and model and is linked to it as `relay` (all on the server).
  const relayUsedTokens = contextOccupancy(tokenBudget);
  const relayContextWindow = composerModelOptions
    .find((option) => option.value === providerModels[provider])?.contextWindow ?? null;
  const relay = useRelaySuggestion({
    id: relaySessionId,
    links: selectedSession?.links ?? null,
    usedTokens: relayUsedTokens,
    contextWindow: relayContextWindow,
    isProcessing,
  }, { startMove: autoRelay.startNow });

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests,
    handlePermissionDecision,
  }), [pendingPermissionRequests, handlePermissionDecision]);

  // Mirrors ChatComposer's own visibility check so the message pane can
  // reserve enough bottom space to keep the floating status tab from
  // overlapping the last message.
  const hasActivityIndicator = Boolean(sessionActivity && pendingPermissionRequests.length === 0);

  if (!selectedProject) {
    const selectedProviderLabel =
      provider === 'cursor'
        ? t('messageTypes.cursor')
        : provider === 'codex'
          ? t('messageTypes.codex')
          : provider === 'opencode'
              ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
            : provider === 'kimi'
              ? t('messageTypes.kimi', { defaultValue: 'Kimi' })
              : provider === 'grok'
                ? t('messageTypes.grok', { defaultValue: 'Grok' })
                : provider === 'gemini'
                  ? t('messageTypes.gemini', { defaultValue: 'Antigravity' })
                : t('messageTypes.claude');

    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-sm">
            {t('projectSelection.startChatWithProvider', {
              provider: selectedProviderLabel,
              defaultValue: 'Select a project to start chatting with {{provider}}',
            })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <PermissionContext.Provider value={permissionContextValue}>
      <div
        ref={chatRootRef}
        className="flex h-full min-h-0 flex-col"
        data-chat-root={isEmbedded ? 'embedded' : 'main'}
        onPointerDownCapture={claimPointer}
      >
        {threadsOn && (
          <ThreadsBar
            links={currentSessionLinks(selectedSession?.id, selectedProject?.sessions, selectedSession?.links)}
            onOpenThread={openOtherChat}
            unnamedLabel={t('projects.newSession', { ns: 'sidebar', defaultValue: 'Новый сеанс' })}
          />
        )}
        <div className="relative flex min-h-0 flex-1 flex-col">
        <PinnedUserMessage scrollContainerRef={scrollContainerRef} revision={chatMessages.length} />
        <ChatMessagesPane
          scrollContainerRef={scrollContainerRef}
          onWheel={handleScroll}
          onTouchMove={handleScroll}
          isLoadingSessionMessages={isLoadingSessionMessages}
          isProcessing={isProcessing}
          hasActivityIndicator={hasActivityIndicator}
          chatMessages={chatMessages}
          selectedSession={selectedSession}
          currentSessionId={currentSessionId}
          provider={provider}
          setProvider={(nextProvider) => setProvider(nextProvider as Provider)}
          textareaRef={textareaRef}
          claudeModel={claudeModel}
          setClaudeModel={setClaudeModel}
          cursorModel={cursorModel}
          setCursorModel={setCursorModel}
          codexModel={codexModel}
          setCodexModel={setCodexModel}
          opencodeModel={opencodeModel}
          setOpenCodeModel={setOpenCodeModel}
          kimiModel={kimiModel}
          setKimiModel={setKimiModel}
          geminiModel={geminiModel}
          setGeminiModel={setGeminiModel}
          grokModel={grokModel}
          setGrokModel={setGrokModel}
          providerModelCatalog={providerModelCatalog}
          providerModelsLoading={providerModelsLoading}
          isLoadingMoreMessages={isLoadingMoreMessages}
          hasMoreMessages={hasMoreMessages}
          totalMessages={totalMessages}
          sessionMessagesCount={chatMessages.length}
          visibleMessageCount={visibleMessageCount}
          visibleMessages={visibleMessages}
          loadEarlierMessages={loadEarlierMessages}
          loadAllMessages={loadAllMessages}
          allMessagesLoaded={allMessagesLoaded}
          isLoadingAllMessages={isLoadingAllMessages}
          loadAllJustFinished={loadAllJustFinished}
          showLoadAllOverlay={showLoadAllOverlay}
          createDiff={createDiff}
          onFileOpen={onFileOpen}
          onShowSettings={onShowSettings}
          onGrantToolPermission={handleGrantToolPermission}
          showRawParameters={showRawParameters}
          showThinking={showThinking}
          selectedProject={selectedProject}
          isEmbedded={isEmbedded}
          canvasSessionId={embedded ? embedded.hostSessionId : undefined}
        />
        </div>

        <div className="relative flex-shrink-0">
          {showStopHint && (
            <div className="pointer-events-none absolute -top-11 left-0 right-0 z-30 flex justify-center">
              <div className="rounded-full border border-border/50 bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
                {t('input.pressEscAgainToStop', { defaultValue: 'Press Esc again to stop' })}
              </div>
            </div>
          )}
          {isUserScrolledUp && chatMessages.length > 0 && (
            <div className="pointer-events-none absolute -top-11 left-0 right-0 z-20 flex justify-center">
              <button
                type="button"
                onClick={scrollToBottomAndReset}
                aria-label={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
                className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border/50 bg-card text-muted-foreground shadow-sm transition-all duration-200 hover:bg-accent hover:text-foreground"
                title={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
              >
                <ArrowDownIcon className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}

          {openCodeNotice && (
            <p role="status" className="px-4 pb-1 text-center text-xs text-muted-foreground">
              {openCodeNotice}
            </p>
          )}
          {workspaceHandoffError && (
            <div role="alert" className="m-2 rounded border border-destructive/40 p-3 text-sm">
              <p>{workspaceHandoffError}</p>
              <p>Можно повторить отправку или отменить привязку оставшихся материалов. Текст черновика сохранится; доступ к оставшимся источникам через инструменты выдан не будет.</p>
              <button type="button" onClick={cancelWorkspaceHandoff} className="mt-2 rounded border px-3 py-1">
                Отменить привязку, сохранить текст
              </button>
            </div>
          )}
          <ChatComposer
          key={voiceRecoveryScope(user?.id ?? 'unavailable', selectedProject.projectId, currentSessionId || selectedSession?.id)}
          voiceRecoveryScope={voiceRecoveryScope(user?.id ?? 'unavailable', selectedProject.projectId, currentSessionId || selectedSession?.id)}
          pendingPermissionRequests={pendingPermissionRequests}
          handlePermissionDecision={handlePermissionDecision}
          handleGrantToolPermission={handleGrantToolPermission}
          activity={sessionActivity}
          activitySessionId={selectedSession?.id || currentSessionId || null}
          isLoading={composerBusy}
          onAbortSession={handleAbortSession}
          onAppendNow={handleAppendNow}
          isAppendPending={isAppendPending}
          permissionMode={permissionMode}
          availablePermissionModes={availablePermissionModes}
          onSelectPermissionMode={selectPermissionMode}
          workMode={workMode}
          onSelectWorkMode={selectWorkMode}
          // Work modes ride on a system-prompt append (see
          // server/shared/work-mode.ts): Claude's appendSystemPrompt and Grok
          // Build's `--rules`. Runtimes without such a hook say so on the chip
          // instead of pretending to apply it — the matrix decides, so adding a
          // runtime never means touching this component.
          isWorkModeSupported={supportsWorkModeForProvider(provider)}
          model={providerModels[provider]}
          provider={provider}
          availableModelOptions={composerModelOptions}
          onSelectModel={(nextModel) => {
            // A model belonging to another engine (Grok listed under the Claude
            // models) switches the engine too. The mirror into localStorage
            // matches what the provider dialog does, so a reload starts on the
            // same engine.
            const targetProvider = composerModelProviders.get(nextModel) ?? provider;
            const isEngineSwitch = targetProvider !== provider;
            if (isEngineSwitch) {
              setProvider(targetProvider as Provider);
              localStorage.setItem('selected-provider', targetProvider);
            }
            // A session belongs to exactly one CLI, so switching engines inside
            // a running chat is not a thing: the pick opens a fresh chat on the
            // new engine (the label in the menu says so) and the model is
            // recorded as that chat's starting choice, not against the old id.
            const startsNewChat = isEngineSwitch && Boolean(currentSessionId || selectedSession?.id);
            // Scoped to this chat: selectProviderModel moves the chip and,
            // once there is a session id, records the choice on that session.
            // The starting model for NEW chats is a separate Settings value
            // and is deliberately left alone here.
            const sessionIdForOverride = startsNewChat
              ? null
              : currentSessionId || selectedSession?.id || null;
            selectProviderModel(targetProvider, nextModel, sessionIdForOverride).catch((error) => {
              console.error('Failed to persist the session model override:', error);
            });
            if (startsNewChat && !isEmbedded) {
              onStartNewChat?.();
            }
          }}
          effort={currentProviderEffort}
          availableEffortOptions={currentProviderEffortOptions}
          onSelectEffort={(nextEffort) => {
            // Session-scoped, mirroring onSelectModel above.
            const sessionIdForOverride = currentSessionId || selectedSession?.id || null;
            selectProviderEffort(provider, nextEffort, sessionIdForOverride).catch((error) => {
              console.error('Failed to persist the session effort override:', error);
            });
          }}
          tokenBudget={tokenBudget}
          onShowTokenUsage={showCostModal}
          promptCache={promptCache}
          hasInput={Boolean(input.trim())}
          onClearInput={handleClearInput}
          onSubmit={handleSubmit}
          isDragActive={isDragActive}
          queuedDraft={queuedDraft}
          onEditQueuedDraft={editQueuedDraft}
          onDeleteQueuedDraft={deleteQueuedDraft}
          attachedImages={attachedImages}
          onRemoveImage={(index) =>
            setAttachedImages((previous) =>
              previous.filter((_, currentIndex) => currentIndex !== index),
            )
          }
          onReplaceImage={screenshotsOn ? replaceAttachedImage : undefined}
          uploadingImages={uploadingImages}
          imageErrors={imageErrors}
          dropNotice={dropNotice}
          onDismissDropNotice={dismissDropNotice}
          showFileDropdown={showFileDropdown}
          filteredFiles={filteredFiles}
          selectedFileIndex={selectedFileIndex}
          onSelectFile={selectFile}
          filteredCommands={filteredCommands}
          selectedCommandIndex={selectedCommandIndex}
          onCommandSelect={handleCommandSelect}
          onCloseCommandMenu={resetCommandMenuState}
          isCommandMenuOpen={showCommandMenu}
          frequentCommands={commandQuery ? [] : frequentCommands}
          getRootProps={getRootProps as (...args: unknown[]) => Record<string, unknown>}
          getInputProps={getInputProps as (...args: unknown[]) => Record<string, unknown>}
          openImagePicker={openImagePicker}
          inputHighlightRef={inputHighlightRef}
          renderInputWithMentions={renderInputWithMentions}
          textareaRef={textareaRef}
          input={input}
          onVoiceTranscript={handleVoiceTranscript}
          onInputChange={handleInputChange}
          onTextareaClick={handleTextareaClick}
          onTextareaKeyDown={handleKeyDown}
          onTextareaPaste={handlePaste}
          onTextareaScrollSync={syncInputOverlayScroll}
          onTextareaInput={handleTextareaInput}
          isInputFocused={isInputFocused}
          onInputFocusChange={handleInputFocusChange}
          memorySessionId={chipsSessionId}
          relayBand={(
            <>
              {!isEmbedded && <SessionHubBar onOpenSession={(sessionId) => onNavigateToSession?.(sessionId)} />}
              <IdeaCards sessionId={chipsSessionId} isProcessing={isProcessing} />
              <CrabSquadBand chatMessages={chatMessages} sessionId={chipsSessionId} isRunActive={isProcessing} />
              {relayOn && <RelayBand relay={relay} autoRelay={autoRelay} onOpenChat={followMovedChat} />}
            </>
          )}
          placeholder={t('input.placeholder', {
            provider:
              provider === 'cursor'
                ? t('messageTypes.cursor')
                : provider === 'codex'
                  ? t('messageTypes.codex')
                  : provider === 'opencode'
                      ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
                    : provider === 'kimi'
                      ? t('messageTypes.kimi', { defaultValue: 'Kimi' })
                      : provider === 'grok'
                        ? t('messageTypes.grok', { defaultValue: 'Grok' })
                        : provider === 'gemini'
                          ? t('messageTypes.gemini', { defaultValue: 'Antigravity' })
                        : t('messageTypes.claude'),
          })}
          isTextareaExpanded={isTextareaExpanded}
        />
        </div>
      </div>

      {!isEmbedded && <QuickSettingsPanel autoRelay={relaySessionId ? autoRelay : null} showAutoRelay={relayOn} />}

      <CommandResultModal
        payload={commandModalPayload}
        onClose={closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelCacheCatalog={providerModelCacheCatalog}
        providerModelsRefreshing={providerModelsRefreshing}
        onHardRefreshProviderModels={hardRefreshProviderModels}
        currentSessionId={currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={selectProviderModel}
      />
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);

import { useTranslation } from 'react-i18next';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
  TouchEvent,
} from 'react';
import { Plus, XIcon, Loader2, ChevronDown, Check, ArrowUpIcon, ArrowLeft } from 'lucide-react';

import { useVoiceInput } from '../../hooks/useVoiceInput';
import { clampMenuLeft } from '../../utils/menuPosition';
import { composerSubmitAction } from '../../utils/composerSubmitAction';
import { useVoiceAvailable } from '../../hooks/useVoiceAvailable';
import type { QueuedDraft } from '../../hooks/useChatComposerState';
import type { SessionActivity } from '../../../../hooks/useSessionProtection';
import { WORK_MODES } from '../../types/types';
import type { PendingPermissionRequest, PermissionMode, WorkMode } from '../../types/types';
import type { ProviderModelOption } from '../../../../types/app';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
  PromptInputSubmit,
} from '../../../../shared/view/ui';

import {
  CHIP_ICONIC,
  CHIP_MENU,
  CHIP_PILL,
  CHIP_ROUND,
  WORK_MODE_ICON,
  WorkModeFace,
  chipMenuItem,
  permissionModeTone,
} from './composerChips';

import CommandMenu from './CommandMenu';
import ActivityIndicator from './ActivityIndicator';
import ImageAttachment from './ImageAttachment';
import VoiceInputButton from './VoiceInputButton';
import PermissionRequestsBanner from './PermissionRequestsBanner';
import TokenUsageSummary from './TokenUsageSummary';
import PromptCacheChip from './PromptCacheChip';
import EffortControl from './EffortControl';
import ComposerWinterFrost from './ComposerWinterFrost';
import UsageLimitsBadge from './UsageLimitsBadge';
import SessionProviderLogo from '../../../llm-logo-provider/SessionProviderLogo';
import { queuedHoldLabel } from '../../queued/queuedHoldLabel';
import QueuedMessageCard from './QueuedMessageCard';
import MemorySuggestionBanner from '../../../attention/memory/MemorySuggestionBanner';

interface MentionableFile {
  name: string;
  path: string;
}

interface SlashCommand {
  name: string;
  description?: string;
  namespace?: string;
  path?: string;
  type?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ChatComposerProps {
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  activity: SessionActivity | null;
  /** Session the activity indicator speaks for (its «Фон: N»). */
  activitySessionId?: string | null;
  isLoading: boolean;
  onAbortSession: () => void;
  onAppendNow: () => void;
  isAppendPending: boolean;
  permissionMode: PermissionMode | string;
  availablePermissionModes: PermissionMode[];
  onSelectPermissionMode: (mode: PermissionMode) => void;
  workMode: WorkMode;
  onSelectWorkMode: (mode: WorkMode) => void;
  /** False for providers whose runtime has no system-prompt hook to carry the mode. */
  isWorkModeSupported: boolean;
  model: string;
  provider: string;
  availableModelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  effort: string;
  availableEffortOptions: NonNullable<ProviderModelOption['effort']>['values'];
  onSelectEffort: (effort: string) => void;
  tokenBudget: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  /** Prompt-cache timer («Кэш N мин»); null = not a Claude/Anthropic chat, no chip. */
  promptCache?: { lastModelAt: number | null; isRunning: boolean } | null;
  hasInput: boolean;
  onClearInput: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>) => void;
  isDragActive: boolean;
  queuedDraft: QueuedDraft | null;
  onEditQueuedDraft: () => void;
  onDeleteQueuedDraft: () => void;
  attachedImages: File[];
  onRemoveImage: (index: number) => void;
  /** Swap an attachment for its marked-up copy (the «✎» editor). */
  onReplaceImage?: (index: number, file: File) => void;
  uploadingImages: Map<string, number>;
  imageErrors: Map<string, string>;
  /** Why the last drag-and-drop attached nothing; null when there is nothing to say. */
  dropNotice?: string | null;
  onDismissDropNotice?: () => void;
  showFileDropdown: boolean;
  filteredFiles: MentionableFile[];
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  filteredCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getRootProps: (...args: unknown[]) => Record<string, unknown>;
  getInputProps: (...args: unknown[]) => Record<string, unknown>;
  openImagePicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement>;
  input: string;
  voiceRecoveryScope: string;
  onVoiceTranscript?: (text: string, send?: boolean) => void;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  isInputFocused?: boolean;
  onInputFocusChange?: (focused: boolean) => void;
  placeholder: string;
  isTextareaExpanded: boolean;
  /** Session whose proposed vault note is shown over the composer (admins only). */
  memorySessionId?: string | null;
  /** «Перенести в новый чат» band (src/components/relay); it decides its own visibility. */
  relayBand?: ReactNode;
  /** Return to Home screen (Command Board). */
  onGoHome?: () => void;
  /** Show desktop «← Домой» button directly left of the composer. */
  showHomeButton?: boolean;
}

export default function ChatComposer({
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
  activity,
  activitySessionId = null,
  isLoading,
  onAbortSession,
  onAppendNow,
  isAppendPending,
  permissionMode,
  availablePermissionModes,
  onSelectPermissionMode,
  workMode,
  onSelectWorkMode,
  isWorkModeSupported,
  model,
  provider,
  availableModelOptions,
  onSelectModel,
  effort,
  availableEffortOptions,
  onSelectEffort,
  tokenBudget,
  onShowTokenUsage,
  promptCache = null,
  hasInput,
  onClearInput,
  onSubmit,
  isDragActive,
  queuedDraft,
  onEditQueuedDraft,
  onDeleteQueuedDraft,
  attachedImages,
  onRemoveImage,
  onReplaceImage,
  uploadingImages,
  imageErrors,
  dropNotice,
  onDismissDropNotice,
  showFileDropdown,
  filteredFiles,
  selectedFileIndex,
  onSelectFile,
  filteredCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  getRootProps,
  getInputProps,
  openImagePicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onVoiceTranscript,
  voiceRecoveryScope,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  isInputFocused = false,
  onInputFocusChange,
  placeholder,
  isTextareaExpanded,
  memorySessionId = null,
  relayBand = null,
  onGoHome,
  showHomeButton = false,
}: ChatComposerProps) {
  const { t } = useTranslation('chat');
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  // Voice state is hosted here (not in the mic button) so the main Send button can stop
  // recording and send the transcript in one tap, the way the mic button drops it in the box.
  const voiceAvailable = useVoiceAvailable();
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voiceErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVoiceError = useCallback((msg: string) => {
    setVoiceError(msg);
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
    voiceErrorTimer.current = setTimeout(() => setVoiceError(null), 4000);
  }, []);
  useEffect(() => () => {
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
  }, []);
  const noopTranscript = useCallback(() => {}, []);
  const {
    state: voiceState,
    recoveryMessage: voiceRecoveryMessage,
    toggle: voiceToggle,
    stop: voiceStop,
    discard: voiceDiscard,
    download: voiceDownload,
    getLevel: voiceLevel,
    getElapsedMs: voiceElapsed,
  } = useVoiceInput(onVoiceTranscript ?? noopTranscript, handleVoiceError, voiceRecoveryScope);
  const isRecording = voiceState === 'recording';
  const isTranscribing = voiceState === 'transcribing' || voiceState === 'restoring';
  // While a failed recording is waiting to be retried, keep the reason on screen
  // instead of letting the 4s auto-hide leave an unexplained retry button.
  useEffect(() => {
    if (voiceState !== 'error' && voiceErrorTimer.current) return;
    if (voiceState === 'error' && voiceErrorTimer.current) {
      clearTimeout(voiceErrorTimer.current);
      voiceErrorTimer.current = null;
    }
    if (voiceState === 'idle') setVoiceError(null);
  }, [voiceState]);
  const [isModeDropdownOpen, setIsModeDropdownOpen] = useState(false);
  const modeDropdownRef = useRef<HTMLDivElement | null>(null);
  const modeDropdownMenuRef = useRef<HTMLDivElement | null>(null);
  const modeDropdownButtonRef = useRef<HTMLButtonElement | null>(null);
  const [modeDropdownPosition, setModeDropdownPosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  const [isWorkModeDropdownOpen, setIsWorkModeDropdownOpen] = useState(false);
  const workModeDropdownRef = useRef<HTMLDivElement | null>(null);
  const workModeDropdownMenuRef = useRef<HTMLDivElement | null>(null);
  const workModeDropdownButtonRef = useRef<HTMLButtonElement | null>(null);
  const [workModeDropdownPosition, setWorkModeDropdownPosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const modelDropdownRef = useRef<HTMLDivElement | null>(null);
  const modelDropdownMenuRef = useRef<HTMLDivElement | null>(null);
  const modelDropdownButtonRef = useRef<HTMLButtonElement | null>(null);
  const [modelDropdownPosition, setModelDropdownPosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  // The trigger buttons show the CURRENT choice (claude.ai-style "Fable 5.1" /
  // "High"), falling back to the generic label only when nothing concrete is
  // selected.
  const selectedModelOption = useMemo(
    () => availableModelOptions.find((candidate) => candidate.value === model) ?? null,
    [availableModelOptions, model],
  );
  const selectedModelLabel = selectedModelOption?.label ?? (model || null);
  const updateModelDropdownPosition = useCallback(() => {
    const rect = modelDropdownButtonRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }

    // Measured once the menu is on screen; its CSS minimum before that.
    const width = modelDropdownMenuRef.current?.offsetWidth || 208;
    setModelDropdownPosition({
      left: clampMenuLeft(rect.left, width, window.innerWidth),
      top: rect.top - 8,
      maxHeight: Math.max(96, rect.top - 16),
    });
  }, []);

  const updateModeDropdownPosition = useCallback(() => {
    const rect = modeDropdownButtonRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }

    // Measured once the menu is on screen; its CSS minimum before that.
    const width = modeDropdownMenuRef.current?.offsetWidth || 176;
    setModeDropdownPosition({
      left: clampMenuLeft(rect.left, width, window.innerWidth),
      top: rect.top - 8,
      maxHeight: Math.max(96, rect.top - 16),
    });
  }, []);

  useEffect(() => {
    if (!isModeDropdownOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !modeDropdownRef.current?.contains(target)
        && !modeDropdownMenuRef.current?.contains(target)
      ) {
        setIsModeDropdownOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setIsModeDropdownOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('resize', updateModeDropdownPosition);
    window.addEventListener('scroll', updateModeDropdownPosition, true);
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    updateModeDropdownPosition();
    // Again after the menu has rendered: its real width keeps it inside the window.
    const remeasure = window.requestAnimationFrame(updateModeDropdownPosition);

    return () => {
      window.cancelAnimationFrame(remeasure);
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('resize', updateModeDropdownPosition);
      window.removeEventListener('scroll', updateModeDropdownPosition, true);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [isModeDropdownOpen, updateModeDropdownPosition]);

  const updateWorkModeDropdownPosition = useCallback(() => {
    const rect = workModeDropdownButtonRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }

    // Measured once the menu is on screen; its CSS minimum before that.
    const width = workModeDropdownMenuRef.current?.offsetWidth || 256;
    setWorkModeDropdownPosition({
      left: clampMenuLeft(rect.left, width, window.innerWidth),
      top: rect.top - 8,
      maxHeight: Math.max(96, rect.top - 16),
    });
  }, []);

  useEffect(() => {
    if (!isWorkModeDropdownOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !workModeDropdownRef.current?.contains(target)
        && !workModeDropdownMenuRef.current?.contains(target)
      ) {
        setIsWorkModeDropdownOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setIsWorkModeDropdownOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('resize', updateWorkModeDropdownPosition);
    window.addEventListener('scroll', updateWorkModeDropdownPosition, true);
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    updateWorkModeDropdownPosition();
    // Again after the menu has rendered: its real width keeps it inside the window.
    const remeasure = window.requestAnimationFrame(updateWorkModeDropdownPosition);

    return () => {
      window.cancelAnimationFrame(remeasure);
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('resize', updateWorkModeDropdownPosition);
      window.removeEventListener('scroll', updateWorkModeDropdownPosition, true);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [isWorkModeDropdownOpen, updateWorkModeDropdownPosition]);

  useEffect(() => {
    if (!isModelDropdownOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !modelDropdownRef.current?.contains(target)
        && !modelDropdownMenuRef.current?.contains(target)
      ) {
        setIsModelDropdownOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setIsModelDropdownOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('resize', updateModelDropdownPosition);
    window.addEventListener('scroll', updateModelDropdownPosition, true);
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    updateModelDropdownPosition();
    // Again after the menu has rendered: its real width keeps it inside the window.
    const remeasure = window.requestAnimationFrame(updateModelDropdownPosition);

    return () => {
      window.cancelAnimationFrame(remeasure);
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('resize', updateModelDropdownPosition);
      window.removeEventListener('scroll', updateModelDropdownPosition, true);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [isModelDropdownOpen, updateModelDropdownPosition]);

  // Menu items in the Mode/Model/Effort dropdowns live inside an
  // overflow-y-auto container. On real touch devices (most visible in the
  // Android TWA app) the browser's tap-vs-scroll arbitration treats even
  // tiny finger jitter during a tap as the start of a scroll on that
  // scrollable container and suppresses the synthetic `click` entirely —
  // the option never registers and the menu just sits there open. `touchend`
  // always fires regardless of that arbitration, so it drives the actual
  // selection on touch; `onClick` stays as the mouse/keyboard path. The
  // suppress-ref (same shape as useMobileMenuHandlers' pattern) stops the
  // click that normally follows a clean tap from firing the selection twice.
  const suppressNextOptionClickRef = useRef(false);
  const tapSelect = useCallback((onSelect: () => void) => ({
    onTouchEnd: (event: TouchEvent<HTMLButtonElement>) => {
      event.preventDefault();
      suppressNextOptionClickRef.current = true;
      onSelect();
      window.setTimeout(() => {
        suppressNextOptionClickRef.current = false;
      }, 350);
    },
    onClick: () => {
      if (suppressNextOptionClickRef.current) {
        suppressNextOptionClickRef.current = false;
        return;
      }
      onSelect();
    },
  }), []);

  // Detect if the AskUserQuestion interactive panel is active
  const hasQuestionPanel = pendingPermissionRequests.some(
    (r) => r.toolName === 'AskUserQuestion'
  );

  // Hide the thinking/status bar while a permission request is pending here —
  // the banner takes that spot. The plan approval is the exception: the banner
  // drops it (PlanDisplay renders it inline in the transcript), so hiding the
  // indicator for it leaves the composer showing nothing at all — the run looks
  // dead while every typed message silently lands in the queue.
  const bannerPermissionRequests = pendingPermissionRequests.filter(
    (request) => request.toolName !== 'ExitPlanMode' && request.toolName !== 'exit_plan_mode',
  );
  const hasPendingPermissions = bannerPermissionRequests.length > 0;
  const hasActivityIndicator = Boolean(activity && !hasPendingPermissions);

  const hasQueuedDraft = Boolean(queuedDraft);
  const canQueueDraft = isLoading && Boolean(input.trim());
  const submitAction = composerSubmitAction({ isRecording, canQueueDraft, isLoading });
  // Sending during a run lands in the queue, typed or dictated.
  const showsQueueAction = isLoading && (submitAction === 'queue' || submitAction === 'voice-send');
  const submitAriaLabel = showsQueueAction
    ? hasQueuedDraft
      ? t('input.queue.update', { defaultValue: 'Update queued message' })
      : t('input.queue.sendNext', { defaultValue: 'Queue next message' })
    : isLoading
      ? t('input.stop')
      : t('input.send');
  const permissionModeLabel = `${t('codex.permissionMode', { defaultValue: 'Permission mode' })}: ${t(`codex.modes.${permissionMode}`, { defaultValue: permissionMode })}`;
  const workModeLabel = t(`workMode.modes.${workMode}`, { defaultValue: workMode });

  return (
    <div className="chat-composer-shell relative flex-shrink-0 px-2 pb-[var(--composer-bottom-gap)] pt-0 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      {!hasPendingPermissions && (
        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 w-[calc(100%-1rem)] max-w-[54.25rem] -translate-x-1/2 translate-y-px bg-transparent sm:w-[calc(100%-2rem)]">
          <ActivityIndicator activity={activity} onAbort={onAbortSession} isInputFocused={isInputFocused} sessionId={activitySessionId} />
        </div>
      )}

      {hasPendingPermissions && (
        <div className="mx-auto mb-3 max-w-[54.25rem]">
          <PermissionRequestsBanner
            pendingPermissionRequests={bannerPermissionRequests}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={handleGrantToolPermission}
          />
        </div>
      )}

      {queuedDraft && (
        <QueuedMessageCard
          content={queuedDraft.content}
          imageCount={queuedDraft.images.length || queuedDraft.uploadedImages?.length || 0}
          holdLabel={queuedHoldLabel(
            queuedDraft.holdReason ?? null,
            queuedDraft.lastError,
            (key, defaultValue) => t(key, { defaultValue }),
          )}
          onEdit={onEditQueuedDraft}
          onDelete={onDeleteQueuedDraft}
          onSendNow={onAppendNow}
          canSendNow
          isSendingNow={isAppendPending}
        />
      )}

      {relayBand}

      {!isLoading && !hasPendingPermissions && <MemorySuggestionBanner sessionId={memorySessionId} />}

      {!hasQuestionPanel && <div className="relative mx-auto max-w-[54.25rem]">
        {showFileDropdown && filteredFiles.length > 0 && (
          <div className="glass-surface glass-dense absolute bottom-full left-0 right-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-2xl">
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedFileIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <div className="text-sm font-medium">{file.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{file.path}</div>
              </div>
            ))}
          </div>
        )}

        <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
        />

        <div className={showHomeButton && onGoHome ? 'flex items-stretch gap-2.5' : undefined}>
          {showHomeButton && onGoHome && (
            <button
              type="button"
              onClick={onGoHome}
              data-composer-home-button
              title="Вернуться на рабочий стол (Esc×2 или кнопка «Назад»)"
              aria-label="Рабочий стол"
              className="hidden min-h-[58px] flex-shrink-0 flex-col items-center justify-center gap-0.5 whitespace-nowrap rounded-xl border border-primary/35 bg-card/90 px-3 text-xs font-semibold text-primary transition-colors hover:border-primary hover:bg-accent md:inline-flex"
            >
              <span className="inline-flex items-center gap-1">
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Рабочий стол</span>
              </span>
              <span className="font-mono text-[9.5px] font-normal text-muted-foreground">Esc×2</span>
            </button>
          )}
          <div className={showHomeButton && onGoHome ? 'min-w-0 flex-1' : undefined}>
        <PromptInput
          onSubmit={onSubmit as (event: FormEvent<HTMLFormElement>) => void}
          status={isLoading ? 'streaming' : 'ready'}
          className={[
            hasActivityIndicator ? 'rounded-t-none' : '',
          ].filter(Boolean).join(' ')}
          {...getRootProps()}
        >
          <ComposerWinterFrost />
          {isDragActive && (
            <div className="absolute inset-0 z-50 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-primary/50 bg-primary/15">
              <div className="rounded-xl border border-border/30 bg-card p-4 shadow-lg">
                <svg className="mx-auto mb-2 h-8 w-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                  />
                </svg>
                <p className="text-sm font-medium">{t('input.dropFiles', { defaultValue: 'Отпустите файлы здесь' })}</p>
              </div>
            </div>
          )}

          {attachedImages.length > 0 && (
            <PromptInputHeader>
              <div className="rounded-xl bg-muted/40 p-2">
                <div className="flex flex-wrap gap-2">
                  {attachedImages.map((file, index) => (
                    <ImageAttachment
                      key={index}
                      file={file}
                      onRemove={() => onRemoveImage(index)}
                      onReplace={onReplaceImage ? (marked) => onReplaceImage(index, marked) : undefined}
                      uploadProgress={uploadingImages.get(file.name)}
                      error={imageErrors.get(file.name)}
                    />
                  ))}
                </div>
              </div>
            </PromptInputHeader>
          )}

          {dropNotice && (
            <PromptInputHeader>
              <div role="status" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-foreground">
                <span className="flex-1">{dropNotice}</span>
                {onDismissDropNotice && (
                  <button
                    type="button"
                    onClick={onDismissDropNotice}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    aria-label="Скрыть"
                  >
                    ×
                  </button>
                )}
              </div>
            </PromptInputHeader>
          )}

          <input {...getInputProps()} />

          <PromptInputBody>
            {/* Слой подсветки упоминаний лежит под текстом и повторяет отступы
                PromptInputTextarea — менять вместе. */}
            <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
              <div className="chat-input-placeholder block w-full whitespace-pre-wrap break-words px-5 pb-2 pt-3.5 text-sm leading-6 text-transparent">
                {renderInputWithMentions(input)}
              </div>
            </div>

            <PromptInputTextarea
              ref={textareaRef}
              dir="auto"
              value={input}
              onChange={onInputChange}
              onClick={onTextareaClick}
              onKeyDown={onTextareaKeyDown}
              onPaste={onTextareaPaste}
              onScroll={(event) => onTextareaScrollSync(event.target as HTMLTextAreaElement)}
              onFocus={() => onInputFocusChange?.(true)}
              onBlur={() => onInputFocusChange?.(false)}
              onInput={onTextareaInput}
              placeholder={placeholder}
            />
        </PromptInputBody>

        <PromptInputFooter>
          <PromptInputTools>
            <PromptInputButton
              tooltip={{ content: t('input.attachFiles', { defaultValue: 'Attach files' }) }}
              aria-label={t('input.attachFiles', { defaultValue: 'Attach files' })}
              onClick={openImagePicker}
            >
              <Plus />
            </PromptInputButton>

            <div ref={modeDropdownRef} className="relative shrink-0">
              <button
                ref={modeDropdownButtonRef}
                type="button"
                onClick={() => {
                  updateModeDropdownPosition();
                  setIsModeDropdownOpen((current) => !current);
                }}
                className={`${CHIP_ROUND} ${permissionModeTone(permissionMode).button}`}
                aria-haspopup="menu"
                aria-expanded={isModeDropdownOpen}
                title={permissionModeLabel}
                aria-label={permissionModeLabel}
              >
                <span className={`h-2.5 w-2.5 rounded-full ${permissionModeTone(permissionMode).dot}`} />
              </button>

              {isModeDropdownOpen && modeDropdownPosition && createPortal(
                <div
                  ref={modeDropdownMenuRef}
                  className={`${CHIP_MENU} min-w-52`}
                  style={{
                    left: modeDropdownPosition.left,
                    top: modeDropdownPosition.top,
                    maxHeight: modeDropdownPosition.maxHeight,
                    transform: 'translateY(-100%)',
                  }}
                  role="menu"
                >
                  {availablePermissionModes.map((mode) => {
                    const isSelected = mode === permissionMode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        title={t(`codex.descriptions.${mode}`, { defaultValue: '' })}
                        {...tapSelect(() => {
                          onSelectPermissionMode(mode);
                          setIsModeDropdownOpen(false);
                        })}
                        className={`${chipMenuItem(isSelected)} items-center`}
                      >
                        <span className={`h-2 w-2 shrink-0 rounded-full ${permissionModeTone(mode).dot}`} />
                        <span>{t(`codex.modes.${mode}`, { defaultValue: mode })}</span>
                        <span className="ml-auto flex h-3 w-3 items-center justify-center">
                          {isSelected && <Check className="h-3 w-3 text-primary" />}
                        </span>
                      </button>
                    );
                  })}
                </div>,
                document.body,
              )}
            </div>

            {isWorkModeSupported && (
              <div ref={workModeDropdownRef} className="relative shrink-0">
                {/* На телефоне от кнопки остаётся значок: подпись режима — в
                    aria-label и в меню по нажатию. */}
                <button
                  ref={workModeDropdownButtonRef}
                  type="button"
                  onClick={() => {
                    updateWorkModeDropdownPosition();
                    setIsWorkModeDropdownOpen((current) => !current);
                  }}
                  className={CHIP_ICONIC}
                  aria-haspopup="menu"
                  aria-expanded={isWorkModeDropdownOpen}
                  title={`${t('workMode.title', { defaultValue: 'Work mode' })}: ${workModeLabel}`}
                  aria-label={`${t('workMode.title', { defaultValue: 'Work mode' })}: ${workModeLabel}`}
                >
                  <WorkModeFace mode={workMode} label={workModeLabel} />
                </button>

                {isWorkModeDropdownOpen && workModeDropdownPosition && createPortal(
                  <div
                    ref={workModeDropdownMenuRef}
                    className={`${CHIP_MENU} w-72 max-w-[calc(100vw-1rem)]`}
                    style={{
                      left: workModeDropdownPosition.left,
                      top: workModeDropdownPosition.top,
                      maxHeight: workModeDropdownPosition.maxHeight,
                      transform: 'translateY(-100%)',
                    }}
                    role="menu"
                  >
                    {WORK_MODES.map((mode) => {
                      const isSelected = mode === workMode;
                      const WorkModeIcon = WORK_MODE_ICON[mode];
                      return (
                        <button
                          key={mode}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          {...tapSelect(() => {
                            onSelectWorkMode(mode);
                            setIsWorkModeDropdownOpen(false);
                          })}
                          className={`${chipMenuItem(isSelected)} items-start`}
                        >
                          <WorkModeIcon className="mt-0.5 h-4 w-4 shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium text-foreground">
                              {t(`workMode.modes.${mode}`, { defaultValue: mode })}
                            </span>
                            <span className="mt-0.5 block text-xs leading-snug text-muted-foreground md:text-[11px]">
                              {t(`workMode.descriptions.${mode}`, { defaultValue: '' })}
                            </span>
                          </span>
                          <span className="mt-0.5 flex h-3 w-3 shrink-0 items-center justify-center">
                            {isSelected && <Check className="h-3 w-3 text-primary" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>,
                  document.body,
                )}
              </div>
            )}

            {availableModelOptions.length > 0 && (
              <div ref={modelDropdownRef} className="composer-model-wrap relative flex shrink">
                <button
                  ref={modelDropdownButtonRef}
                  type="button"
                  onClick={() => {
                    updateModelDropdownPosition();
                    setIsModelDropdownOpen((current) => !current);
                  }}
                  className={`${CHIP_PILL} composer-chip-model`}
                  aria-haspopup="menu"
                  aria-expanded={isModelDropdownOpen}
                  aria-label={`${t('input.selectModel')}: ${selectedModelLabel ?? t('input.modelLabel')}`}
                  title={`${t('input.selectModel')}: ${selectedModelLabel ?? t('input.modelLabel')}`}
                >
                  <SessionProviderLogo
                    provider={provider}
                    model={model}
                    className="h-4 w-4 shrink-0"
                  />
                  <span className="composer-chip-label truncate">{selectedModelLabel ?? t('input.modelLabel')}</span>
                  <ChevronDown className={`composer-chip-chevron h-3 w-3 text-muted-foreground transition-transform ${isModelDropdownOpen ? 'rotate-180' : ''}`} />
                </button>

                {isModelDropdownOpen && modelDropdownPosition && createPortal(
                  <div
                    ref={modelDropdownMenuRef}
                    className={`${CHIP_MENU} min-w-56`}
                    style={{
                      left: modelDropdownPosition.left,
                      top: modelDropdownPosition.top,
                      maxHeight: modelDropdownPosition.maxHeight,
                      transform: 'translateY(-100%)',
                    }}
                    role="menu"
                  >
                    {availableModelOptions.map((option, index) => {
                      const isSelected = option.value === model;
                      // Vendor header once per run of models from one engine
                      // (Anthropic / OpenAI / xAI) — the merged list is long
                      // enough that a flat run of names stops being scannable.
                      const previousGroup = index > 0 ? availableModelOptions[index - 1]?.group : undefined;
                      const showGroupHeader = Boolean(option.group) && option.group !== previousGroup;
                      return (
                        <Fragment key={option.value}>
                        {showGroupHeader && (
                          <div
                            role="presentation"
                            className={`px-3 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70 ${index > 0 ? 'mt-1 border-t border-border/60 pt-1.5' : 'pt-1'}`}
                          >
                            {option.group}
                          </div>
                        )}
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          {...tapSelect(() => {
                            onSelectModel(option.value);
                            setIsModelDropdownOpen(false);
                          })}
                          className={`${chipMenuItem(isSelected)} items-center`}
                        >
                          <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                            {isSelected && <Check className="h-3 w-3 text-primary" />}
                          </span>
                          <span className="min-w-0 flex-1 font-medium">
                            {option.label ?? option.value}
                          </span>
                        </button>
                        </Fragment>
                      );
                    })}
                  </div>,
                  document.body,
                )}
              </div>
            )}

            <EffortControl
              key={model}
              modelLabel={selectedModelLabel ?? model}
              effort={effort}
              defaultEffort={selectedModelOption?.effort?.default}
              options={availableEffortOptions}
              onSelect={onSelectEffort}
            />

            {hasInput && (
              <PromptInputButton
                tooltip={{ content: t('input.clearInput', { defaultValue: 'Clear input' }) }}
                aria-label={t('input.clearInput', { defaultValue: 'Clear input' })}
                onClick={onClearInput}
                className="hidden sm:flex"
              >
                <XIcon />
              </PromptInputButton>
            )}
          </PromptInputTools>

          {/* Показания: значок и число целиком. В широком поле ввода стоят в
              ряду после кнопок, в узком (телефон) — своей строкой над ними,
              вне прокрутки ряда. */}
          <div className="composer-meters">
            <UsageLimitsBadge model={model} provider={provider} />

            <TokenUsageSummary usage={tokenBudget} contextWindow={selectedModelOption?.contextWindow} onClick={onShowTokenUsage} />

            {promptCache && (
              <PromptCacheChip lastModelAt={promptCache.lastModelAt} isRunning={promptCache.isRunning} />
            )}
          </div>

          <div className="composer-actions">
            {onVoiceTranscript && voiceAvailable && (
              <VoiceInputButton
                state={voiceState}
                onToggle={voiceToggle}
                errorMsg={voiceError}
                recoveryMessage={voiceRecoveryMessage}
                onDiscard={voiceDiscard}
                onDownload={voiceDownload}
                getLevel={voiceLevel}
                getElapsedMs={voiceElapsed}
              />
            )}
            <PromptInputSubmit
              onClick={
                submitAction === 'voice-send'
                  ? (e: MouseEvent<HTMLButtonElement>) => {
                      e.preventDefault();
                      voiceStop({ send: true });
                    }
                  : submitAction === 'queue'
                    ? (e: MouseEvent<HTMLButtonElement>) => {
                        e.preventDefault();
                        onSubmit(e);
                      }
                    : submitAction === 'abort'
                      ? onAbortSession
                      : undefined
              }
              disabled={isLoading ? false : isRecording ? false : isTranscribing ? true : !input.trim()}
              aria-label={submitAriaLabel}
              title={submitAriaLabel}
              className="composer-submit"
            >
              {isTranscribing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : showsQueueAction ? (
                <ArrowUpIcon className="h-5 w-5" strokeWidth={2.4} />
              ) : undefined}
            </PromptInputSubmit>
          </div>
        </PromptInputFooter>
      </PromptInput>
          </div>
        </div>
      </div>}
    </div>
  );
}

/**
 * Claude SDK Integration
 *
 * This module provides SDK-based integration with Claude using the @anthropic-ai/claude-agent-sdk.
 * It mirrors the interface of claude-cli.js but uses the SDK internally for better performance
 * and maintainability.
 *
 * Key features:
 * - Direct SDK integration without child processes
 * - Session management with abort capability
 * - Options mapping between CLI and SDK formats
 * - WebSocket message streaming
 */

import { spawn } from 'child_process';
import crypto from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { query } from '@anthropic-ai/claude-agent-sdk';

import { readClaudeContextBudget } from './shared/context-budget.js';
import { buildClaudeUserContent, normalizeImageDescriptors } from './shared/image-attachments.js';
import {
  CLAUDE_FALLBACK_MODELS,
  carriesUnshownThinking,
  providerAuthService,
  providerModelsService,
  readClaudeModelsDefinition,
  sessionsService,
} from './modules/providers/index.js';
import { resolveClaudeCodeExecutablePath } from './shared/claude-cli-path.js';
import { workModeInstruction } from './shared/work-mode.js';
import { withNeo3SessionMarker } from './shared/neo3-session.js';
import { withThreadsEnv } from './shared/threads-env.js';
import { neo3GuardsPlugins } from './shared/neo3-guards-plugin.js';
import { isModOn } from './shared/mods.js';
import { JAIL_CLAUDE_ENV, jailCommand, jailInstruction, readTeamClaudeToken } from './shared/user-jail.js';
import { THREADS_MCP_SERVER_NAME, threadsMcpCommand } from './modules/threads/index.js';
import {
  backgroundHoldMs,
  createBackgroundTaskTracker,
  createRunPhaseTracker,
} from './modules/background-tasks/index.js';
import { logChatEvent } from './shared/chat-event-log.js';
import {
  createNotificationEvent,
  notifyRunFailed,
  notifyRunStopped,
  notifyUserIfEnabled
} from './services/notification-orchestrator.js';
import { createCompleteMessage, createNormalizedMessage } from './shared/utils.js';
import { recordRunOutcome, buildRunInterruptedNotice, isTransientRunFailure } from './shared/run-outcomes.js';
import { checkUsageGuard, buildUsageGuardNotice } from './shared/claude-usage.js';
import { applyClaudeApiEnv, readClaudeApiAccess, resolveClaudeApiModel } from './shared/claude-api-access.js';
import { isRelayNoteWrite } from './shared/relay-note-permission.js';
import { getContextWindow } from './shared/token-pricing.js';
import { queryLocalOllamaChat } from './local-ollama-chat.js';
import { sessionsDb } from './modules/database/index.js';

// The CLI binary self-updates by swapping a versions/X.Y.Z file and
// repointing the ~/.local/bin/claude symlink (see resolveClaudeCodeExecutablePath).
// If a run spawns in the split second the swap is in flight, the SDK's
// existsSync() check passes but the actual execve() fails, surfacing as
// "Claude Code native binary at <path> exists but failed to launch." This is
// a transient TOCTOU race, not a real install problem, so retry once before
// giving up — but only when nothing has streamed yet (safe to redo from
// scratch without risking duplicated output).
const CLI_SPAWN_RACE_PATTERN = /exists but failed to launch/i;
const CLI_SPAWN_RACE_RETRY_DELAY_MS = 800;

// A run can still die on Anthropic being overloaded or dropping the connection
// even with the CLI's own retry watchdog on (see mapCliOptionsToSDK). The user's
// only recourse used to be re-sending the message by hand — often losing an
// hour of agent work to a red error banner. The run loop now does that resend
// itself, on the same session, waiting longer after each failure. Four attempts
// span ~3.5 minutes, which covers a typical 529 wave.
const TRANSIENT_RETRY_DELAYS_MS = [5_000, 20_000, 60_000, 120_000];

// Stop must mean stop. `interrupt()` is only a request: it travels over the
// SDK control channel and the CLI honours it when it gets to it — a model
// mid-block, a wedged tool call or a dead control channel all leave the run
// happily going while the user is looking at a stopped chat. So the abort path
// is staged: interrupt (clean, keeps the transcript resumable), then close
// stdin, then tear the process down by force if the run is still alive.
const ABORT_INTERRUPT_TIMEOUT_MS = 3_000;
const ABORT_HARD_KILL_DELAY_MS = 2_500;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const activeSessions = new Map();
const pendingToolApprovals = new Map();
// Sessions cancelled via abort-session. The abort handler already sent the
// terminal `complete` (aborted: true) to the client, so the run loop must not
// emit a second one when its generator winds down.
const abortedSessionIds = new Set();

// 5 minutes: the web client is often a phone that is not being watched the
// moment a tool asks for permission — 55s meant requests silently expired
// (denied) before the user ever saw the banner or the push notification.
const TOOL_APPROVAL_TIMEOUT_MS = parseInt(process.env.CLAUDE_TOOL_APPROVAL_TIMEOUT_MS, 10) || 300000;

const TOOLS_REQUIRING_INTERACTION = new Set(['AskUserQuestion', 'ExitPlanMode']);

const isExitPlanModeTool = (toolName) => toolName === 'ExitPlanMode' || toolName === 'exit_plan_mode';

/**
 * «Планирование + обход»: the run starts as `plan` and the server approves the
 * plan itself. It used to be the browser tab that answered the ExitPlanMode
 * prompt, so a run in a background tab (or with the chat closed) stood still
 * until somebody looked at it. AskUserQuestion is a real question with no sane
 * automatic answer — it still waits for the user.
 */
const AUTO_PLAN_MODE = 'planBypass';
function autoPlanApproves(permissionMode, toolName) {
  return permissionMode === AUTO_PLAN_MODE && toolName !== 'AskUserQuestion';
}

// The Claude Code CLI (>=2.1.x) already defers MCP tools behind a ToolSearch
// tool by default: telegram/playwright/windows/ollama schemas (~30k tokens,
// telegram alone is 101 tools) are pulled in on demand instead of bloating the
// turn-1 prompt. We only need to opt specific servers OUT of that deferral.
// MCP servers whose tools must stay in the prompt (alwaysLoad, never deferred)
// because the model needs them on essentially every turn — obsidian-dimasik is
// the external memory. Verified against claude 2.1.218 (see .tmp verify runs):
// without this the memory tools are deferred and invisible at turn 1.
const MCP_ALWAYS_LOAD_SERVERS = new Set(['obsidian-dimasik']);

// Nudge for weaker (Kimi) models. The Claude Code CLI defers heavy MCP servers
// behind a ToolSearch tool: only the server name reaches the turn-1 prompt, not
// the ~30k tokens of tool schemas (telegram alone is 101 tools). Claude loads
// them on demand automatically; Kimi tends to see just the name and declare the
// tool unusable ("I see telegram but can't call it") instead of searching. This
// ~40-token hint restores access without pinning every schema into every turn
// (~750x cheaper than alwaysLoad). Scoped to Kimi — Claude needs no reminder.
const MCP_DEFERRED_TOOLS_HINT =
  'Some MCP server tools (e.g. telegram, windows, playwright, ollama) are loaded ' +
  'on demand: only the server name is visible to you, not the individual tool ' +
  'schemas. Before calling any such MCP tool, first call the ToolSearch tool ' +
  '(e.g. query "select:mcp__telegram__get_messages", or keywords like "telegram ' +
  'messages") to load its schema, then call the tool. Never tell the user an MCP ' +
  'tool is unavailable without calling ToolSearch for it first.';

// UI model ids that route to Kimi's endpoint (consumed in mapCliOptionsToSDK).
// Module-scoped so the MCP-pin logic in queryClaudeSDK can detect Kimi too.
const KIMI_MODEL_MAP = {
  'kimi-k3': 'k3',
  'kimi-coding': 'kimi-for-coding',
  'kimi-coding-highspeed': 'kimi-for-coding-highspeed',
};
const isKimiModel = (model) =>
  typeof model === 'string' && Object.prototype.hasOwnProperty.call(KIMI_MODEL_MAP, model);

// UI model ids that route to Ollama on the Windows box (RTX 5070), reached over
// the persistent launchd SSH tunnel com.dimasik.ollama-tunnel (11435 -> 11434).
// Ollama serves the native Anthropic Messages API since 0.14, so the SAME Claude
// Code engine runs against it with no proxy or shim — only the base URL and the
// model id change. Free, and it does not touch the Claude Max limit.
const LOCAL_MODEL_MAP = {
  'local-qwen36-35b': 'qwen36-uncensored',
  'local-ornith-9b': 'ornith-agent',
  'local-qwen35-9b': 'qwen35-agent',
};

const LOCAL_OLLAMA_TO_UI_MAP = Object.fromEntries(
  Object.entries(LOCAL_MODEL_MAP).map(([uiId, ollamaId]) => [ollamaId, uiId]),
);

function resolveLocalModelRoute(model) {
  if (typeof model !== 'string') return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  if (Object.prototype.hasOwnProperty.call(LOCAL_MODEL_MAP, trimmed)) {
    return { uiModelId: trimmed, ollamaModel: LOCAL_MODEL_MAP[trimmed] };
  }
  if (Object.prototype.hasOwnProperty.call(LOCAL_OLLAMA_TO_UI_MAP, trimmed)) {
    return { uiModelId: LOCAL_OLLAMA_TO_UI_MAP[trimmed], ollamaModel: trimmed };
  }
  return null;
}

// UI model ids that route to a third-party provider over its OFFICIAL
// Anthropic-compatible endpoint — same shape as the Kimi and Ollama branches
// below, so the same Claude Code engine runs unchanged and skills, hooks,
// subagents, MCP and memory keep working (those are client features, not model
// ones). Each provider bills a FLAT subscription, not per token: at our volume
// (~6B cached-read tokens/month) per-token pricing costs multiples of the
// Claude Max plan, so pay-per-token backends deliberately do not belong here.
// These exist to keep working when the Claude 5-hour window runs out, not to
// save money. `keyEnv` names the env var holding that provider's key.
const BYO_MODEL_MAP = {
  // The only provider that officially accepts IMAGES through its
  // Anthropic-compatible endpoint — the others either reject them or silently
  // route them to a non-vision model. That is why it is here.
  'minimax-m3': {
    model: 'MiniMax-M3[1m]',
    baseUrl: 'https://api.minimax.io/anthropic',
    keyEnv: 'MINIMAX_API_KEY',
  },
  // The only provider that contractually promises not to train on API data,
  // so this is the one to use on client work. Z.ai routes by Anthropic alias
  // rather than by model id, hence the ANTHROPIC_DEFAULT_*_MODEL trio.
  'glm-5-2': {
    model: 'GLM-5.2',
    baseUrl: 'https://api.z.ai/api/anthropic',
    keyEnv: 'ZAI_API_KEY',
    smallModel: 'GLM-4.7',
    extraEnv: {
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'GLM-5.2',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'GLM-5.2',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'GLM-4.7',
    },
  },
};

// Anthropic-style effort levels that a given Kimi model actually understands
// when translated to Kimi's native vocabulary (low/high/max). The SDK only
// accepts Anthropic levels; we translate right before the request goes out.
// K2.7 models expose no effort control at all — they always think at their
// one fixed level, so they are absent here and will have effort stripped.
const KIMI_EFFORT_MAP = {
  k3: { low: 'low', high: 'high', max: 'max' },
};

// Plan B for Kimi's weak tool discovery. The ~40-token ToolSearch hint above is
// not enough: Kimi ignores ToolSearch and, rather than call the deferred
// telegram MCP, reverse-engineers telegram-mcp and hits the API with raw creds.
// So when a Kimi chat actually works with a given MCP server, pin that server —
// its tools then sit directly in the prompt and Kimi can call them with no
// ToolSearch. Kept OFF by default so ordinary turns never pay the schema cost
// (telegram alone is ~30k); sticky per session so follow-ups in the SAME chat
// stay pinned. Claude is untouched (it uses ToolSearch fine). Applies to all
// heavy local MCPs: telegram, windows, playwright, ollama.
const KIMI_MCP_PIN_RULES = [
  { server: 'telegram', re: /telegram|телеграм|избранн|(?:^|[^a-zа-яё])(?:тг|tg)(?:[^a-zа-яё]|$)/i },
  { server: 'windows', re: /windows|виндов|винсервер|винд[аеы]/i },
  { server: 'playwright', re: /playwright|плейрайт|плейврайт|браузер|browser/i },
  { server: 'ollama', re: /ollama|оллама|олама|qwen|квен|gemma|гемма/i },
];
// sessionId -> Set of pinned server names (sticky per chat).
const KIMI_PINNED_MCP_BY_SESSION = new Map();

// Safety net for the held-open prompt stream (see buildPromptPayload): if the
// CLI never emits `session_state_changed: idle` — version drift, or the event
// simply not firing for a turn shape — the input stays open and the run hangs
// forever with no terminal `complete`. After a completed turn, prolonged
// total silence (with no permission prompt waiting on the user) means the
// idle event is not coming. Short threshold when the CLI has emitted no
// session-state events at all (it never will); long one otherwise, because
// background agents may legitimately stay quiet before their turn flushes.
const IDLE_FALLBACK_NO_STATE_EVENTS_MS = parseInt(process.env.CLAUDE_IDLE_FALLBACK_NO_STATE_EVENTS_MS, 10) || 60_000;
const IDLE_FALLBACK_SILENCE_MS = parseInt(process.env.CLAUDE_IDLE_FALLBACK_SILENCE_MS, 10) || 30 * 60_000;
const IDLE_FALLBACK_CHECK_INTERVAL_MS = 10_000;
// Grace window before honoring an `idle` event with no pending approvals.
// The CLI can emit `session_state_changed: idle` a beat BEFORE the matching
// permission control-request reaches canUseTool — the pending-approvals guard
// then sees an empty map and releasing on the spot closes the CLI's stdin
// right before AskUserQuestion/ExitPlanMode needs it ("Tool permission
// request failed: AbortError: Stream closed" even with the guard deployed).
// Defer the release and re-check at fire time; by then the control request
// has landed and the guard sees the real state.
const RELEASE_GRACE_MS = parseInt(process.env.CLAUDE_RELEASE_GRACE_MS, 10) || 3_000;

function resolveClaudeEffort(model, effort, modelsDefinition = readClaudeModelsDefinition()) {
  const selectedModel = modelsDefinition?.OPTIONS?.find((option) => option.value === (model || modelsDefinition.DEFAULT)) || null;
  const allowedEfforts = selectedModel?.effort?.values
    ?.map((value) => value.value) || [];
  return typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort
    : allowedEfforts.includes(selectedModel?.effort?.default) ? selectedModel.effort.default : undefined;
}

function createRequestId() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

function waitForToolApproval(requestId, options = {}) {
  const { timeoutMs = TOOL_APPROVAL_TIMEOUT_MS, signal, onCancel, metadata } = options;

  return new Promise(resolve => {
    let settled = false;

    const finalize = (decision) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(decision);
    };

    let timeout;

    const cleanup = () => {
      pendingToolApprovals.delete(requestId);
      if (timeout) clearTimeout(timeout);
      if (signal && abortHandler) {
        signal.removeEventListener('abort', abortHandler);
      }
    };

    // timeoutMs 0 = wait indefinitely (interactive tools)
    if (timeoutMs > 0) {
      timeout = setTimeout(() => {
        onCancel?.('timeout');
        finalize(null);
      }, timeoutMs);
    }

    const abortHandler = () => {
      onCancel?.('cancelled');
      finalize({ cancelled: true });
    };

    if (signal) {
      if (signal.aborted) {
        onCancel?.('cancelled');
        finalize({ cancelled: true });
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const resolver = (decision) => {
      finalize(decision);
    };
    // Attach metadata for getPendingApprovalsForSession lookup
    if (metadata) {
      Object.assign(resolver, metadata);
    }
    pendingToolApprovals.set(requestId, resolver);
  });
}

function resolveToolApproval(requestId, decision) {
  const resolver = pendingToolApprovals.get(requestId);
  if (resolver) {
    resolver(decision);
  }
}

// Match stored permission entries against a tool + input combo.
// This only supports exact tool names and the Bash(command:*) shorthand
// used by the UI; it intentionally does not implement full glob semantics,
// introduced to stay consistent with the UI's "Allow rule" format.
// Read-only runs (options.readOnly): the only tools they get, and the files
// they must not open even with those.
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'LS'];
const READ_ONLY_DENIED_RULES = [
  'Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent',
  'Read(**/.secrets.env)', 'Read(**/.secrets.d/**)', 'Read(**/.env)', 'Read(**/.env.*)',
];
const READ_ONLY_DENY_MESSAGE = 'Этот прогон только читает: менять, запускать и спрашивать нельзя.';

/** A read-only run asking for a secrets file (any path field of the tool input). */
export function touchesSecrets(input) {
  if (!input || typeof input !== 'object') return false;
  return ['file_path', 'path', 'pattern', 'glob'].some((key) => {
    const value = input[key];
    return typeof value === 'string' && /(^|\/)(\.secrets(\.env|\.d)|\.env(\.[^/]*)?)(\/|$)/.test(value);
  });
}

function matchesToolPermission(entry, toolName, input) {
  if (!entry || !toolName) {
    return false;
  }

  if (entry === toolName) {
    return true;
  }

  const bashMatch = entry.match(/^Bash\((.+):\*\)$/);
  if (toolName === 'Bash' && bashMatch) {
    const allowedPrefix = bashMatch[1];
    let command = '';

    if (typeof input === 'string') {
      command = input.trim();
    } else if (input && typeof input === 'object' && typeof input.command === 'string') {
      command = input.command.trim();
    }

    if (!command) {
      return false;
    }

    return command.startsWith(allowedPrefix);
  }

  return false;
}

function mapCliOptionsToSDK(options = {}) {
  const { sessionId, cwd, toolsSettings, permissionMode, effort } = options;

  const sdkOptions = {};

  // Forward all host env vars (e.g. ANTHROPIC_BASE_URL) to the subprocess.
  // Since SDK 0.2.113, options.env replaces process.env instead of overlaying it.
  // CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS makes the CLI emit
  // `session_state_changed` messages; queryClaudeSDK relies on the `idle`
  // one to release the held-open prompt stream so the CLI can exit.
  // CLAUDE_CODE_RETRY_WATCHDOG makes the CLI survive Anthropic being overloaded
  // instead of failing the run with "API Error: 529 Overloaded". Without it the
  // CLI (a) caps retries at 10, (b) gives up when the server asks to wait too
  // long, and (c) drops a 529 outright in background sub-requests (compaction,
  // subagents) — its own telemetry calls that `overload_background_dropped`.
  // With it: 300 retries, mid-stream 529s retried, long waits honoured.
  // NEO3_SESSION=1 lets user-level hooks (vault Stop hook, CLI secret guard)
  // step aside inside Neo3 — see server/shared/neo3-session.ts. Later branches
  // spread this env, so the marker survives every engine route.
  // NEO3_THREADS_TOKEN / NEO3_THREADS_API_URL: this run's thread identity —
  // the CLI hands its env to stdio MCP servers, so the neo3-threads server
  // acts for this chat (see server/shared/threads-env.ts).
  sdkOptions.env = withThreadsEnv(withNeo3SessionMarker({
    ...process.env,
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    CLAUDE_CODE_RETRY_WATCHDOG: process.env.CLAUDE_CODE_RETRY_WATCHDOG || '1',
  }), options);

  // Resolve the executable eagerly on Windows because the SDK uses raw child_process.spawn,
  // which does not reliably follow npm's shell wrappers like cross-spawn does.
  sdkOptions.pathToClaudeCodeExecutable = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);

  if (cwd) {
    sdkOptions.cwd = cwd;
  }

  // `planBypass` («Планирование + обход») is plain `plan` for the CLI; the
  // auto-approval half lives in canUseTool (see autoPlanApproves).
  const cliPermissionMode = permissionMode === AUTO_PLAN_MODE ? 'plan' : permissionMode;
  if (cliPermissionMode && cliPermissionMode !== 'default') {
    sdkOptions.permissionMode = cliPermissionMode;
  }

  const settings = toolsSettings || {
    allowedTools: [],
    disallowedTools: [],
    skipPermissions: false
  };

  // NOTE: `settings.skipPermissions` deliberately does NOT override
  // permissionMode here any more. It now decides which mode a chat STARTS in
  // (see getDefaultPermissionModeForProvider in useChatProviderState.ts), so
  // the mode the client sends is always the mode that runs. Overriding it
  // here made the composer's mode chip lie: a user who switched a chat back
  // to "default" to be asked again still got a silent full-access run.

  let allowedTools = [...(settings.allowedTools || [])];

  if (cliPermissionMode === 'plan') {
    const planModeTools = ['Read', 'Task', 'exit_plan_mode', 'TodoRead', 'TodoWrite', 'WebFetch', 'WebSearch'];
    for (const tool of planModeTools) {
      if (!allowedTools.includes(tool)) {
        allowedTools.push(tool);
      }
    }
  }

  sdkOptions.allowedTools = allowedTools;

  // Use the tools preset to make all default built-in tools available (including AskUserQuestion).
  // This was introduced in SDK 0.1.57. Omitting this preserves existing behavior (all tools available),
  // but being explicit ensures forward compatibility and clarity.
  sdkOptions.tools = { type: 'preset', preset: 'claude_code' };

  sdkOptions.disallowedTools = settings.disallowedTools || [];

  sdkOptions.model = options.model || CLAUDE_FALLBACK_MODELS.DEFAULT;

  const resolvedEffort = resolveClaudeEffort(
    sdkOptions.model,
    effort,
    options.effortModels || readClaudeModelsDefinition(),
  );
  if (resolvedEffort) {
    sdkOptions.effort = resolvedEffort;
  }

  // Kimi models: the UI ids in this map run the same Claude Code engine
  // pointed at Kimi's Anthropic-compatible endpoint using a separate Kimi
  // subscription — they do NOT touch the Claude Max limit. Each UI id maps to
  // Kimi's native model id, and the base URL + key are injected into THIS
  // subprocess env only. Non-Kimi models fall through untouched (Claude Max).
  const kimiModel = typeof sdkOptions.model === 'string' ? KIMI_MODEL_MAP[sdkOptions.model] : undefined;
  if (kimiModel) {
    const kimiKey = (process.env.KIMI_CODE_KEY || '').trim();
    sdkOptions.model = kimiModel;
    sdkOptions.env = {
      ...sdkOptions.env,
      ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding/',
      ANTHROPIC_API_KEY: kimiKey,
      ANTHROPIC_AUTH_TOKEN: kimiKey,
      ANTHROPIC_MODEL: kimiModel,
      ANTHROPIC_SMALL_FAST_MODEL: 'kimi-for-coding',
    };
    // Kimi's gateway accepts its own effort vocabulary (low/high/max), not
    // Anthropic's (low/medium/high/xhigh/max). The resolveClaudeEffort call
    // above already vetted `effort` against the model's declared UI values;
    // here we translate to the native level. Anything not in KIMI_EFFORT_MAP
    // (i.e. the K2.7 models, which have no effort control) is stripped, so
    // the gateway never receives a level it can't parse.
    const translatedEffort = KIMI_EFFORT_MAP[kimiModel]?.[sdkOptions.effort];
    if (translatedEffort) {
      sdkOptions.effort = translatedEffort;
    } else {
      delete sdkOptions.effort;
    }
  }

  // Local models: same shape as the Kimi branch above, pointed at Ollama's
  // Anthropic-compatible endpoint instead. The tunnel host is overridable so a
  // client install can point at its own box (or at Ollama running locally).
  // The mapped ids are derived models carrying num_ctx 64k — stock Ollama tags
  // default to 4096, which cannot even hold the Claude Code system prompt.
  const localModel = typeof sdkOptions.model === 'string' ? LOCAL_MODEL_MAP[sdkOptions.model] : undefined;
  if (localModel) {
    sdkOptions.model = localModel;
    sdkOptions.env = {
      ...sdkOptions.env,
      ANTHROPIC_BASE_URL: process.env.LOCAL_LLM_BASE_URL || 'http://127.0.0.1:11435',
      ANTHROPIC_API_KEY: 'ollama',
      ANTHROPIC_AUTH_TOKEN: 'ollama',
      ANTHROPIC_MODEL: localModel,
      ANTHROPIC_SMALL_FAST_MODEL: process.env.LOCAL_LLM_SMALL_MODEL || localModel,
      // Claude Code does not recognise these model ids. Its unknown-model window
      // enforcement then refuses the turn outright ("Prompt is too long") and
      // its auto-compaction fails on top of that, so nothing is ever sent. The
      // backend already knows its own window, so let it decide: measured 20.08,
      // Ollama accepts 33k+ happily and the same turn that failed came back in
      // 22 s. Setting CLAUDE_CODE_MAX_CONTEXT_TOKENS instead does NOT help —
      // enforcement still fires.
      CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1',
      // num_ctx must hold prompt AND answer; an unbounded ask overflows it.
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: process.env.LOCAL_LLM_MAX_OUTPUT_TOKENS || '16384',
    };
    // Ollama exposes no effort control, and an unknown level is a hard error.
    delete sdkOptions.effort;
  }

  // Third-party subscriptions (see BYO_MODEL_MAP): same injection as the two
  // branches above, keyed per provider. Runs on that provider's own plan, so
  // it does NOT consume the Claude Max limit.
  const byoModel = typeof sdkOptions.model === 'string' ? BYO_MODEL_MAP[sdkOptions.model] : undefined;
  if (byoModel) {
    const byoKey = (process.env[byoModel.keyEnv] || '').trim();
    sdkOptions.model = byoModel.model;
    sdkOptions.env = {
      ...sdkOptions.env,
      ANTHROPIC_BASE_URL: byoModel.baseUrl,
      ANTHROPIC_API_KEY: byoKey,
      ANTHROPIC_AUTH_TOKEN: byoKey,
      ANTHROPIC_MODEL: byoModel.model,
      ANTHROPIC_SMALL_FAST_MODEL: byoModel.smallModel || byoModel.model,
      ...(byoModel.extraEnv || {}),
    };
    // Neither gateway understands Anthropic's effort vocabulary, and an
    // unknown level is a hard error — same reasoning as the Ollama branch.
    delete sdkOptions.effort;
  }

  // «Claude без подписки» (server/shared/claude-api-access.ts): the owner put
  // an API key in place of a Claude login — OpenRouter or Anthropic directly.
  // Only plain Claude models take this route; Kimi/local/BYO above already
  // carry their own endpoint and key. Read on every run, so switching it on or
  // off in Settings needs no restart. `options.claudeApiAccess` is a test seam.
  const claudeApiAccess = !kimiModel && !localModel && !byoModel
    ? (options.claudeApiAccess !== undefined ? options.claudeApiAccess : readClaudeApiAccess())
    : null;
  if (claudeApiAccess) {
    if (typeof sdkOptions.model === 'string') {
      sdkOptions.model = resolveClaudeApiModel(sdkOptions.model, claudeApiAccess);
    }
    sdkOptions.env = applyClaudeApiEnv(sdkOptions.env, claudeApiAccess);
  }

  sdkOptions.systemPrompt = {
    type: 'preset',
    preset: 'claude_code'
  };

  // Kimi is weaker at agentic tool discovery and does not reliably call
  // ToolSearch for deferred MCP servers, so telegram/windows/etc. look present
  // but uncallable. Append a short hint for Kimi only (Claude does this
  // unprompted). Far cheaper than un-deferring the schemas via alwaysLoad.
  const appendedSystemPrompt = [];
  if (kimiModel) {
    appendedSystemPrompt.push(MCP_DEFERRED_TOOLS_HINT);
  }

  // How chatty the run is with the user (composer's work-mode chip). Appended
  // to the system prompt rather than to the message so it never shows up in
  // the chat history the user reads back. Autopilot appends nothing.
  const workModeText = workModeInstruction(options.workMode, permissionMode);
  if (workModeText) {
    appendedSystemPrompt.push(workModeText);
  }

  // Non-admin run: the CLI and everything it spawns live in the project jail
  // (server/shared/user-jail.ts); the agent is told to ask Dima instead of
  // working around it.
  if (options.jail?.root) {
    const jail = options.jail;
    sdkOptions.env = { ...sdkOptions.env, ...JAIL_CLAUDE_ENV };
    // Teammates sign in with the separate long-lived team token: the keychain
    // (Dima's GitHub, server passwords…) is closed to them (keychainClosed).
    // Claude API access (key in env) keeps its own sign-in.
    if (jail.keychainClosed && !claudeApiAccess && !kimiModel && !localModel && !byoModel) {
      const teamToken = readTeamClaudeToken();
      if (teamToken) sdkOptions.env.CLAUDE_CODE_OAUTH_TOKEN = teamToken;
    }
    // ~/.claude.json is closed in the jail, so the threads server it registers
    // is handed over directly (only when this run has a thread token).
    const jailedMcp = {};
    if (sdkOptions.env.NEO3_THREADS_TOKEN) {
      jailedMcp[THREADS_MCP_SERVER_NAME] = { type: 'stdio', ...threadsMcpCommand() };
    }
    // Dima's Telegram through the gatekeeper (read + download into the project).
    if (options.teamTelegram?.url && options.teamTelegram?.token) {
      jailedMcp.telegram = {
        type: 'http',
        url: options.teamTelegram.url,
        headers: { Authorization: `Bearer ${options.teamTelegram.token}` },
      };
    }
    // Kie.ai through the gatekeeper (same run token, daily credit limit).
    if (options.teamKie?.url && options.teamTelegram?.token) {
      jailedMcp.kie = {
        type: 'http',
        url: options.teamKie.url,
        headers: { Authorization: `Bearer ${options.teamTelegram.token}` },
      };
    }
    if (Object.keys(jailedMcp).length > 0) {
      sdkOptions.mcpServers = jailedMcp;
    }
    sdkOptions.spawnClaudeCodeProcess = ({ command, args, cwd: spawnCwd, env, signal }) => {
      const jailed = jailCommand(jail, command, args);
      return spawn(jailed.command, jailed.args, { cwd: spawnCwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'] });
    };
    appendedSystemPrompt.push(jailInstruction(jail));
  }
  // Who sent this turn, decided by the server from the sign-in (never from the chat text).
  if (typeof options.senderNote === 'string' && options.senderNote) {
    appendedSystemPrompt.push(options.senderNote);
  }

  if (appendedSystemPrompt.length > 0) {
    sdkOptions.systemPrompt.append = appendedSystemPrompt.join('\n\n');
  }

  sdkOptions.settingSources = ['project', 'user', 'local'];

  // Read-only run (the «Дуэт» brief and idea sweep): it looks, it never acts.
  // Dima's user settings carry `defaultMode: bypassPermissions` and `Bash(*)`,
  // so they are not loaded at all; MCP servers and claude.ai connectors are
  // left out too. Whatever is not on the read list is refused in canUseTool
  // instead of waiting for an approval nobody is there to give.
  if (options.readOnly) {
    sdkOptions.permissionMode = 'default';
    sdkOptions.settingSources = [];
    // Nothing pre-approved: every read goes through canUseTool, which checks
    // it against READ_ONLY_TOOLS and the secrets files.
    sdkOptions.allowedTools = [];
    sdkOptions.disallowedTools = [...READ_ONLY_DENIED_RULES];
    sdkOptions.env = { ...sdkOptions.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  }

  // neo3-guards mod: no foreground wait loops past the limit (Neo3 sessions
  // only). Part of «Пульт фона»: a user who switched it off runs without it.
  const plugins = isModOn(options.userId ?? null, 'modBackgroundConsole') ? neo3GuardsPlugins() : [];
  if (plugins.length > 0) {
    sdkOptions.plugins = plugins;
  }

  if (sessionId) {
    sdkOptions.resume = sessionId;
  }

  return sdkOptions;
}

/**
 * SDK options of one run of `queryClaudeSDK`: the client options with the
 * resolved model/effort and the run's user (the writer's `userId`) — the
 * user's mod switches decide what the CLI loads (neo3-guards = «Пульт фона»).
 * @param {object} options - Runtime options of the run
 * @param {{userId?: string|number|null}|null|undefined} ws - The run's writer
 * @param {{model?: string|null, effort?: string|null, effortModels?: object}} resolved
 */
function sdkOptionsForRun(options, ws, resolved = {}) {
  return mapCliOptionsToSDK({
    ...options,
    userId: ws?.userId ?? null,
    model: resolved.model || options.model,
    effort: resolved.effort || options.effort,
    effortModels: resolved.effortModels,
  });
}

/**
 * Adds a session to the active sessions map
 * @param {string} sessionId - Session identifier
 * @param {Object} queryInstance - SDK query instance
 * @param {Object} writer - WebSocket writer for reconnect support
 * @param {Object} controls - Run-scoped kill switches used by the abort path:
 *   `releaseInput` closes the held-open stdin so an interrupted CLI can exit,
 *   `abortController` tears the CLI process down when the interrupt is
 *   ignored, and `runState.finished` tells those two cases apart.
 */
function addSession(sessionId, queryInstance, writer = null, controls = null) {
  activeSessions.set(sessionId, {
    instance: queryInstance,
    startTime: Date.now(),
    status: 'active',
    writer,
    releaseInput: controls?.releaseInput ?? null,
    abortController: controls?.abortController ?? null,
    runState: controls?.runState ?? null,
    isInputReleased: controls?.isInputReleased ?? null,
    backgroundTasks: controls?.backgroundTasks ?? null,
    acceptInput: controls?.acceptInput ?? null,
    releaseHeld: controls?.releaseHeld ?? null
  });
}

/**
 * Removes a session from the active sessions map
 * @param {string} sessionId - Session identifier
 */
function removeSession(sessionId) {
  activeSessions.delete(sessionId);
}

/**
 * Gets a session from the active sessions map
 * @param {string} sessionId - Session identifier
 * @returns {Object|undefined} Session data or undefined
 */
function getSession(sessionId) {
  return activeSessions.get(sessionId);
}

/**
 * Gets all active session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getAllSessions() {
  return Array.from(activeSessions.keys());
}

/**
 * Transforms SDK messages to WebSocket format expected by frontend
 * @param {Object} sdkMessage - SDK message object
 * @returns {Object} Transformed message ready for WebSocket
 */
function transformMessage(sdkMessage) {
  // Extract parent_tool_use_id for subagent tool grouping
  if (sdkMessage.parent_tool_use_id) {
    return {
      ...sdkMessage,
      parentToolUseId: sdkMessage.parent_tool_use_id
    };
  }
  return sdkMessage;
}

function readNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Context window for the composer badge's denominator. The window belongs to
 * the model (1M on current Opus/Sonnet), so a global constant misreported it;
 * an explicit CONTEXT_WINDOW override still wins for custom setups.
 * @param {string|null|undefined} model
 * @returns {number}
 */
function resolveContextWindow(model) {
  const override = parseInt(process.env.CONTEXT_WINDOW, 10);
  return Number.isFinite(override) ? override : getContextWindow(model);
}

/**
 * Extracts token usage from SDK messages.
 * Prefers per-step `message.usage` (Claude message payload), then falls back
 * to result-level usage/modelUsage for compatibility across SDK versions.
 * @param {Object} sdkMessage - SDK stream message
 * @returns {Object|null} Token budget object or null
 */
function extractTokenBudget(sdkMessage) {
  const budget = readClaudeContextBudget(sdkMessage);
  return budget ? { ...budget, total: budget.model ? resolveContextWindow(budget.model) : undefined } : null;
}

/**
 * One SDKUserMessage: the text plus one base64 `image` block per attachment
 * from `~/.cloudcli/assets`.
 * @param {string} command - User prompt
 * @param {Array} images - Image descriptors ({ path, name?, mimeType? })
 * @param {string} cwd - Project working directory image paths resolve against
 * @returns {Promise<object>} SDKUserMessage
 */
async function buildUserMessage(command, images, cwd) {
  const content = normalizeImageDescriptors(images).length === 0
    ? [{ type: 'text', text: command }]
    : await buildClaudeUserContent(command, images, cwd);
  return {
    type: 'user',
    message: {
      role: 'user',
      content
    },
    parent_tool_use_id: null,
    timestamp: new Date().toISOString()
  };
}

/**
 * Builds the SDK `prompt` payload of a run.
 *
 * Always uses the SDK's streaming-input mode: the first SDKUserMessage, after
 * which the generator stays pending on `holdInputOpen`. With a one-shot
 * prompt the SDK closes the CLI's stdin at the first `result`, but background
 * tasks can queue follow-up turns in the same process — interactive tools
 * (AskUserQuestion, ExitPlanMode) called there then fail instantly with
 * "Tool permission request failed: Error: Stream closed" because the control
 * channel is gone. Holding the generator open keeps stdin alive for the whole
 * run; the caller resolves `holdInputOpen` when the CLI reports
 * `session_state_changed: idle` (or the run errors/aborts).
 *
 * «Фон доживает до конца»: while the input is held, messages pushed into
 * `followUps` (see sendToHeldClaudeRun) are handed to the CLI as they come —
 * each one starts a new turn in the same process. Nothing is yielded after
 * the release: a generator that returned closes stdin, and whatever is
 * written later goes nowhere.
 *
 * @param {Promise<object>|object} first - The run's SDKUserMessage
 * @param {Promise<void>} holdInputOpen - Resolved by the caller after the run
 * @param {{items: Array<Promise<object>>, wake: (() => void)|null}} [followUps]
 * @returns {AsyncIterable} SDK prompt payload
 */
function buildPromptPayload(first, holdInputOpen, followUps = { items: [], wake: null }) {
  const released = holdInputOpen.then(() => true);
  return (async function* () {
    yield await first;
    while (true) {
      if (followUps.items.length > 0) {
        yield await followUps.items.shift();
        continue;
      }
      const isReleased = await Promise.race([
        released,
        new Promise((resolve) => { followUps.wake = () => resolve(false); }),
      ]);
      followUps.wake = null;
      if (isReleased) return;
    }
  })();
}

/**
 * Loads MCP server configurations from ~/.claude.json
 * @param {string} cwd - Current working directory for project-specific configs
 * @returns {Object|null} MCP servers object or null if none found
 */
async function loadMcpConfig(cwd) {
  try {
    const claudeConfigPath = path.join(os.homedir(), '.claude.json');

    // Check if config file exists
    try {
      await fs.access(claudeConfigPath);
    } catch (error) {
      // File doesn't exist, return null
      // No config file
      return null;
    }

    // Read and parse config file
    let claudeConfig;
    try {
      const configContent = await fs.readFile(claudeConfigPath, 'utf8');
      claudeConfig = JSON.parse(configContent);
    } catch (error) {
      console.error('Failed to parse ~/.claude.json:', error.message);
      return null;
    }

    // Extract MCP servers (merge global and project-specific)
    let mcpServers = {};

    // Add global MCP servers
    if (claudeConfig.mcpServers && typeof claudeConfig.mcpServers === 'object') {
      mcpServers = { ...claudeConfig.mcpServers };
      // Global MCP servers loaded
    }

    // Add/override with project-specific MCP servers
    if (claudeConfig.claudeProjects && cwd) {
      const projectConfig = claudeConfig.claudeProjects[cwd];
      if (projectConfig && projectConfig.mcpServers && typeof projectConfig.mcpServers === 'object') {
        mcpServers = { ...mcpServers, ...projectConfig.mcpServers };
        // Project MCP servers merged
      }
    }

    // Honor the /mcp toggle: Claude Code stores per-project opt-outs in
    // projects[cwd].disabledMcpServers. We hand servers to the CLI via
    // --mcp-config, which bypasses that list, so filter here or the toggle
    // silently does nothing inside Neo3 (and every disabled server still
    // spawns and lands its name in the turn-1 prompt).
    const projectEntry = cwd && claudeConfig.projects ? claudeConfig.projects[cwd] : null;
    const disabled = Array.isArray(projectEntry?.disabledMcpServers) ? projectEntry.disabledMcpServers : [];
    for (const name of disabled) {
      delete mcpServers[name];
    }

    // Return null if no servers found
    if (Object.keys(mcpServers).length === 0) {
      return null;
    }
    return mcpServers;
  } catch (error) {
    console.error('Error loading MCP config:', error.message);
    return null;
  }
}

/**
 * Executes a Claude query using the SDK
 * @param {string} command - User prompt/command
 * @param {Object} options - Query options
 * @param {Object} ws - WebSocket connection
 * @param {{query?: Function, fetchImpl?: typeof fetch}} [runtime] - Test seam: the SDK's `query` or local `fetch`. Never
 *   comes from a client — `options` do, this argument does not.
 * @returns {Promise<void>}
 */
async function queryClaudeSDK(command, options = {}, ws, runtime = {}) {
  const { sessionId, sessionSummary } = options;
  const runQuery = runtime.query ?? query;
  let capturedSessionId = sessionId;

  // Local Ollama models run through the direct Windows-first agent runner
  // instead of spawning the heavy Claude Code CLI (~70K tokens of CLAUDE.md,
  // hooks, and MCP schemas that overflow the 49K context window). Resolve
  // resumed session models before checking LOCAL_MODEL_MAP so follow-up turns
  // (where the client omits options.model) never fall through into Claude CLI.
  if (!runtime.query) {
    let localRoute = resolveLocalModelRoute(options.model);
    if (!localRoute && (sessionId || options.appSessionId)) {
      let resumedModel;
      if (sessionId) {
        try {
          resumedModel = await providerModelsService.resolveResumeModel('claude', sessionId, options.model);
        } catch {
          resumedModel = undefined;
        }
      }
      localRoute = resolveLocalModelRoute(resumedModel);
      if (!localRoute) {
        try {
          const storedRow =
            (sessionId ? sessionsDb.getSessionByProviderSessionId?.(sessionId) : null)
            || (options.appSessionId ? sessionsDb.getSessionById?.(options.appSessionId) : null)
            || (sessionId ? sessionsDb.getSessionById?.(sessionId) : null);
          localRoute = resolveLocalModelRoute(storedRow?.model);
        } catch {
          localRoute = null;
        }
      }
    }
    if (localRoute) {
      await queryLocalOllamaChat(command, { ...options, model: localRoute.uiModelId }, ws, {
        ollamaModel: localRoute.ollamaModel,
        fetchImpl: runtime.fetchImpl,
        addSession,
        removeSession,
        abortedSessionIds,
        notifyRunStopped,
        notifyRunFailed,
        recordRunOutcome,
      });
      return;
    }
  }
  // Servers this run pins for Kimi (see mcpServers build), so the session id
  // captured mid-run can be added to the sticky map for a brand-new chat.
  const pinnedMcpThisRun = new Set();
  let sessionCreatedSent = false;

  // Usage guard: hold new runs once the 5-hour subscription window crosses the
  // threshold, keeping a reserve for the owner's interactive questions. The
  // composer resends with usageGuardOverride after an explicit confirmation.
  // Fails open — unknown usage never blocks a run.
  if (options.usageGuardOverride !== true) {
    try {
      const guard = await checkUsageGuard();
      if (guard.blocked) {
        ws.send(createNormalizedMessage({ kind: 'error', content: buildUsageGuardNotice(guard), sessionId: sessionId || null, provider: 'claude' }));
        ws.send(createCompleteMessage({ provider: 'claude', sessionId: sessionId || null, exitCode: 1 }));
        return;
      }
    } catch (guardError) {
      console.warn('[Claude SDK] Usage guard check failed, letting the run through:', guardError);
    }
  }

  const emitNotification = (event) => {
    notifyUserIfEnabled({
      userId: ws?.userId || null,
      writer: ws,
      event
    });
  };

  // Resolved when the run ends (success, error or abort) so the streaming
  // prompt generator holding the CLI's stdin open can finish and let the
  // SDK shut the transport down cleanly.
  let inputReleased = false;
  let releaseInput = () => {};
  const holdInputOpen = new Promise(resolve => {
    releaseInput = () => { inputReleased = true; resolve(); };
  });
  let idleFallbackTimer = null;

  // Kill switches handed to the abort path via the active-sessions map, so
  // "Stop" can go all the way down to the CLI process instead of only asking
  // it nicely. `finished` flips in the finally below and is what stops the
  // hard kill from firing at a run that already ended on its own.
  const runAbortController = new AbortController();
  const runState = { finished: false };
  const runControls = {
    releaseInput: () => releaseInput(),
    // Closed stdin = no control channel: stopTask can no longer reach the CLI.
    isInputReleased: () => inputReleased,
    abortController: runAbortController,
    runState,
    // Background work of the current CLI process (see stopClaudeTask).
    backgroundTasks: null,
    // «Фон доживает до конца» (see sendToHeldClaudeRun / releaseHeldClaudeRun).
    acceptInput: null,
    releaseHeld: null
  };

  // «Фон доживает до конца»: only a run that asked for it (the chat gateway
  // sets `holdBackground` for chats a person started) and only with a ceiling
  // above zero. Without the tracker everything below behaves as it always did.
  const holdMs = options.holdBackground === true ? backgroundHoldMs() : 0;
  const phaseTracker = holdMs > 0 ? createRunPhaseTracker({ holdMs }) : null;
  // The message the CLI is working on: a transient-failure retry resends it,
  // and a held run may be several messages in by then.
  let currentUserMessage = null;
  const followUps = { items: [], wake: null };
  let holdCeilingTimer = null;
  // «Готово» of a parked turn was already pushed; the run's end is not news again.
  let turnEndNotified = false;
  // A sender ended the hold before the CLI said idle (see releaseHeld): the
  // release that follows its idle is theirs in the journal.
  let holdEndedBySender = false;
  // The relay's handoff note may be written without asking only in its own turn.
  let relayNoteDir = options.autoRelayNoteDir || null;
  // The composer settings this process runs with. It cannot change them
  // between turns, so a follow-up message that names other ones is not
  // written into it (see acceptInput) — «план» typed after a full-access
  // message would otherwise edit files. The mode follows an approved plan:
  // the CLI itself goes to full access then, and the tab's mode chip mirrors it.
  const readSetting = (value) => (typeof value === 'string' ? value.trim() : '');
  const processSettings = {
    model: readSetting(options.model),
    effort: readSetting(options.effort),
    permissionMode: readSetting(options.permissionMode) || 'default',
  };
  // No mode named = «спрашивать»; no model or effort named = no wish of its own.
  const asksForOtherSettings = (payload) => {
    if ((readSetting(payload?.permissionMode) || 'default') !== processSettings.permissionMode) return true;
    const model = readSetting(payload?.model);
    if (model && model !== processSettings.model) return true;
    const effort = readSetting(payload?.effort);
    return Boolean(effort && effort !== processSettings.effort);
  };
  const journalFields = () => ({
    sessionId: options.appSessionId || capturedSessionId || sessionId || '',
    userId: ws?.userId ?? null,
  });
  const liveBackgroundTasks = () => runControls.backgroundTasks?.list() ?? [];
  const isHolding = () => Boolean(phaseTracker?.holding(liveBackgroundTasks()));
  const clearHoldCeiling = () => {
    if (holdCeilingTimer) clearTimeout(holdCeilingTimer);
    holdCeilingTimer = null;
  };
  // A journal line for the end of a hold — only when a hold is what ends.
  const journalHoldRelease = (reason) => {
    if (phaseTracker && phaseTracker.phase() !== 'running' && !inputReleased) {
      logChatEvent('hold_release', { ...journalFields(), reason });
    }
  };
  const publishPhase = (change) => {
    if (!change) return;
    logChatEvent('phase', { ...journalFields(), phase: change.phase, agents: change.background.agents, shells: change.background.shells });
    ws.send(createNormalizedMessage({ kind: 'run_phase', ...change, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    if (change.phase === 'running') {
      turnEndNotified = false;
      holdEndedBySender = false;
      return;
    }
    if (change.phase === 'parked' && !turnEndNotified) {
      // The answer is ready even though the background still works: «готово»
      // goes out now, like at an ordinary turn end (the chat status has just
      // been settled by this very frame).
      turnEndNotified = true;
      notifyRunStopped({
        userId: ws?.userId || null,
        provider: 'claude',
        sessionId: capturedSessionId || sessionId || null,
        sessionName: sessionSummary,
        stopReason: 'completed'
      });
    }
  };
  // «Фон: N»: full list on every change, `[]` once the process is gone.
  const publishBackgroundTasks = (tasks) => {
    ws.send(createNormalizedMessage({ kind: 'background_tasks', tasks, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
  };
  const resetBackgroundTasks = () => {
    if (runControls.backgroundTasks?.list().length > 0) publishBackgroundTasks([]);
    runControls.backgroundTasks = null;
  };
  // The turn is over once the input is released: whatever still runs in the
  // background can no longer be stopped from here, so the list goes away.
  const releaseHeldInput = releaseInput;
  releaseInput = () => {
    if (!inputReleased) resetBackgroundTasks();
    clearHoldCeiling();
    releaseHeldInput();
    // Wake the prompt generator if it waits for a follow-up message.
    followUps.wake?.();
  };
  // «Стоп»: the abort path closes the input through here.
  runControls.releaseInput = () => {
    journalHoldRelease('stop');
    releaseInput();
  };
  if (phaseTracker) {
    runControls.acceptInput = (payload) => {
      if (inputReleased || runState.finished || !phaseTracker.betweenTurns()) return false;
      if (asksForOtherSettings(payload)) {
        // Not for this process: the hold ends (once the CLI is idle), and the
        // sender starts an ordinary run with the message's own settings.
        runControls.releaseHeld?.();
        return false;
      }
      const next = buildUserMessage(String(payload?.command ?? ''), payload?.images, payload?.cwd ?? options.cwd)
        .catch((error) => {
          // A broken attachment must not lose the message: it goes as text.
          console.warn('[Claude SDK] Could not attach images to a follow-up message:', error?.message || error);
          return buildUserMessage(String(payload?.command ?? ''), [], options.cwd);
        });
      currentUserMessage = next;
      relayNoteDir = payload?.autoRelayNoteDir || null;
      clearHoldCeiling();
      followUps.items.push(next);
      // From here the agent is in a turn: a release armed for the idle that
      // preceded this message must not fire (see scheduleRelease).
      publishPhase(phaseTracker.acceptInput(liveBackgroundTasks()));
      followUps.wake?.();
      return true;
    };
    runControls.releaseHeld = () => {
      if (inputReleased || runState.finished || !phaseTracker.betweenTurns()) return false;
      // From here nothing holds this run: it ends like a run without the hold.
      phaseTracker.expire();
      if (!phaseTracker.idle()) {
        // Stdin is closed only under a CLI that itself said idle (closing it
        // under working helpers is not something a plain run would have done
        // either): the release follows that word, see the idle branch below.
        holdEndedBySender = true;
        return true;
      }
      journalHoldRelease('sender');
      releaseInput();
      return true;
    };
  }

  try {
    const resolvedModel = await providerModelsService.resolveResumeModel(
      'claude',
      sessionId,
      options.model,
    );
    const resolvedEffort = await providerModelsService.resolveResumeEffort(
      'claude',
      sessionId,
      options.effort,
      resolvedModel,
    );
    let effortModels = readClaudeModelsDefinition();
    try {
      effortModels = (await providerModelsService.getProviderModels('claude')).models;
    } catch (error) {
      console.warn('[Claude SDK] Unable to load provider models for effort validation:', error);
    }

    const sdkOptions = sdkOptionsForRun(options, ws, { model: resolvedModel, effort: resolvedEffort, effortModels });

    // The SDK's own cancellation handle: aborting it closes stdin, gives the
    // CLI a short grace window, then kills the process. Only used as the last
    // stage of the abort path (see abortClaudeSDKSession).
    sdkOptions.abortController = runAbortController;

    // Read here, in the server, so it would bypass the jail: a teammate's run
    // gets none of Dima's MCP servers (keys inside), only threads (above).
    const mcpServers = options.jail?.root || options.readOnly ? null : await loadMcpConfig(options.cwd);
    if (mcpServers) {
      // Pin the memory server so its tools stay in the prompt instead of being
      // deferred behind ToolSearch with the rest. Applied for every provider:
      // on Claude it un-defers memory; on Kimi it is a harmless no-op if the
      // gateway ignores alwaysLoad, and keeps memory reachable if it doesn't.
      const alwaysLoad = new Set(MCP_ALWAYS_LOAD_SERVERS);

      // Kimi sessions: pin an MCP server whose domain shows up in the message
      // (Kimi ignores ToolSearch, so deferred tools are unusable for it).
      // Sticky for the rest of that chat. See KIMI_MCP_PIN_RULES /
      // KIMI_PINNED_MCP_BY_SESSION.
      if (isKimiModel(resolvedModel || options.model)) {
        const sid = capturedSessionId || sessionId || null;
        const sticky = sid ? KIMI_PINNED_MCP_BY_SESSION.get(sid) : undefined;
        const text = command || '';
        for (const { server, re } of KIMI_MCP_PIN_RULES) {
          if (!mcpServers[server]) continue; // not configured — nothing to pin
          if (re.test(text) || (sticky && sticky.has(server))) {
            alwaysLoad.add(server);
            pinnedMcpThisRun.add(server);
            if (sid) {
              let set = KIMI_PINNED_MCP_BY_SESSION.get(sid);
              if (!set) KIMI_PINNED_MCP_BY_SESSION.set(sid, (set = new Set()));
              set.add(server);
            }
          }
        }
      }

      for (const [name, config] of Object.entries(mcpServers)) {
        if (config && typeof config === 'object' && alwaysLoad.has(name)) {
          mcpServers[name] = { ...config, alwaysLoad: true };
        }
      }
      sdkOptions.mcpServers = mcpServers;
    }

    // Streaming input keeps the SDK↔CLI control channel open for the whole
    // run (see buildPromptPayload). Built per query attempt because an async
    // generator cannot be replayed once consumed.
    currentUserMessage = await buildUserMessage(command, options.images, options.cwd);
    const createPrompt = () => {
      // A retry resends the current message itself — not a second time from the queue.
      followUps.items = followUps.items.filter((item) => item !== currentUserMessage);
      return buildPromptPayload(currentUserMessage, holdInputOpen, followUps);
    };

    sdkOptions.hooks = {
      Notification: [{
        matcher: '',
        hooks: [async (input) => {
          const message = typeof input?.message === 'string' ? input.message : 'Claude requires your attention.';
          emitNotification(createNotificationEvent({
            provider: 'claude',
            sessionId: capturedSessionId || sessionId || null,
            kind: 'action_required',
            code: 'agent.notification',
            meta: { message, sessionName: sessionSummary },
            severity: 'warning',
            requiresUserAction: true,
            dedupeKey: `claude:hook:notification:${capturedSessionId || sessionId || 'none'}:${message}`
          }));
          return {};
        }]
      }]
    };

    // Caveat: in 'auto' and 'bypassPermissions' modes the SDK resolves approval
    // at the permission-mode step and skips this callback, so interactive tools
    // (AskUserQuestion, ExitPlanMode) won't reach the UI — the classifier/bypass
    // auto-approves them and the model acts on a generated answer. Move these
    // tools to a PreToolUse hook (runs before the mode check) if we need them
    // to work in those modes.
    sdkOptions.canUseTool = async (toolName, input, context) => {
      if (options.readOnly) {
        return READ_ONLY_TOOLS.includes(toolName) && !touchesSecrets(input)
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: READ_ONLY_DENY_MESSAGE };
      }
      const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);

      if (!requiresInteraction) {
        if (sdkOptions.permissionMode === 'bypassPermissions') {
          return { behavior: 'allow', updatedInput: input };
        }

        const isDisallowed = (sdkOptions.disallowedTools || []).some(entry =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isDisallowed) {
          return { behavior: 'deny', message: 'Tool disallowed by settings' };
        }

        // Auto-relay handoff turn: its note in <project>/docs/handoff/ is written
        // without asking (default mode would otherwise stop it on approval).
        // Only that path and only Write/Edit; the gateway sets the folder.
        if (relayNoteDir && isRelayNoteWrite(toolName, input, relayNoteDir)) {
          return { behavior: 'allow', updatedInput: input };
        }

        const isAllowed = (sdkOptions.allowedTools || []).some(entry =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isAllowed) {
          return { behavior: 'allow', updatedInput: input };
        }
      }

      if (autoPlanApproves(options.permissionMode, toolName)) {
        return allowTool(toolName, input, { allow: true });
      }

      const requestId = createRequestId();
      // The "нужен ответ" push (with answer buttons) is sent by session-attention
      // for every engine when this request turns the session to waiting.
      ws.send(createNormalizedMessage({ kind: 'permission_request', requestId, toolName, input, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));

      const decision = await waitForToolApproval(requestId, {
        // Wait indefinitely for every permission prompt, not just interactive
        // tools. The idle-fallback loop below already treats a pending approval
        // as activity ("the user may take hours"), so a 5-min auto-deny here
        // silently rejected commands the user never got to see. 0 = wait forever.
        timeoutMs: 0,
        signal: context?.signal,
        metadata: {
          _sessionId: capturedSessionId || sessionId || null,
          _toolName: toolName,
          _input: input,
          _receivedAt: new Date(),
        },
        onCancel: (reason) => {
          ws.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
        }
      });
      if (!decision) {
        return { behavior: 'deny', message: 'Permission request timed out' };
      }

      if (decision.cancelled) {
        return { behavior: 'deny', message: 'Permission request cancelled' };
      }

      if (decision.allow) {
        return allowTool(toolName, input, decision);
      }

      return { behavior: 'deny', message: decision.message ?? 'User denied tool use' };
    };

    function allowTool(toolName, input, decision) {
      if (decision.rememberEntry && typeof decision.rememberEntry === 'string') {
        if (!sdkOptions.allowedTools.includes(decision.rememberEntry)) {
          sdkOptions.allowedTools.push(decision.rememberEntry);
        }
        if (Array.isArray(sdkOptions.disallowedTools)) {
          sdkOptions.disallowedTools = sdkOptions.disallowedTools.filter(entry => entry !== decision.rememberEntry);
        }
      }
      // Approving the plan must also drop the read-only mode for the rest of
      // this run — otherwise the CLI keeps refusing every edit the plan it
      // just got approved asks for. It goes to `bypassPermissions`, not
      // `default`: approving the plan is the consent, and stopping to ask on
      // every step of an approved plan defeats the point of writing one.
      // The UI mirrors this on its own mode chip (see ChatInterface).
      if (isExitPlanModeTool(toolName)) {
        // Mirror it on our own copy too: `sdkOptions` is per-run, and this is
        // what the fast path above reads. Without it the callback would keep
        // asking for the rest of the run if the CLI still routes through it.
        sdkOptions.permissionMode = 'bypassPermissions';
        processSettings.permissionMode = 'bypassPermissions';
        return {
          behavior: 'allow',
          updatedInput: decision.updatedInput ?? input,
          updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
        };
      }

      return { behavior: 'allow', updatedInput: decision.updatedInput ?? input };
    }

    let queryInstance;
    let anyMessageReceived = false;
    let spawnRaceAttempt = 0;
    let transientRetryAttempt = 0;

    while (true) {
      try {
        // A new CLI process starts with no background tasks.
        resetBackgroundTasks();
        runControls.backgroundTasks = createBackgroundTaskTracker();
        try {
          queryInstance = runQuery({
            prompt: createPrompt(),
            options: sdkOptions
          });
        } catch (hookError) {
          // Older/newer SDK versions may not accept hook shapes yet.
          // Keep notification behavior operational via runtime events even if hook registration fails.
          console.warn('Failed to initialize Claude query with hooks, retrying without hooks:', hookError?.message || hookError);
          delete sdkOptions.hooks;
          queryInstance = runQuery({
            prompt: createPrompt(),
            options: sdkOptions
          });
        }

        // Track the query instance for abort capability
        if (capturedSessionId) {
          addSession(capturedSessionId, queryInstance, ws, runControls);
        }

        // Safety net: if `session_state_changed: idle` never arrives, the
        // held-open input would keep this loop (and the run) alive forever.
        // After a completed turn, sustained silence with nothing waiting on the
        // user forces the release, letting the CLI exit and the loop end with a
        // normal `complete`. A pending permission prompt counts as activity —
        // the user may take hours, and the CLI deserves a fresh window after
        // they answer.
        let lastStreamActivityAt = Date.now();
        let turnResultSeen = false;
        let sawSessionStateEvent = false;
        // Tool-use ids streamed by the CLI that have not yet received a matching
        // tool_result. While this is non-empty the CLI is actively working on a
        // tool (or blocked on the user for an interactive one like
        // AskUserQuestion / ExitPlanMode, whose tool_result only arrives after
        // the user answers). Releasing the held-open input in that state closes
        // the CLI's stdin mid-tool and the pending permission response lands in
        // a dead channel — "Tool permission request failed: AbortError: Stream
        // closed". This is the authoritative activity signal and does not depend
        // on the racy pending-approval registration or timing guesses: it covers
        // both the interactive-tool idle race AND a long-running tool (e.g. a
        // Vercel CLI call hanging for minutes) that would otherwise trip the
        // silence-based idle fallback below.
        const outstandingToolUseIds = new Set();
        idleFallbackTimer = setInterval(() => {
          if (inputReleased || !turnResultSeen) return;
          if (isRunBusy({ openToolCalls: outstandingToolUseIds.size })) {
            lastStreamActivityAt = Date.now();
            return;
          }
          const sid = capturedSessionId || sessionId || null;
          if (sid && getPendingApprovalsForSession(sid).length > 0) {
            lastStreamActivityAt = Date.now();
            return;
          }
          // A held run is silent on purpose: its background works, the agent waits.
          if (isHolding()) {
            lastStreamActivityAt = Date.now();
            return;
          }
          const silentForMs = Date.now() - lastStreamActivityAt;
          const threshold = sawSessionStateEvent ? IDLE_FALLBACK_SILENCE_MS : IDLE_FALLBACK_NO_STATE_EVENTS_MS;
          if (silentForMs < threshold) return;
          console.warn(`[Claude SDK] No 'idle' event and no stream activity for ${Math.round(silentForMs / 1000)}s after the turn result — releasing held-open input (session: ${sid || 'NEW'})`);
          releaseInput();
        }, IDLE_FALLBACK_CHECK_INTERVAL_MS);

        // Releases the held-open input after the grace window, unless the
        // picture changed meanwhile: bail if input was already released, if
        // newer stream activity arrived after it was armed, if a tool call or
        // an approval is open, or if a hold began. `holdReason` names the end
        // of a hold in the journal (null = an ordinary turn end).
        const scheduleRelease = (holdReason) => {
          const armedAt = lastStreamActivityAt;
          setTimeout(() => {
            if (inputReleased) return;
            // A message accepted between turns started a turn: the idle this
            // release was armed for is history.
            if (phaseTracker && !phaseTracker.idle()) return;
            if (lastStreamActivityAt > armedAt) {
              // Something streamed, but the CLI is still idle with nothing to
              // hold for (a late task event): look again after another window.
              if (phaseTracker && phaseTracker.betweenTurns() && !isHolding()) scheduleRelease(holdReason);
              return;
            }
            if (isRunBusy({ openToolCalls: outstandingToolUseIds.size })) {
              lastStreamActivityAt = Date.now();
              return;
            }
            const sidNow = capturedSessionId || sessionId || null;
            if (sidNow && getPendingApprovalsForSession(sidNow).length > 0) {
              lastStreamActivityAt = Date.now();
              return;
            }
            if (isHolding()) return;
            if (holdReason) journalHoldRelease(holdReason);
            releaseInput();
          }, RELEASE_GRACE_MS);
        };

        // Process streaming messages
        console.log('Starting async generator loop for session:', capturedSessionId || 'NEW');
        for await (const message of queryInstance) {
          anyMessageReceived = true;
          lastStreamActivityAt = Date.now();
          if (message.type === 'result') {
            turnResultSeen = true;
          }

          // Track open tool calls: a tool_use block is outstanding until its
          // tool_result streams back. Shape-tolerant scan of the Anthropic
          // message payload (assistant → tool_use, user → tool_result). Used by
          // the release guards to keep stdin open while any tool is in flight.
          {
            const content = Array.isArray(message?.message?.content) ? message.message.content : null;
            if (content) {
              for (const block of content) {
                if (block?.type === 'tool_use' && block.id) {
                  outstandingToolUseIds.add(block.id);
                } else if (block?.type === 'tool_result' && block.tool_use_id) {
                  outstandingToolUseIds.delete(block.tool_use_id);
                }
              }
            }
          }

          // Authoritative turn-over signal: fires only after the result flushed
          // AND background agents drained. Releasing here lets the prompt
          // generator finish, so the SDK closes the CLI's stdin and the idle CLI
          // exits, ending this loop. Releasing any earlier (e.g. on `result`)
          // would kill the control channel while background-task turns can still
          // follow — the original AskUserQuestion "Stream closed" bug.
          if (message.type === 'system' && message.subtype === 'session_state_changed') {
            sawSessionStateEvent = true;
            if (message.state === 'idle') {
              // Interactive tools (AskUserQuestion, ExitPlanMode) make the CLI
              // emit `idle` WHILE a permission prompt is still pending in the
              // browser — the CLI has nothing to compute, it's blocked on the
              // user. Releasing input here would close the CLI's stdin and tear
              // down the stdio control channel, so when the user finally answers
              // the SDK writes the response into a dead channel and it fails with
              // "AbortError: Stream closed". Mirror the idle-fallback timer's
              // guard: defer the release while approvals are outstanding. Once
              // the user answers, a later idle (or the fallback timer) releases.
              const sid = capturedSessionId || sessionId || null;
              if (isRunBusy({ openToolCalls: outstandingToolUseIds.size })) {
                // A tool is still in flight (interactive tool blocked on the
                // user, or a long tool call). The CLI can emit `idle` here
                // because it has nothing to compute while waiting — do not
                // release; the tool_result (or the next idle) will clear it.
                lastStreamActivityAt = Date.now();
              } else if (sid && getPendingApprovalsForSession(sid).length > 0) {
                lastStreamActivityAt = Date.now();
              } else if (isHolding()) {
                // «Фон доживает до конца»: background work is alive and the
                // ceiling has not passed — stdin stays open, so the CLI can
                // start a turn by itself when the background reports, and a
                // message from the user goes straight into this process.
              } else {
                // No approval is pending RIGHT NOW — but the control request
                // may still be in flight behind this idle event (see
                // RELEASE_GRACE_MS). Defer the release and re-check at fire
                // time.
                scheduleRelease(holdEndedBySender ? 'sender' : liveBackgroundTasks().length > 0 ? 'ceiling' : 'background_done');
              }
            }
          }

          // Capture session ID from first message
          if (message.session_id && !capturedSessionId) {

            capturedSessionId = message.session_id;
            addSession(capturedSessionId, queryInstance, ws, runControls);
            // New chat pinned MCPs before its id existed — record them now so
            // follow-up turns in this chat stay pinned (Kimi MCP stickiness).
            if (pinnedMcpThisRun.size) {
              let set = KIMI_PINNED_MCP_BY_SESSION.get(capturedSessionId);
              if (!set) KIMI_PINNED_MCP_BY_SESSION.set(capturedSessionId, (set = new Set()));
              for (const server of pinnedMcpThisRun) set.add(server);
            }

            // Set session ID on writer
            if (ws.setSessionId && typeof ws.setSessionId === 'function') {
              ws.setSessionId(capturedSessionId);
            }

            // Send session-created event only once for new sessions
            if (!sessionId && !sessionCreatedSent) {
              sessionCreatedSent = true;
              ws.send(createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'claude' }));
            }
          } else {
            // session_id already captured
          }

          // Transform and normalize message via adapter
          const transformedMessage = transformMessage(message);
          const sid = capturedSessionId || sessionId || null;

          // Use adapter to normalize SDK events into NormalizedMessage[]
          const normalized = sessionsService.normalizeMessage('claude', transformedMessage, sid);
          // «Время размышления»: Claude's thinking text is empty (signature
          // only), so the adapter shows nothing — mark the moment anyway,
          // before the line's other events (the registry times the interval).
          if (carriesUnshownThinking(message, normalized)) {
            ws.send(createNormalizedMessage({ kind: 'thinking', content: '', sessionId: sid, provider: 'claude',
              ...(transformedMessage.parentToolUseId ? { parentToolUseId: transformedMessage.parentToolUseId } : {}) }));
          }
          for (const msg of normalized) {
            // Preserve parentToolUseId from SDK wrapper for subagent tool grouping
            if (transformedMessage.parentToolUseId && !msg.parentToolUseId) {
              msg.parentToolUseId = transformedMessage.parentToolUseId;
            }
            ws.send(msg);
          }

          const backgroundTasks = runControls.backgroundTasks?.apply(message);
          if (backgroundTasks) {
            publishBackgroundTasks(backgroundTasks);
          }

          // «Фон доживает до конца»: after the message's own events, so the
          // phase follows the turn's last words.
          if (phaseTracker && !inputReleased) {
            const wasHolding = phaseTracker.phase() !== 'running' && phaseTracker.betweenTurns();
            publishPhase(phaseTracker.apply(message, liveBackgroundTasks()));
            if (message.type === 'result') {
              // One ceiling per turn end. Past it the run is an ordinary one:
              // released as soon as the CLI is (or already was) idle.
              clearHoldCeiling();
              holdCeilingTimer = setTimeout(() => {
                holdCeilingTimer = null;
                if (inputReleased || !phaseTracker.betweenTurns()) return;
                phaseTracker.expire();
                if (phaseTracker.idle()) scheduleRelease('ceiling');
              }, holdMs);
              holdCeilingTimer.unref?.();
            } else if (!phaseTracker.betweenTurns()) {
              clearHoldCeiling();
            } else if (wasHolding && backgroundTasks && phaseTracker.idle() && !isHolding()) {
              // The background is gone and no turn followed (yet): the grace
              // window gives the CLI's own «task finished» turn time to start.
              scheduleRelease('background_done');
            }
          }

          // Bill the run. The meter reads the *raw* usage fields rather than the
          // blended `tokenBudget.inputTokens` below, because cache reads bill at
          // 0.1x and cache writes at 1.25x/2x — charging the blended number as
          // fresh input overstates the cost by roughly 10x. Owned by the caller
          // (chat socket / unattended runner), which writes the audit row.
          options.meter?.addMessage(message);

          // Extract and send token budget updates from assistant/result usage payloads
          const tokenBudgetData = extractTokenBudget(message);
          if (tokenBudgetData) {
            ws.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: tokenBudgetData, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
          }
        }
        break;
      } catch (runError) {
        const isSpawnRace = CLI_SPAWN_RACE_PATTERN.test(runError?.message || '');
        if (idleFallbackTimer) {
          clearInterval(idleFallbackTimer);
          idleFallbackTimer = null;
        }
        if (isSpawnRace && !anyMessageReceived && spawnRaceAttempt < 1) {
          spawnRaceAttempt += 1;
          console.warn(`[Claude SDK] CLI binary mid-update, retrying spawn in ${CLI_SPAWN_RACE_RETRY_DELAY_MS}ms:`, runError.message);
          await sleep(CLI_SPAWN_RACE_RETRY_DELAY_MS);
          continue;
        }

        // Anthropic wobbled (529 overloaded, 5xx, dropped connection): resend
        // the turn instead of ending the run with an error the user can only
        // answer by re-sending it themselves.
        const sid = capturedSessionId || sessionId || null;
        const retryDelayMs = TRANSIENT_RETRY_DELAYS_MS[transientRetryAttempt];
        // Between turns there is no turn to resend: a held process that died
        // is reported as it is.
        if (retryDelayMs === undefined
          || !isTransientRunFailure(runError?.message)
          || (sid && abortedSessionIds.has(sid))
          || phaseTracker?.betweenTurns()) {
          throw runError;
        }
        transientRetryAttempt += 1;

        const waitSeconds = Math.round(retryDelayMs / 1000);
        console.warn(`[Claude SDK] Transient failure — resuming the run in ${waitSeconds}s (attempt ${transientRetryAttempt}/${TRANSIENT_RETRY_DELAYS_MS.length}, session: ${sid || 'NEW'}):`, runError?.message);
        ws.send(createNormalizedMessage({
          kind: 'text',
          role: 'assistant',
          content: `⏳ Серверы Anthropic перегружены — повторяю запрос сам через ${waitSeconds} с (попытка ${transientRetryAttempt} из ${TRANSIENT_RETRY_DELAYS_MS.length}). Делать ничего не надо.`,
          sessionId: sid,
          provider: 'claude'
        }));

        // Resume rather than start over: a brand-new chat got its session id
        // mid-run, and the retry must land in that same chat, keeping whatever
        // the agent already managed to do.
        if (capturedSessionId) {
          sdkOptions.resume = capturedSessionId;
        }

        // The dead query instance can no longer be interrupted, so "Stop" in the
        // UI would quietly do nothing for the whole pause. Stand in for it: the
        // stub cancels the wait, then the abort path finishes the run normally.
        let cancelWait = () => {};
        if (sid) {
          addSession(sid, { interrupt: async () => cancelWait() }, ws, runControls);
        }
        await new Promise(resolve => {
          const timer = setTimeout(resolve, retryDelayMs);
          cancelWait = () => { clearTimeout(timer); resolve(); };
        });
        if (sid && abortedSessionIds.has(sid)) {
          throw runError;
        }
      }
    }

    // Clean up session on completion
    resetBackgroundTasks();
    if (capturedSessionId) {
      removeSession(capturedSessionId);
    }

    // Send the terminal completion event — skipped for aborted runs, whose
    // terminal `complete` (aborted: true) was already sent by abort-session.
    const wasAborted = capturedSessionId ? abortedSessionIds.delete(capturedSessionId) : false;
    if (!wasAborted) {
      ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
    }
    // A parked turn already said «готово» when its answer was ready.
    if (wasAborted || !turnEndNotified) {
      notifyRunStopped({
        userId: ws?.userId || null,
        provider: 'claude',
        sessionId: capturedSessionId || sessionId || null,
        sessionName: sessionSummary,
        stopReason: wasAborted ? 'aborted' : 'completed'
      });
    }
    // Persist how this run ended so history reload can show it even if the
    // client was disconnected when the terminal event fired.
    recordRunOutcome(capturedSessionId || sessionId || null, {
      status: wasAborted ? 'aborted' : 'completed'
    });
    // Complete

  } catch (error) {
    console.error('SDK query error:', error);

    // Clean up session on error
    resetBackgroundTasks();
    if (capturedSessionId) {
      removeSession(capturedSessionId);
    }

    const wasAborted = capturedSessionId ? abortedSessionIds.delete(capturedSessionId) : false;
    if (wasAborted) {
      // The abort already produced the terminal complete; a generator throw
      // caused by interrupt() is expected noise, not a user-facing error.
      recordRunOutcome(capturedSessionId || sessionId || null, { status: 'aborted' });
      return;
    }

    // Check if Claude CLI is installed for a clearer error message
    const installed = await providerAuthService.isProviderInstalled('claude');
    // The raw SDK message (e.g. "[ede_diagnostic] result_type=user
    // stop_reason=tool_use") is meaningless to the user. Humanize it to the
    // same clear notice the history reader shows, so a mid-turn interruption
    // always ends with a readable reason instead of a silent stop.
    const errorContent = !installed
      ? 'Claude Code is not installed. Please install it first: https://docs.anthropic.com/en/docs/claude-code'
      : buildRunInterruptedNotice(error?.message || String(error));

    // Send error to WebSocket, then the terminal complete
    ws.send(createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 1 }));
    notifyRunFailed({
      userId: ws?.userId || null,
      provider: 'claude',
      sessionId: capturedSessionId || sessionId || null,
      sessionName: sessionSummary,
      error
    });
    // Persist the RAW failure reason (the history reader humanizes it on
    // reload via buildRunInterruptedNotice; storing the already-humanized text
    // would double-wrap it).
    recordRunOutcome(capturedSessionId || sessionId || null, {
      status: 'failed',
      reason: !installed ? errorContent : (error?.message || String(error))
    });
  } finally {
    // Tells a scheduled hard kill that this run is already over (see
    // abortClaudeSDKSession) — the CLI must not be shot down after it exited.
    runState.finished = true;
    if (idleFallbackTimer) {
      clearInterval(idleFallbackTimer);
    }
    clearHoldCeiling();
    releaseInput();
  }
}

/**
 * Aborts an active SDK session — for real, not just by asking.
 *
 * Three stages, cheapest first:
 *  1. `interrupt()` — the clean stop. The CLI closes the turn itself and the
 *     on-disk transcript stays resumable (see abortAllActiveClaudeSDKSessions
 *     for what a hard kill costs when skipped). Bounded by a timeout: a wedged
 *     control channel must not make Stop hang.
 *  2. release the held-open stdin, so an interrupted CLI can exit instead of
 *     idling with the control channel open.
 *  3. kill the process, if the run is still alive a moment later. Stage 1 is
 *     advisory and silently no-ops often enough (model mid-block, dead control
 *     channel) that without this "Stop" would keep spending tokens and editing
 *     files behind a chat that already looks stopped.
 *
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if the session was found and cancellation started
 */
async function abortClaudeSDKSession(sessionId) {
  const session = getSession(sessionId);

  if (!session) {
    console.log(`Session ${sessionId} not found`);
    return false;
  }

  console.log(`Aborting SDK session: ${sessionId}`);

  // Mark before interrupting so the run loop knows not to emit its own
  // terminal complete (the abort handler sends the aborted one).
  abortedSessionIds.add(sessionId);
  session.status = 'aborted';
  removeSession(sessionId);

  try {
    await Promise.race([
      session.instance.interrupt(),
      sleep(ABORT_INTERRUPT_TIMEOUT_MS)
    ]);
  } catch (error) {
    // Expected when the query already died (e.g. "Query closed before response
    // received"); the stages below still apply.
    console.warn(`Interrupt failed for session ${sessionId}:`, error?.message || error);
  }

  try {
    session.releaseInput?.();
  } catch (error) {
    console.warn(`Releasing input failed for session ${sessionId}:`, error?.message || error);
  }

  const { abortController, runState } = session;
  if (abortController && runState) {
    const hardKillTimer = setTimeout(() => {
      if (runState.finished || abortController.signal.aborted) {
        return;
      }
      console.warn(`[Claude SDK] Interrupt did not end the run — killing the CLI process (session: ${sessionId})`);
      abortController.abort();
    }, ABORT_HARD_KILL_DELAY_MS);
    // Never keep the process alive just to shoot down a run.
    hardKillTimer.unref?.();
  }

  return true;
}

/**
 * Whether the run still needs the CLI's stdin (the held-open prompt input)
 * after `idle`: only while a tool call is open (its permission answer travels
 * over it). Background tasks do NOT make a run busy — a `tail -f` or a dev
 * server would keep the chat «working» forever and block the next message.
 * A chat a person started is kept for its background another way («Фон
 * доживает до конца», `holdBackground`): the process stays, with a ceiling,
 * while the chat is told the turn is over and takes the next message at once.
 * Without that option «Стоп» on a background task works while the turn runs;
 * once the turn has ended the task is no longer controllable from Neo3 (see
 * stopClaudeTask).
 * @param {{openToolCalls?: number, backgroundTasks?: {list(): unknown[]}|null}} state
 * @returns {boolean}
 */
function isRunBusy({ openToolCalls = 0 } = {}) {
  return openToolCalls > 0;
}

// stopTask is a control request over the CLI's stdin; a closed channel can
// leave it hanging, and the button must answer either way.
const STOP_TASK_TIMEOUT_MS = 5_000;

/**
 * Stops one background task (background Bash, monitor, subagent) of a live
 * run — only it, the turn goes on. Reasons when it cannot:
 * - `turn_ended`: the turn is over (stdin released or the CLI gone), the task
 *   is no longer controllable from Neo3;
 * - `not_running`: the turn runs, but the task list says the task is gone;
 * - `failed`: the stop request itself failed.
 * @param {string} sessionId - Provider-native (Claude) session id
 * @param {string} taskId - Task id from the `background_tasks` list
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function stopClaudeTask(sessionId, taskId) {
  const session = getSession(sessionId);
  const turnEnded = () => !session
    || session.runState?.finished
    || typeof session.instance?.stopTask !== 'function'
    || session.isInputReleased?.() === true;
  if (turnEnded()) {
    return { ok: false, reason: 'turn_ended' };
  }
  if (!session.backgroundTasks?.has(taskId)) {
    return { ok: false, reason: 'not_running' };
  }

  let timer;
  let outcome;
  try {
    outcome = await Promise.race([
      session.instance.stopTask(taskId).then(() => 'stopped'),
      new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), STOP_TASK_TIMEOUT_MS); }),
    ]);
  } catch (error) {
    console.warn(`[Claude SDK] stopTask(${taskId}) failed for session ${sessionId}:`, error?.message || error);
    outcome = 'error';
  } finally {
    clearTimeout(timer);
  }
  if (outcome === 'stopped') {
    return { ok: true };
  }
  if (turnEnded()) {
    return { ok: false, reason: 'turn_ended' };
  }
  // "Уже не идёт" only when the task list confirms it is gone; anything else
  // (timeout, a broken control channel) is a failed stop.
  return session.backgroundTasks?.has(taskId) ? { ok: false, reason: 'failed' } : { ok: false, reason: 'not_running' };
}

/**
 * «Фон доживает до конца»: hands a user message to the live CLI process of a
 * run that is between turns (the main agent's `result` came, no turn has
 * started since) and still holds its input. The message goes into the held
 * prompt generator, the pending release is cancelled and the CLI starts a new
 * turn at once — the background keeps working.
 *
 * `false` = not taken, nothing was written: the run is mid-turn (a message
 * glued into a running turn overrides its task), its input is already
 * released (the process is on its way out — start a new run instead), it did
 * not ask for the hold, or there is no such run. Also when the message names
 * a permission mode, model or effort other than the ones the process runs
 * with (no mode named = `default`): the process cannot change them, so the
 * hold is ended instead (as `releaseHeldClaudeRun` does) and the message
 * belongs to an ordinary new run.
 *
 * @param {string} sessionId - Provider-native (Claude) session id
 * @param {{command: string, images?: Array, cwd?: string, autoRelayNoteDir?: string|null, model?: string, effort?: string, permissionMode?: string}} promptPayload
 * @returns {boolean}
 */
function sendToHeldClaudeRun(sessionId, promptPayload) {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active' || typeof session.acceptInput !== 'function') {
    return false;
  }
  try {
    return session.acceptInput(promptPayload) === true;
  } catch (error) {
    console.warn(`[Claude SDK] Could not hand a message to the held run (session: ${sessionId}):`, error?.message || error);
    return false;
  }
}

/**
 * Ends the hold of a run that is between turns — for a sender whose message
 * cannot go into this process (another user's sandbox, other engine
 * settings). The run then completes as a run without the hold would have:
 * at once when the CLI is idle, else as soon as it says so. `false` = nothing
 * to end (mid-turn, already released, not held).
 * @param {string} sessionId - Provider-native (Claude) session id
 * @returns {boolean}
 */
function releaseHeldClaudeRun(sessionId) {
  const session = getSession(sessionId);
  if (!session || typeof session.releaseHeld !== 'function') {
    return false;
  }
  try {
    return session.releaseHeld() === true;
  } catch {
    return false;
  }
}

/**
 * Current background tasks of a live run (for `chat.subscribe`), `[]` when
 * the session has no CLI process.
 * @param {string} sessionId - Provider-native (Claude) session id
 * @returns {Array<object>}
 */
function getClaudeBackgroundTasks(sessionId) {
  return getSession(sessionId)?.backgroundTasks?.list() ?? [];
}

/**
 * Gracefully interrupts every active SDK session before the process exits.
 *
 * Root cause of the recurring `[ede_diagnostic] ... stop_reason=tool_use`
 * failures: a server restart (deploy, crash, watchdog) used to call
 * `process.exit()` directly, killing every child CLI process mid-turn with no
 * chance to run `interrupt()`. `interrupt()` is an RPC to the CLI
 * (`subtype: 'interrupt'`) that lets it append a synthetic tool_result and
 * close the turn cleanly; skipping it leaves the on-disk session transcript
 * with a dangling `tool_use` and no matching `tool_result`. Every future
 * resume of that exact session then fails instantly, because the CLI can't
 * validate the broken transcript — hence the same error "repeating" across
 * unrelated turns. Calling this from the shutdown handler, before
 * `process.exit()`, fixes the transcript at the source instead of just
 * humanizing the resulting error.
 * @param {number} timeoutMs - Upper bound so a stuck CLI can't block shutdown
 * @returns {Promise<void>}
 */
async function abortAllActiveClaudeSDKSessions(timeoutMs = 5000) {
  const sessionIds = getAllSessions();
  if (sessionIds.length === 0) {
    return;
  }
  console.log(`[Claude SDK] Gracefully interrupting ${sessionIds.length} active session(s) before shutdown`);
  await Promise.race([
    Promise.allSettled(sessionIds.map((id) => abortClaudeSDKSession(id))),
    new Promise((resolve) => setTimeout(resolve, timeoutMs))
  ]);
}

/**
 * Checks if an SDK session is currently active
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session is active
 */
function isClaudeSDKSessionActive(sessionId) {
  const session = getSession(sessionId);
  return session && session.status === 'active';
}

/**
 * Gets all active SDK session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getActiveClaudeSDKSessions() {
  return getAllSessions();
}

/**
 * Get pending tool approvals for a specific session.
 * @param {string} sessionId - The session ID
 * @returns {Array} Array of pending permission request objects
 */
function getPendingApprovalsForSession(sessionId) {
  const pending = [];
  for (const [requestId, resolver] of pendingToolApprovals.entries()) {
    if (resolver._sessionId === sessionId) {
      pending.push({
        requestId,
        toolName: resolver._toolName || 'UnknownTool',
        input: resolver._input,
        context: resolver._context,
        sessionId,
        receivedAt: resolver._receivedAt || new Date(),
      });
    }
  }
  return pending;
}

/**
 * One pending tool approval by its request id (answer routing and access
 * checks when the session status registry does not know the request).
 * @param {string} requestId
 * @returns {{requestId: string, sessionId: string|null, toolName: string, input: unknown}|null}
 */
function getPendingApprovalById(requestId) {
  const resolver = pendingToolApprovals.get(requestId);
  if (!resolver) return null;
  return {
    requestId,
    sessionId: resolver._sessionId || null,
    toolName: resolver._toolName || 'UnknownTool',
    input: resolver._input,
  };
}

/**
 * Reconnect a session's WebSocketWriter to a new raw WebSocket.
 * Called when client reconnects (e.g. page refresh) while SDK is still running.
 * @param {string} sessionId - The session ID
 * @param {Object} newRawWs - The new raw WebSocket connection
 * @returns {boolean} True if writer was successfully reconnected
 */
function reconnectSessionWriter(sessionId, newRawWs) {
  const session = getSession(sessionId);
  if (!session?.writer?.updateWebSocket) return false;
  session.writer.updateWebSocket(newRawWs);
  console.log(`[RECONNECT] Writer swapped for session ${sessionId}`);
  return true;
}

// Export public API
export {
  matchesToolPermission,
  mapCliOptionsToSDK,
  autoPlanApproves,
  sdkOptionsForRun,
  queryClaudeSDK,
  abortClaudeSDKSession,
  stopClaudeTask,
  getClaudeBackgroundTasks,
  sendToHeldClaudeRun,
  releaseHeldClaudeRun,
  isRunBusy,
  abortAllActiveClaudeSDKSessions,
  isClaudeSDKSessionActive,
  getActiveClaudeSDKSessions,
  resolveToolApproval,
  getPendingApprovalsForSession,
  getPendingApprovalById,
  reconnectSessionWriter,
  loadMcpConfig
};

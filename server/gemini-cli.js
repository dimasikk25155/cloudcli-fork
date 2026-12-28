import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import crossSpawn from 'cross-spawn';

import { sessionsDb } from './modules/database/index.js';
import {
  carriesUnshownThinking,
  extractGeminiErrorText,
  formatGeminiErrorMessage,
  providerAuthService,
  providerModelsService,
  sessionsService,
} from './modules/providers/index.js';
import { notifyRunFailed, notifyRunStopped } from './services/notification-orchestrator.js';
import {
  isOpusOrchestratorPreset,
  resolveOpusOrchestratorLaunch,
} from './shared/gemini-orchestrator-presets.js';
import {
  appendImagesInputTag,
  isAllowedImageSourcePath,
  normalizeImageDescriptors,
  resolveImageAbsolutePath,
} from './shared/image-attachments.js';
import { threadsMcpCommand } from './modules/threads/index.js';
import { withNeo3SessionMarker } from './shared/neo3-session.js';
import { threadsEnvOf, withThreadsEnv } from './shared/threads-env.js';
import {
  claudeProjectsKey,
  jailCommand,
  jailInstruction,
  prepareGeminiHome,
  resolveGeminiJailHomeForConversation,
} from './shared/user-jail.js';
import {
  createCompleteMessage,
  createNormalizedMessage,
  flattenPromptForWindowsShell,
  resolveGeminiCliPath,
} from './shared/utils.js';
import { workModeInstruction } from './shared/work-mode.js';

// cross-spawn resolves .cmd shims/PATHEXT on Windows and delegates to
// child_process.spawn everywhere else.
const spawnFunction = crossSpawn;

const activeGeminiProcesses = new Map();

const GEMINI_INSTALL_HINT = 'Antigravity CLI is not installed. Install it: curl -fsSL https://antigravity.google/cli/install.sh | bash';
const DEFAULT_AGY_PROXY_URL = 'http://127.0.0.1:12809';
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,100.64.0.0/10,*.ts.net,.ts.net';
const DEFAULT_PROXY_WAIT_MS = 12_000;
const PROXY_POLL_INTERVAL_MS = 500;
const DEFAULT_MAX_GEMINI_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAYS_MS = [2000, 4000, 7000, 10000];
const GEMINI_RECOVERY_PROMPT = 'Соединение оборвалось посреди выполнения задачи. Продолжи ровно с того места, где остановился: не повторяй уже сделанные шаги и доведи задачу до полного, законченного ответа.';

const PERMANENT_GEMINI_ERROR_RE = /not logged in|login required|unauthenticated|invalid_grant|unauthorized|permission denied|user location is not supported|unknown flag|invalid argument|invalid model selection|model not found|not installed|command not found|content safety|safety filter|failed_precondition|\b401\b|\b403\b|\b400\b/i;
const TRANSIENT_GEMINI_ERROR_RE = /\bEOF\b|unexpected EOF|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|connection reset|broken pipe|tls handshake|i\/o timeout|proxyconnect|dial tcp|context deadline exceeded|eligibility check failed|stream terminated|client connection lost|server closed|http\/2|unavailable|deadline_exceeded|resource_exhausted|\b429\b|\b500\b|\b502\b|\b503\b|\b504\b|internal error|temporarily unavailable|overloaded|try again|network error|socket hang up/i;

/**
 * Decides whether a failed `agy` run was caused by a transient network, proxy,
 * or upstream blip (safe to retry/recover automatically) versus a permanent
 * auth, CLI, or configuration failure.
 */
export function isTransientGeminiFailure({ code = 1, stderr = '', resultError = '' } = {}) {
  if (code === 127) {
    return false;
  }
  const combined = `${stderr || ''}\n${resultError || ''}`.trim();
  if (PERMANENT_GEMINI_ERROR_RE.test(combined)) {
    return false;
  }
  if (TRANSIENT_GEMINI_ERROR_RE.test(combined)) {
    return true;
  }
  // An abrupt non-zero exit with no diagnostic text is typically a killed/EOF stream.
  return code !== 0 && combined.length === 0;
}

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Maps a CloudCLI permission mode onto Antigravity CLI flags.
 *
 * Headless `agy -p` cannot prompt on a TTY: `--mode accept-edits` auto-denies
 * every `run_command` and MCP call (`jetski: no output produced`). `plan` stays
 * read-only (`--mode plan`), while `default` and `bypassPermissions` pass
 * `--dangerously-skip-permissions` and rely on `~/.gemini/config/hooks.json`
 * (`protect-core-dirs.py`, `delete-guard.py`, and MCP deny rules) for safety.
 */
export function resolveAgyPermissionArgs(permissionMode) {
  if (permissionMode === 'plan') {
    return ['--mode', 'plan'];
  }
  return ['--dangerously-skip-permissions'];
}

const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const AGY_FAMILY_WITH_EFFORT = /^(gemini-(?:4-(?:hydrogen|neon|carbon)|helium)|claude-(?:opus|sonnet)-\d+(?:-\d+)*)(?:-(low|medium|high|xhigh))?$/;

/**
 * Resolves `--model`, `--effort`, and optional `--settings` for Antigravity CLI.
 *
 * Omitted models default to `gemini-4-neon` at `high`. Both `gemini-4-neon`
 * and `gemini-4-hydrogen` default to `high` when the composer chip is `default`.
 * Virtual Opus Orchestrator presets (`gemini-pro-orchestrator-opus-*`) map onto
 * `gemini-pro-orchestrator` plus `--settings` overriding `orchestrator.planner`
 * and `orchestrator.executor` (standalone `--effort` is omitted because `agy`
 * does not accept `--effort` on Orchestrator).
 * Any known effort-suffixed family id (`gemini-4-neon-medium`, `claude-opus-5-5-high`, …)
 * collapses to its stem and preserves its suffix unless the effort chip chose
 * another level. Other model ids (`gemini-pro-orchestrator*`, custom ids) pass
 * through untouched and only receive `--effort` when explicitly chosen.
 */
export function resolveAgyLaunch(model, effort, catalogOptions = undefined) {
  const raw = typeof model === 'string' ? model.trim() : '';
  const opusOrchestrator = resolveOpusOrchestratorLaunch(raw, effort, catalogOptions);
  if (opusOrchestrator) {
    return {
      model: opusOrchestrator.model,
      effort: null,
      settings: opusOrchestrator.settings,
    };
  }

  const familyMatch = AGY_FAMILY_WITH_EFFORT.exec(raw);
  const stem = familyMatch?.[1] || '';
  const suffixEffort = familyMatch?.[2] || '';
  const requested = typeof effort === 'string' ? effort.trim() : '';
  const explicit = AGY_EFFORTS.includes(requested) ? requested : '';

  if (!raw) {
    return {
      model: 'gemini-4-neon',
      effort: explicit || 'high',
      settings: null,
    };
  }
  if (stem === 'gemini-4-neon' || stem === 'gemini-4-hydrogen' || stem === 'gemini-helium') {
    return {
      model: stem,
      effort: explicit || suffixEffort || 'high',
      settings: null,
    };
  }
  if (stem) {
    return {
      model: stem,
      effort: explicit || suffixEffort || null,
      settings: null,
    };
  }
  return { model: raw, effort: explicit || null, settings: null };
}

/**
 * Argv for one headless Antigravity turn. The conversation id comes back on the init event.
 * @param {{ prompt: string, model?: string | null, effort?: string | null, permissionMode?: string | null, conversationId?: string | null, catalogOptions?: ReadonlyArray<any> }} input
 */
export function buildAgyArgs({ prompt, model, effort, permissionMode, conversationId, catalogOptions }) {
  const launch = resolveAgyLaunch(model, effort, catalogOptions);
  const args = [
    '-p', prompt,
    '--output-format', 'stream-json',
    ...resolveAgyPermissionArgs(permissionMode),
  ];
  if (launch.model) {
    args.push('--model', launch.model);
  }
  if (launch.effort) {
    args.push('--effort', launch.effort);
  }
  if (launch.settings) {
    args.push('--settings', JSON.stringify(launch.settings));
  }
  if (conversationId) {
    args.push('--conversation', conversationId);
  }
  return args;
}

function isLocalPortOpen(host, port, timeoutMs = 250) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function hasLocalTunnelInstalled(baseEnv = process.env) {
  const home = baseEnv.HOME || os.homedir();
  if (!home) return false;
  try {
    return fs.existsSync(path.join(home, '.local', 'share', 'neo3-agent-proxy', 'tunnel.sh'));
  } catch {
    return false;
  }
}

async function waitForLocalPort(host, port, waitMs, signal) {
  if (await isLocalPortOpen(host, port)) {
    return true;
  }
  if (!waitMs || waitMs <= 0) {
    return false;
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && !signal?.aborted) {
    await sleepAbortable(Math.min(PROXY_POLL_INTERVAL_MS, Math.max(50, deadline - Date.now())), signal);
    if (signal?.aborted) return false;
    if (await isLocalPortOpen(host, port)) {
      return true;
    }
  }
  return false;
}

/**
 * Routes `agy` through the local AI bridge (`127.0.0.1:12809` -> NL exit) when
 * available, preventing geo-blocks (`User location is not supported`) and
 * unstable direct VPN drops while keeping localhost/Tailscale MCPs direct.
 *
 * When the local proxy tunnel is installed/configured and momentarily closed
 * (e.g. during a 4h SSH reconnect), waits briefly for the port to come back
 * instead of falling back to a geo-blocked direct connection.
 */
export async function resolveAgyProxyEnv(baseEnv = process.env, opts = {}) {
  const configured = (baseEnv.NEO3_AGENT_PROXY_URL || '').trim();
  if (configured.toLowerCase() === 'off') {
    return {};
  }
  if (baseEnv.HTTPS_PROXY || baseEnv.https_proxy) {
    return {};
  }
  const candidate = configured || DEFAULT_AGY_PROXY_URL;
  try {
    const parsed = new URL(candidate);
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    const host = parsed.hostname || '127.0.0.1';
    if (host === '127.0.0.1' || host === 'localhost') {
      const defaultWait = (configured || hasLocalTunnelInstalled(baseEnv)) ? DEFAULT_PROXY_WAIT_MS : 0;
      const waitMs = typeof opts.waitMs === 'number' ? opts.waitMs : defaultWait;
      const open = await waitForLocalPort(host, port, waitMs, opts.signal);
      if (!open) {
        return {};
      }
    }
  } catch {
    return {};
  }
  const noProxy = baseEnv.NO_PROXY || baseEnv.no_proxy || DEFAULT_NO_PROXY;
  return {
    HTTPS_PROXY: candidate,
    HTTP_PROXY: candidate,
    https_proxy: candidate,
    http_proxy: candidate,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}

/**
 * Builds the environment for one `agy` subprocess, wiring Neo3 markers, threads,
 * project Claude memory path, workMode, senderNote, and optional isolated HOME.
 * @param {Record<string, string | undefined>} baseEnv
 * @param {Record<string, any>} [options]
 * @param {Record<string, string | undefined>} [proxyEnv]
 * @param {string | null} [geminiHomeOverride]
 */
export function buildAgyProcessEnv(baseEnv, options = {}, proxyEnv = {}, geminiHomeOverride = null) {
  const realHome = baseEnv.HOME || os.homedir();
  const env = withThreadsEnv(withNeo3SessionMarker({
    ...baseEnv,
    ...proxyEnv,
  }), options);

  delete env.NEO3_WORK_MODE_TEXT;
  delete env.NEO3_SENDER_NOTE;
  delete env.NEO3_JAIL_ROOT;
  delete env.NEO3_CLAUDE_PROJECT_MEMORY_DIR;

  if (geminiHomeOverride) {
    env.HOME = geminiHomeOverride;
    delete env.GEMINI_HOME;
    if (options.jail?.root) {
      env.NEO3_JAIL_ROOT = options.jail.root;
    }
  }

  const rawProjectRoot = options.jail?.root || options.cwd || options.projectPath || null;
  if (rawProjectRoot && realHome) {
    let resolvedRoot = rawProjectRoot;
    try {
      resolvedRoot = fs.realpathSync(rawProjectRoot);
    } catch {
      // Keep the raw path when running against synthetic test paths.
    }
    env.NEO3_CLAUDE_PROJECT_MEMORY_DIR = path.join(
      realHome,
      '.claude',
      'projects',
      claudeProjectsKey(resolvedRoot),
      'memory',
    );
  }

  const workModeText = workModeInstruction(options.workMode, options.permissionMode, 'codex');
  if (workModeText) {
    env.NEO3_WORK_MODE_TEXT = workModeText;
  }

  const senderParts = [
    options.jail ? jailInstruction(options.jail) : null,
    typeof options.senderNote === 'string' && options.senderNote.trim() ? options.senderNote.trim() : null,
  ].filter(Boolean);
  if (senderParts.length > 0) {
    env.NEO3_SENDER_NOTE = senderParts.join('\n\n');
  }

  return env;
}

function buildAgyPromptWithImages(rawPrompt, images, cwd) {
  const allowed = [];
  for (const descriptor of normalizeImageDescriptors(images)) {
    const resolvedPath = resolveImageAbsolutePath(cwd, descriptor.path);
    if (!isAllowedImageSourcePath(resolvedPath, cwd)) {
      console.warn(`[Gemini] Refusing to attach image outside allowed roots: ${descriptor.path}`);
      continue;
    }
    allowed.push({ ...descriptor, path: resolvedPath });
  }
  return appendImagesInputTag(rawPrompt, allowed);
}

async function spawnGemini(command, options = {}, ws) {
  const {
    sessionId,
    projectPath,
    cwd,
    model,
    effort,
    permissionMode,
    sessionSummary,
    images,
    meter,
    maxAttempts: configuredMaxAttempts,
    retryDelaysMs: configuredRetryDelaysMs,
    proxyWaitMs,
    _spawnFn,
  } = options;
  const spawner = typeof _spawnFn === 'function' ? _spawnFn : spawnFunction;
  const maxAttempts = Number.isInteger(configuredMaxAttempts) && configuredMaxAttempts >= 1
    ? configuredMaxAttempts
    : DEFAULT_MAX_GEMINI_ATTEMPTS;
  const retryDelaysMs = Array.isArray(configuredRetryDelaysMs) && configuredRetryDelaysMs.length > 0
    ? configuredRetryDelaysMs
    : DEFAULT_RETRY_DELAYS_MS;

  const workingDir = cwd || projectPath || process.cwd();
  const initialSessionId = sessionId || null;
  let resolvedSessionId = initialSessionId;
  let processKey = initialSessionId || randomUUID();
  let terminalNotificationSent = false;
  let completeSent = false;
  let activeModelId = model || 'gemini-4-hydrogen';
  let hadSubstantiveWork = false;

  const sessionHandle = {
    aborted: false,
    child: null,
    sessionId: resolvedSessionId,
    abortController: new AbortController(),
    kill(signal = 'SIGTERM') {
      this.aborted = true;
      this.abortController.abort();
      if (this.child && !this.child.killed) {
        try {
          this.child.kill(signal);
        } catch {
          // Child may already have exited.
        }
      }
    },
  };
  activeGeminiProcesses.set(processKey, sessionHandle);

  const notifyTerminalState = ({ code = null, error = null } = {}) => {
    if (terminalNotificationSent) {
      return;
    }

    terminalNotificationSent = true;
    if (code === 0 && !error) {
      notifyRunStopped({
        userId: ws?.userId || null,
        provider: 'gemini',
        sessionId: resolvedSessionId,
        sessionName: sessionSummary,
        stopReason: 'completed',
      });
      return;
    }

    notifyRunFailed({
      userId: ws?.userId || null,
      provider: 'gemini',
      sessionId: resolvedSessionId,
      sessionName: sessionSummary,
      error: error || `Gemini CLI exited with code ${code}`,
    });
  };

  const adoptConversation = (conversationId) => {
    if (!conversationId || conversationId === resolvedSessionId) {
      return;
    }
    activeGeminiProcesses.delete(processKey);
    resolvedSessionId = conversationId;
    processKey = conversationId;
    sessionHandle.sessionId = conversationId;
    activeGeminiProcesses.set(processKey, sessionHandle);
    if (ws.setSessionId && typeof ws.setSessionId === 'function') {
      ws.setSessionId(conversationId);
    }
  };

  const feedRunMeter = (response) => {
    if (!meter || typeof meter.addMessage !== 'function' || !response || typeof response !== 'object') {
      return;
    }
    if (response.event === 'init' && response.init && typeof response.init.model === 'string') {
      if (!isOpusOrchestratorPreset(activeModelId)) {
        activeModelId = response.init.model;
      }
    }
    if (response.event === 'step_update' && response.step_update && typeof response.step_update === 'object') {
      const step = response.step_update;
      if (step.state === 'DONE' && step.usage && typeof step.usage === 'object') {
        const stepIdx = step.step_index ?? randomUUID();
        meter.addMessage({
          id: `agy_${resolvedSessionId || processKey}_step_${stepIdx}`,
          model: activeModelId,
          usage: step.usage,
        });
      }
    }
  };

  try {
    const [resolvedModel, resolvedEffort] = await Promise.all([
      providerModelsService.resolveResumeModel('gemini', sessionId, model),
      providerModelsService.resolveResumeEffort('gemini', sessionId, effort),
    ]);
    activeModelId = resolvedModel || activeModelId;
    const geminiCatalog = isOpusOrchestratorPreset(resolvedModel)
      ? await Promise.resolve()
          .then(() => providerModelsService.getProviderModels('gemini'))
          .then((result) => result?.models ?? null)
          .catch(() => null)
      : null;
    const promptWithImages = buildAgyPromptWithImages(command?.trim() || '', images, workingDir);

    const effectiveJail = options.jail?.root
      ? {
          ...options.jail,
          // agy reads its Google OAuth token from macOS Keychain via /usr/bin/security;
          // direct shell calls to `security` are blocked by scripts/hooks/agy-jail-hooks.mjs.
          keychainClosed: false,
          readOnly: Boolean(options.jail.readOnly || permissionMode === 'plan'),
        }
      : null;

    let geminiHomeOverride = null;
    if (effectiveJail) {
      const hasThreadsToken = Boolean(threadsEnvOf(options)?.NEO3_THREADS_TOKEN);
      geminiHomeOverride = prepareGeminiHome(effectiveJail, {
        threads: hasThreadsToken ? threadsMcpCommand() : null,
        teamTelegram: options.teamTelegram ?? null,
        teamKie: options.teamKie ?? null,
      });
    } else if (sessionId) {
      let sessionRow = null;
      try {
        sessionRow = (options.appSessionId ? sessionsDb.getSessionById(options.appSessionId) : null)
          ?? sessionsDb.getSessionByProviderSessionId(sessionId)
          ?? sessionsDb.getSessionById(sessionId);
      } catch {
        sessionRow = null;
      }
      geminiHomeOverride = resolveGeminiJailHomeForConversation(sessionId, {
        jsonlPath: sessionRow?.jsonl_path ?? null,
        geminiHome: process.env.GEMINI_HOME ?? null,
      });
    }

    const envOptions = effectiveJail ? { ...options, jail: effectiveJail } : options;

    if (sessionId && ws.setSessionId && typeof ws.setSessionId === 'function') {
      ws.setSessionId(sessionId);
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (sessionHandle.aborted) {
        return;
      }

      const proxyEnv = await resolveAgyProxyEnv(process.env, {
        waitMs: proxyWaitMs,
        signal: sessionHandle.abortController.signal,
      });
      if (sessionHandle.aborted) {
        return;
      }

      const isMidTurnRecovery = attempt > 1
        && Boolean(resolvedSessionId)
        && (hadSubstantiveWork || resolvedSessionId !== initialSessionId);
      const attemptPrompt = isMidTurnRecovery ? GEMINI_RECOVERY_PROMPT : promptWithImages;

      const args = buildAgyArgs({
        prompt: flattenPromptForWindowsShell(attemptPrompt),
        model: resolvedModel,
        effort: resolvedEffort,
        permissionMode,
        conversationId: resolvedSessionId || null,
        catalogOptions: geminiCatalog?.OPTIONS,
      });

      const childEnv = buildAgyProcessEnv(process.env, envOptions, proxyEnv, geminiHomeOverride);
      const launch = effectiveJail
        ? jailCommand(effectiveJail, resolveGeminiCliPath(), args)
        : { command: resolveGeminiCliPath(), args };

      const outcome = await new Promise((resolveAttempt) => {
        let stdoutLineBuffer = '';
        let stderrBuffer = '';
        let attemptStepError = '';
        let attemptResultError = '';
        let suppressedTransientResultError = false;
        let emittedErrorRow = false;

        const processGeminiOutputLine = (line) => {
          if (!line || !line.trim()) {
            return;
          }

          let response;
          try {
            response = JSON.parse(line);
          } catch {
            // Ignore CLI diagnostic prefixes if one ever slips onto stdout
            if (/^jetski:/i.test(line)) {
              stderrBuffer += `${line}\n`;
              return;
            }
            hadSubstantiveWork = true;
            ws.send(createNormalizedMessage({
              kind: 'stream_delta',
              content: line,
              sessionId: resolvedSessionId,
              provider: 'gemini',
            }));
            return;
          }

          try {
            feedRunMeter(response);
            const normalized = sessionsService.normalizeMessage('gemini', response, resolvedSessionId);

            if (response.event === 'step_update' && response.step_update && typeof response.step_update === 'object') {
              const step = response.step_update;
              if (step.state === 'ERROR' && step.step_type !== 'tool' && step.step_type !== 'subagent') {
                const stepError = extractGeminiErrorText(step);
                if (stepError) {
                  attemptStepError = stepError;
                }
              }
            }

            if (response.event === 'result' && response.result && typeof response.result === 'object') {
              const resStatus = typeof response.result.status === 'string' ? response.result.status : '';
              const resError = extractGeminiErrorText(response.result) || extractGeminiErrorText(response);
              const resText = typeof response.result.response === 'string' ? response.result.response.trim() : '';
              if (resStatus && resStatus !== 'SUCCESS') {
                attemptResultError = resError
                  || attemptStepError
                  || (!hadSubstantiveWork && resText ? resText : '')
                  || resStatus;
                if (
                  attempt < maxAttempts
                  && !sessionHandle.aborted
                  && isTransientGeminiFailure({ code: 1, stderr: stderrBuffer, resultError: attemptResultError })
                ) {
                  suppressedTransientResultError = true;
                }
              }
            }

            // «Время размышления»: Antigravity hides thinking text in stream-json and
            // reports `usage.thinking_tokens > 0` when an agent_response step finishes.
            if (carriesUnshownThinking(response, normalized)) {
              ws.send(createNormalizedMessage({
                kind: 'thinking',
                content: '',
                sessionId: resolvedSessionId,
                provider: 'gemini',
              }));
            }
            for (const msg of normalized) {
              if (msg.kind === 'session_created' && msg.newSessionId) {
                adoptConversation(msg.newSessionId);
                if (initialSessionId || attempt > 1) {
                  continue;
                }
              }
              if (msg.kind === 'error' && suppressedTransientResultError) {
                continue;
              }
              if (
                msg.kind === 'tool_use'
                || msg.kind === 'tool_result'
                || (msg.kind === 'stream_delta' && Boolean(msg.content?.trim()))
                || (msg.kind === 'text' && msg.role === 'assistant' && Boolean(msg.content?.trim()))
              ) {
                hadSubstantiveWork = true;
              }
              if (msg.kind === 'error') {
                emittedErrorRow = true;
              }
              ws.send(msg.sessionId ? msg : { ...msg, sessionId: resolvedSessionId });
            }
          } catch (error) {
            const errorContent = error instanceof Error ? error.message : String(error);
            console.error('[Gemini] Failed to process JSON output:', errorContent);
            emittedErrorRow = true;
            ws.send(createNormalizedMessage({
              kind: 'error',
              content: errorContent,
              sessionId: resolvedSessionId,
              provider: 'gemini',
            }));
          }
        };

        const child = spawner(launch.command, launch.args, {
          cwd: effectiveJail ? effectiveJail.root : workingDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: childEnv,
        });
        sessionHandle.child = child;
        child.sessionId = resolvedSessionId;
        child.stdin?.end();
        // Decode stdout/stderr as UTF-8 streams via Node's StringDecoder so multi-byte
        // Cyrillic/emoji characters split across pipe chunks never turn into U+FFFD or break JSON lines.
        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');

        child.stdout?.on('data', (data) => {
          stdoutLineBuffer += typeof data === 'string' ? data : data.toString('utf8');
          const completeLines = stdoutLineBuffer.split(/\r?\n/);
          stdoutLineBuffer = completeLines.pop() || '';

          completeLines.forEach((line) => {
            processGeminiOutputLine(line.trim());
          });
        });

        child.stderr?.on('data', (data) => {
          stderrBuffer += typeof data === 'string' ? data : data.toString('utf8');
          if (stderrBuffer.length > 8192) {
            stderrBuffer = stderrBuffer.slice(-8192);
          }
        });

        let settled = false;
        const finishAttempt = (result) => {
          if (settled) return;
          settled = true;
          if (sessionHandle.child === child) {
            sessionHandle.child = null;
          }
          resolveAttempt(result);
        };

        child.on('close', (code) => {
          if (stdoutLineBuffer.trim()) {
            processGeminiOutputLine(stdoutLineBuffer.trim());
            stdoutLineBuffer = '';
          }
          finishAttempt({
            kind: 'close',
            code,
            stderr: stderrBuffer.trim(),
            resultError: attemptResultError || attemptStepError,
            suppressedTransientResultError,
            emittedErrorRow,
          });
        });

        child.on('error', (error) => {
          finishAttempt({
            kind: 'error',
            error,
            stderr: stderrBuffer.trim(),
            resultError: attemptResultError || attemptStepError,
            suppressedTransientResultError,
            emittedErrorRow,
          });
        });
      });

      if (sessionHandle.aborted) {
        return;
      }

      if (outcome.kind === 'error') {
        const installed = await providerAuthService.isProviderInstalled('gemini');
        const errorContent = !installed ? GEMINI_INSTALL_HINT : outcome.error.message;
        ws.send(createNormalizedMessage({
          kind: 'error',
          content: errorContent,
          sessionId: resolvedSessionId,
          provider: 'gemini',
        }));
        if (!completeSent && !sessionHandle.aborted) {
          completeSent = true;
          ws.send(createCompleteMessage({ provider: 'gemini', sessionId: resolvedSessionId, exitCode: 1 }));
        }
        notifyTerminalState({ error: outcome.error });
        throw outcome.error;
      }

      const effectiveCode = outcome.suppressedTransientResultError ? 1 : outcome.code;
      if (effectiveCode === 0) {
        if (!completeSent && !sessionHandle.aborted) {
          completeSent = true;
          ws.send(createCompleteMessage({ provider: 'gemini', sessionId: resolvedSessionId, exitCode: 0 }));
        }
        notifyTerminalState({ code: 0 });
        return;
      }

      const shouldRetry = attempt < maxAttempts
        && !sessionHandle.aborted
        && isTransientGeminiFailure({
          code: effectiveCode,
          stderr: outcome.stderr,
          resultError: outcome.resultError,
        });

      if (shouldRetry) {
        const delayMs = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)] ?? 2000;
        const willRecoverMidTurn = Boolean(resolvedSessionId)
          && (hadSubstantiveWork || resolvedSessionId !== initialSessionId);
        console.warn('[Gemini] Transient failure — retrying automatically', {
          sessionId: resolvedSessionId,
          attempt,
          maxAttempts,
          delayMs,
          midTurnRecovery: willRecoverMidTurn,
          code: effectiveCode,
          detail: (outcome.resultError || outcome.stderr || 'empty stderr').slice(0, 240),
        });
        ws.send(createNormalizedMessage({
          kind: 'status',
          text: willRecoverMidTurn
            ? `Соединение с Gemini оборвалось — восстанавливаю и продолжаю задачу (${attempt + 1}/${maxAttempts})…`
            : `Соединение с Gemini оборвалось — переподключаюсь (${attempt + 1}/${maxAttempts})…`,
          sessionId: resolvedSessionId,
          provider: 'gemini',
        }));
        await sleepAbortable(delayMs, sessionHandle.abortController.signal);
        continue;
      }

      // Final failure (permanent error or retries exhausted).
      const hasSpecificResultError = Boolean(outcome.resultError)
        && !/^(ERROR|FAILED|FAILURE|PARTIAL)$/i.test(outcome.resultError.trim());
      const rawFinalError = (hasSpecificResultError ? outcome.resultError : '')
        || outcome.stderr
        || outcome.resultError;
      const finalErrorText = rawFinalError ? formatGeminiErrorMessage(rawFinalError) : '';
      if (finalErrorText && !outcome.emittedErrorRow) {
        ws.send(createNormalizedMessage({
          kind: 'error',
          content: finalErrorText,
          sessionId: resolvedSessionId,
          provider: 'gemini',
        }));
      }

      if (effectiveCode === 127 || effectiveCode === null) {
        const installed = await providerAuthService.isProviderInstalled('gemini');
        if (!installed) {
          ws.send(createNormalizedMessage({
            kind: 'error',
            content: GEMINI_INSTALL_HINT,
            sessionId: resolvedSessionId,
            provider: 'gemini',
          }));
        }
      }

      if (!completeSent && !sessionHandle.aborted) {
        completeSent = true;
        ws.send(createCompleteMessage({ provider: 'gemini', sessionId: resolvedSessionId, exitCode: effectiveCode }));
      }

      const terminalErr = effectiveCode === null
        ? 'Gemini CLI process was terminated'
        : `Gemini CLI exited with code ${effectiveCode}`;
      notifyTerminalState({ code: effectiveCode, error: finalErrorText || terminalErr });
      throw new Error(terminalErr);
    }
  } finally {
    if (activeGeminiProcesses.get(processKey) === sessionHandle) {
      activeGeminiProcesses.delete(processKey);
    }
  }
}

function abortGeminiSession(sessionId) {
  const handle = activeGeminiProcesses.get(sessionId);
  if (!handle) {
    return false;
  }

  handle.kill('SIGTERM');
  activeGeminiProcesses.delete(sessionId);
  return true;
}

function isGeminiSessionActive(sessionId) {
  return activeGeminiProcesses.has(sessionId);
}

function getActiveGeminiSessions() {
  return Array.from(activeGeminiProcesses.keys());
}

export {
  spawnGemini,
  abortGeminiSession,
  isGeminiSessionActive,
  getActiveGeminiSessions,
};

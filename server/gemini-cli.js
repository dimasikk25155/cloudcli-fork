import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import crossSpawn from 'cross-spawn';

import { sessionsDb } from './modules/database/index.js';
import {
  carriesUnshownThinking,
  providerAuthService,
  providerModelsService,
  sessionsService,
} from './modules/providers/index.js';
import { notifyRunFailed, notifyRunStopped } from './services/notification-orchestrator.js';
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
const AGY_FAMILY_WITH_EFFORT = /^(gemini-4-(?:hydrogen|neon|carbon)|claude-(?:opus|sonnet)-5-5)(?:-(low|medium|high|xhigh))?$/;

/**
 * Resolves `--model` and `--effort` for Antigravity CLI.
 *
 * Omitted models default to `gemini-4-neon` at `high`. Both `gemini-4-neon`
 * and `gemini-4-hydrogen` default to `high` when the composer chip is `default`.
 * Any known effort-suffixed family id (`gemini-4-neon-medium`, `claude-opus-5-5-high`, …)
 * collapses to its stem and preserves its suffix unless the effort chip chose
 * another level. Other model ids (`gemini-pro-orchestrator*`, custom ids) pass
 * through untouched and only receive `--effort` when explicitly chosen.
 */
export function resolveAgyLaunch(model, effort) {
  const raw = typeof model === 'string' ? model.trim() : '';
  const familyMatch = AGY_FAMILY_WITH_EFFORT.exec(raw);
  const stem = familyMatch?.[1] || '';
  const suffixEffort = familyMatch?.[2] || '';
  const requested = typeof effort === 'string' ? effort.trim() : '';
  const explicit = AGY_EFFORTS.includes(requested) ? requested : '';

  if (!raw) {
    return {
      model: 'gemini-4-neon',
      effort: explicit || 'high',
    };
  }
  if (stem === 'gemini-4-neon' || stem === 'gemini-4-hydrogen') {
    return {
      model: stem,
      effort: explicit || suffixEffort || 'high',
    };
  }
  if (stem) {
    return {
      model: stem,
      effort: explicit || suffixEffort || null,
    };
  }
  return { model: raw, effort: explicit || null };
}

/** Argv for one headless Antigravity turn. The conversation id comes back on the init event. */
export function buildAgyArgs({ prompt, model, effort, permissionMode, conversationId }) {
  const launch = resolveAgyLaunch(model, effort);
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

/**
 * Routes `agy` through the local AI bridge (`127.0.0.1:12809` -> NL exit) when
 * available, preventing geo-blocks (`User location is not supported`) and
 * unstable direct VPN drops while keeping localhost/Tailscale MCPs direct.
 */
export async function resolveAgyProxyEnv(baseEnv = process.env) {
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
    if ((host === '127.0.0.1' || host === 'localhost') && !(await isLocalPortOpen(host, port))) {
      return {};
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
  return new Promise((resolve, reject) => {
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
    } = options;
    const workingDir = cwd || projectPath || process.cwd();
    let resolvedSessionId = sessionId || null;
    let processKey = sessionId || randomUUID();
    let stdoutLineBuffer = '';
    let stderrBuffer = '';
    let terminalNotificationSent = false;
    let geminiProcess = null;
    let completeSent = false;
    let activeModelId = model || 'gemini-4-hydrogen';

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
      if (geminiProcess) {
        activeGeminiProcesses.set(processKey, geminiProcess);
        geminiProcess.sessionId = conversationId;
      }
      if (ws.setSessionId && typeof ws.setSessionId === 'function') {
        ws.setSessionId(conversationId);
      }
    };

    const feedRunMeter = (response) => {
      if (!meter || typeof meter.addMessage !== 'function' || !response || typeof response !== 'object') {
        return;
      }
      if (response.event === 'init' && response.init && typeof response.init.model === 'string') {
        activeModelId = response.init.model;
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
            if (sessionId) {
              continue;
            }
          }
          ws.send(msg.sessionId ? msg : { ...msg, sessionId: resolvedSessionId });
        }
      } catch (error) {
        const errorContent = error instanceof Error ? error.message : String(error);
        console.error('[Gemini] Failed to process JSON output:', errorContent);
        ws.send(createNormalizedMessage({
          kind: 'error',
          content: errorContent,
          sessionId: resolvedSessionId,
          provider: 'gemini',
        }));
      }
    };

    void Promise.all([
      providerModelsService.resolveResumeModel('gemini', sessionId, model),
      providerModelsService.resolveResumeEffort('gemini', sessionId, effort),
      resolveAgyProxyEnv(process.env),
    ]).then(async ([resolvedModel, resolvedEffort, proxyEnv]) => {
      activeModelId = resolvedModel || activeModelId;
      const promptWithImages = buildAgyPromptWithImages(command?.trim() || '', images, workingDir);
      const args = buildAgyArgs({
        prompt: flattenPromptForWindowsShell(promptWithImages),
        model: resolvedModel,
        effort: resolvedEffort,
        permissionMode,
        conversationId: sessionId || null,
      });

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
      const childEnv = buildAgyProcessEnv(process.env, envOptions, proxyEnv, geminiHomeOverride);
      const launch = effectiveJail
        ? jailCommand(effectiveJail, resolveGeminiCliPath(), args)
        : { command: resolveGeminiCliPath(), args };

      geminiProcess = spawnFunction(launch.command, launch.args, {
        cwd: effectiveJail ? effectiveJail.root : workingDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnv,
      });

      activeGeminiProcesses.set(processKey, geminiProcess);
      geminiProcess.sessionId = resolvedSessionId;
      geminiProcess.stdin.end();
      // Decode stdout/stderr as UTF-8 streams via Node's StringDecoder so multi-byte
      // Cyrillic/emoji characters split across pipe chunks never turn into U+FFFD or break JSON lines.
      geminiProcess.stdout.setEncoding('utf8');
      geminiProcess.stderr.setEncoding('utf8');

      if (sessionId && ws.setSessionId && typeof ws.setSessionId === 'function') {
        ws.setSessionId(sessionId);
      }

      geminiProcess.stdout.on('data', (data) => {
        stdoutLineBuffer += typeof data === 'string' ? data : data.toString('utf8');
        const completeLines = stdoutLineBuffer.split(/\r?\n/);
        stdoutLineBuffer = completeLines.pop() || '';

        completeLines.forEach((line) => {
          processGeminiOutputLine(line.trim());
        });
      });

      geminiProcess.stderr.on('data', (data) => {
        stderrBuffer += typeof data === 'string' ? data : data.toString('utf8');
        if (stderrBuffer.length > 8192) {
          stderrBuffer = stderrBuffer.slice(-8192);
        }
      });

      geminiProcess.on('close', async (code) => {
        activeGeminiProcesses.delete(processKey);

        if (stdoutLineBuffer.trim()) {
          processGeminiOutputLine(stdoutLineBuffer.trim());
          stdoutLineBuffer = '';
        }

        if (code !== 0 && stderrBuffer.trim()) {
          ws.send(createNormalizedMessage({
            kind: 'error',
            content: stderrBuffer.trim(),
            sessionId: resolvedSessionId,
            provider: 'gemini',
          }));
        }

        if (!completeSent && !geminiProcess.aborted) {
          completeSent = true;
          ws.send(createCompleteMessage({ provider: 'gemini', sessionId: resolvedSessionId, exitCode: code }));
        }

        if (code === 0) {
          notifyTerminalState({ code });
          resolve();
          return;
        }

        if (code === 127 || code === null) {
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

        notifyTerminalState({ code });
        reject(new Error(code === null ? 'Gemini CLI process was terminated' : `Gemini CLI exited with code ${code}`));
      });

      geminiProcess.on('error', async (error) => {
        activeGeminiProcesses.delete(processKey);

        const installed = await providerAuthService.isProviderInstalled('gemini');
        const errorContent = !installed ? GEMINI_INSTALL_HINT : error.message;

        ws.send(createNormalizedMessage({
          kind: 'error',
          content: errorContent,
          sessionId: resolvedSessionId,
          provider: 'gemini',
        }));
        if (!completeSent && !geminiProcess.aborted) {
          completeSent = true;
          ws.send(createCompleteMessage({ provider: 'gemini', sessionId: resolvedSessionId, exitCode: 1 }));
        }
        notifyTerminalState({ error });
        reject(error);
      });
    }).catch(reject);
  });
}

function abortGeminiSession(sessionId) {
  const process = activeGeminiProcesses.get(sessionId);
  if (!process) {
    return false;
  }

  process.aborted = true;
  process.kill('SIGTERM');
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

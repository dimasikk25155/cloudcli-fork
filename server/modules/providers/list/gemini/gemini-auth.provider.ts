import { execFile } from 'node:child_process';

import { resolveAgyCommandEnv } from '@/modules/providers/list/gemini/agy-proxy.js';
import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { resolveGeminiCliPath } from '@/shared/utils.js';

const AGY_AUTH_TIMEOUT_MS = 12_000;
const AGY_AUTH_RETRY_DELAY_MS = 500;

const SIGNED_IN_RE = /signed in/i;
const SIGNED_OUT_RE = /not signed in|not logged in|signed out|no credentials|login required|run\s+[`'"]?agy login/i;

export type AgyAuthCommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  errorCode: string | null;
  killed: boolean;
  errorMessage?: string;
};

export type AgyAuthCommandRunner = (
  cliPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<AgyAuthCommandResult>;

/**
 * Signals that `agy login --status` failed transiently (timeout, signal, lock,
 * or non-auth crash) rather than confirming the user is logged out. Callers
 * retain the last known good status instead of hiding Antigravity models and
 * silently bouncing new chats to Grok.
 */
export class TransientAuthCheckError extends Error {
  readonly transient = true;
  readonly installed: boolean;

  constructor(message: string, options: { installed?: boolean } = {}) {
    super(message);
    this.name = 'TransientAuthCheckError';
    this.installed = options.installed ?? true;
  }
}

export function isTransientAuthCheckError(error: unknown): error is TransientAuthCheckError {
  return Boolean(
    error
    && typeof error === 'object'
    && 'transient' in error
    && (error as { transient?: unknown }).transient === true,
  );
}

function defaultRunAgyAuthCommand(
  cliPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<AgyAuthCommandResult> {
  return new Promise((resolve) => {
    execFile(
      cliPath,
      args,
      {
        encoding: 'utf8',
        timeout: AGY_AUTH_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        env,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            exitCode: 0,
            signal: null,
            errorCode: null,
            killed: false,
          });
          return;
        }
        const execError = error as NodeJS.ErrnoException & {
          code?: number | string;
          signal?: NodeJS.Signals | null;
          killed?: boolean;
        };
        const exitCode = typeof execError.code === 'number' ? execError.code : null;
        const errorCode = typeof execError.code === 'string' ? execError.code : null;
        resolve({
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          exitCode,
          signal: execError.signal ?? null,
          errorCode,
          killed: Boolean(execError.killed),
          errorMessage: execError.message,
        });
      },
    );
  });
}

type GeminiAuthCheckOutcome =
  | { kind: 'ok'; status: ProviderAuthStatus }
  | { kind: 'transient'; message: string };

function classifyAgyLoginStatus(result: AgyAuthCommandResult): GeminiAuthCheckOutcome {
  if (result.errorCode === 'ENOENT') {
    return {
      kind: 'ok',
      status: {
        installed: false,
        provider: 'gemini',
        authenticated: false,
        email: null,
        method: null,
        error: 'Antigravity CLI is not installed',
      },
    };
  }

  const text = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  if (result.exitCode === 0 && SIGNED_IN_RE.test(text)) {
    const email = text.match(/Signed in as\s+(\S+)/i)?.[1]?.replace(/[.,;]+$/, '') ?? null;
    return {
      kind: 'ok',
      status: {
        installed: true,
        provider: 'gemini',
        authenticated: true,
        email,
        method: 'oauth',
      },
    };
  }

  if (process.env.GEMINI_API_KEY?.trim()) {
    return {
      kind: 'ok',
      status: {
        installed: true,
        provider: 'gemini',
        authenticated: true,
        email: 'GEMINI_API_KEY',
        method: 'api_key',
      },
    };
  }

  const cleanExit = !result.killed && !result.signal && !result.errorCode && result.exitCode !== null;
  if (cleanExit && SIGNED_OUT_RE.test(text)) {
    return {
      kind: 'ok',
      status: {
        installed: true,
        provider: 'gemini',
        authenticated: false,
        email: null,
        method: null,
        error: 'Antigravity is not signed in — run `agy login`',
      },
    };
  }

  const detail = result.killed || result.errorCode === 'ETIMEDOUT'
    ? 'Antigravity auth check timed out'
    : result.signal
      ? `Antigravity auth check terminated by ${result.signal}`
      : result.errorMessage || text || 'Antigravity auth check failed transiently';
  return { kind: 'transient', message: detail };
}

export class GeminiProviderAuth implements IProviderAuth {
  constructor(
    private readonly runCommand: AgyAuthCommandRunner = defaultRunAgyAuthCommand,
    private readonly resolveEnv: (baseEnv?: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv> = resolveAgyCommandEnv,
    private readonly retryDelayMs: number = AGY_AUTH_RETRY_DELAY_MS,
  ) {}

  /**
   * Returns Gemini (Antigravity) CLI installation and credential status.
   * Uses one async `agy login --status` invocation via the AI bridge env
   * instead of blocking the Node.js event loop with two synchronous spawns,
   * retries once on transient failure, and throws TransientAuthCheckError
   * when `agy` times out or crashes without reporting a signed-out state.
   */
  async getStatus(): Promise<ProviderAuthStatus> {
    const cliPath = resolveGeminiCliPath();
    const env = await this.resolveEnv(process.env);

    const first = classifyAgyLoginStatus(await this.runCommand(cliPath, ['login', '--status'], env));
    if (first.kind === 'ok') {
      return first.status;
    }

    if (this.retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
    }

    const second = classifyAgyLoginStatus(await this.runCommand(cliPath, ['login', '--status'], env));
    if (second.kind === 'ok') {
      return second.status;
    }

    throw new TransientAuthCheckError(second.message, { installed: true });
  }
}

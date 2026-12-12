import spawn from 'cross-spawn';

import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { resolveGeminiCliPath } from '@/shared/utils.js';

type GeminiCredentialsStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error?: string;
};

export class GeminiProviderAuth implements IProviderAuth {
  /**
   * Checks whether the Gemini CLI is available to the server process.
   */
  private checkInstalled(): boolean {
    try {
      const result = spawn.sync(resolveGeminiCliPath(), ['--version'], { stdio: 'ignore', timeout: 5000 });
      return !result.error && result.status === 0;
    } catch {
      return false;
    }
  }

  /**
   * Returns Gemini CLI installation and credential status.
   */
  async getStatus(): Promise<ProviderAuthStatus> {
    const installed = this.checkInstalled();
    const credentials = await this.checkCredentials();

    return {
      installed,
      provider: 'gemini',
      authenticated: credentials.authenticated,
      email: credentials.email,
      method: credentials.method,
      error: credentials.authenticated ? undefined : credentials.error || 'Not authenticated',
    };
  }

  /**
   * Antigravity keeps the Google subscription login in the OS keyring.
   * `agy login --status` is the live check (exit 0 and "Signed in as …").
   * The old Gemini CLI oauth file is not this login.
   *
   * GEMINI_API_KEY is reported as `api_key`: it bills per token, so the UI
   * can tell it apart from the subscription.
   */
  private async checkCredentials(): Promise<GeminiCredentialsStatus> {
    try {
      const result = spawn.sync(resolveGeminiCliPath(), ['login', '--status'], {
        encoding: 'utf8',
        timeout: 8000,
      });
      const text = `${result.stdout || ''}\n${result.stderr || ''}`;
      if (result.status === 0 && /signed in/i.test(text)) {
        const email = text.match(/Signed in as\s+(\S+)/i)?.[1]?.replace(/[.,;]+$/, '') ?? null;
        return { authenticated: true, email, method: 'oauth' };
      }
    } catch (error) {
      return {
        authenticated: false,
        email: null,
        method: null,
        error: error instanceof Error ? error.message : 'Failed to read Antigravity login',
      };
    }

    if (process.env.GEMINI_API_KEY?.trim()) {
      return {
        authenticated: true,
        email: 'GEMINI_API_KEY',
        method: 'api_key',
      };
    }

    return {
      authenticated: false,
      email: null,
      method: null,
      error: 'Antigravity is not signed in — run `agy login`',
    };
  }
}

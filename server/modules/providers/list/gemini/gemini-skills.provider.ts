import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';
import {
  addUniqueProviderSkillSource,
  findTopmostGitRoot,
  getGeminiHome,
} from '@/shared/utils.js';

/**
 * Antigravity CLI (`agy`) discovers skills in workspace `.agents/skills` /
 * `.gemini/skills`, user `~/.gemini/config/skills` & `~/.agents/skills`, and
 * built-in `~/.gemini/antigravity-cli/builtin/skills`.
 */
export class GeminiSkillsProvider extends SkillsProvider {
  constructor() {
    super('gemini');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const sources: ProviderSkillSource[] = [];
    const seenRootDirs = new Set<string>();
    const repoRoot = await findTopmostGitRoot(workspacePath);
    const geminiHome = getGeminiHome();

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'repo',
      rootDir: path.join(workspacePath, '.agents', 'skills'),
      commandPrefix: '/',
    });

    if (repoRoot) {
      let current = workspacePath;
      while (current !== repoRoot) {
        const parent = path.dirname(current);
        if (parent === current || path.relative(repoRoot, parent).startsWith('..')) break;
        addUniqueProviderSkillSource(sources, seenRootDirs, {
          scope: 'repo',
          rootDir: path.join(parent, '.agents', 'skills'),
          commandPrefix: '/',
        });
        current = parent;
      }
    }

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'repo',
      rootDir: path.join(workspacePath, '.gemini', 'skills'),
      commandPrefix: '/',
    });

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(geminiHome, 'config', 'skills'),
      commandPrefix: '/',
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.agents', 'skills'),
      commandPrefix: '/',
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'system',
      rootDir: path.join(geminiHome, 'antigravity-cli', 'builtin', 'skills'),
      commandPrefix: '/',
    });

    return sources;
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(getGeminiHome(), 'config', 'skills'),
      commandPrefix: '/',
    };
  }
}

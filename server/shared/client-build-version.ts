import fs from 'node:fs';

import { extractClientBuildIdFromHtml } from '../../shared/client-build.js';

type CachedBuild = {
  mtimeMs: number;
  size: number;
  buildId: string | null;
};

/**
 * Reads the current client entry bundle id from `dist/index.html`, caching by
 * `(mtimeMs, size)` so repeated `/health` checks do not re-read disk while
 * still noticing a fresh client build immediately without a server restart.
 */
export function createClientBuildReader(indexPath: string): () => string | null {
  let cached: CachedBuild | null = null;

  return () => {
    try {
      const stat = fs.statSync(indexPath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached.buildId;
      }
      const html = fs.readFileSync(indexPath, 'utf8');
      const buildId = extractClientBuildIdFromHtml(html);
      cached = { mtimeMs: stat.mtimeMs, size: stat.size, buildId };
      return buildId;
    } catch {
      cached = null;
      return null;
    }
  };
}

import { extractClientBuildIdFromHtml, extractClientBuildIdFromSrc } from '../../../shared/client-build';

export type ClientUpdateState = {
  currentBuild: string | null;
  availableBuild: string | null;
  dismissedBuild: string | null;
};

export function createInitialClientUpdateState(currentBuild: string | null): ClientUpdateState {
  return {
    currentBuild,
    availableBuild: null,
    dismissedBuild: null,
  };
}

export function applyBuildCheck(state: ClientUpdateState, latestBuild: string | null): ClientUpdateState {
  if (!state.currentBuild || !latestBuild) {
    return state;
  }
  if (latestBuild === state.currentBuild) {
    if (state.availableBuild === null) return state;
    return { ...state, availableBuild: null };
  }
  if (state.availableBuild === latestBuild) {
    return state;
  }
  return { ...state, availableBuild: latestBuild };
}

export function dismissAvailableBuild(state: ClientUpdateState): ClientUpdateState {
  if (!state.availableBuild || state.dismissedBuild === state.availableBuild) {
    return state;
  }
  return { ...state, dismissedBuild: state.availableBuild };
}

export function isUpdateBannerVisible(state: ClientUpdateState): boolean {
  return Boolean(
    state.currentBuild
      && state.availableBuild
      && state.availableBuild !== state.currentBuild
      && state.availableBuild !== state.dismissedBuild,
  );
}

/** Reads the running tab's own hashed Vite entry script (`index-<hash>.js`). */
export function readCurrentClientBuildId(doc: Pick<Document, 'querySelectorAll'> | null = typeof document !== 'undefined' ? document : null): string | null {
  if (!doc) return null;
  const scripts = doc.querySelectorAll('script[type="module"][src]');
  for (const script of Array.from(scripts)) {
    const buildId = extractClientBuildIdFromSrc(script.getAttribute('src'));
    if (buildId) return buildId;
  }
  return null;
}

/** Resolves an optional reverse-proxy prefix (e.g. `/ai`) from the loaded entry script. */
export function resolveAppPrefix(
  doc: Pick<Document, 'querySelectorAll' | 'baseURI'> | null = typeof document !== 'undefined' ? document : null,
  win: { __ROUTER_BASENAME__?: string; location?: { origin?: string; href?: string } } | null = typeof window !== 'undefined' ? window : null,
): string {
  const explicit = win?.__ROUTER_BASENAME__;
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  if (!doc) return '';
  const scripts = doc.querySelectorAll('script[type="module"][src]');
  for (const script of Array.from(scripts)) {
    const rawSrc = script.getAttribute('src');
    if (!extractClientBuildIdFromSrc(rawSrc) || !rawSrc) continue;
    try {
      const base = doc.baseURI || win?.location?.href || 'http://localhost/';
      const url = new URL(rawSrc, base);
      const match = url.pathname.match(/^(.*)\/assets\//i);
      return match?.[1] ? match[1].replace(/\/+$/, '') : '';
    } catch {
      return '';
    }
  }
  return '';
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json' | 'text'>>;

/**
 * Checks the server's currently served client build hash.
 * Prefers `/health` (`clientBuild`, tiny JSON, zero HTML parsing). Falls back
 * to fetching `/` HTML when an older server process has not restarted yet and
 * therefore omits `clientBuild` from `/health`.
 */
export async function fetchServerClientBuildId(options: {
  fetchImpl?: FetchLike;
  prefix?: string;
} = {}): Promise<string | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const prefix = (options.prefix ?? '').replace(/\/+$/, '');

  try {
    const healthRes = await fetchImpl(`${prefix}/health`, { cache: 'no-store' });
    if (healthRes.ok) {
      const payload = (await healthRes.json().catch(() => null)) as Record<string, unknown> | null;
      if (payload && 'clientBuild' in payload) {
        if (typeof payload.clientBuild === 'string') {
          return extractClientBuildIdFromSrc(`/assets/${payload.clientBuild}`);
        }
        return null;
      }
      // Server is up but running a pre-update process without `clientBuild`: fall through to HTML check.
    } else if (healthRes.status !== 404) {
      // Transient 5xx / restart hiccup — never trigger a fallback storm or false alert.
      return null;
    }
  } catch {
    return null;
  }

  try {
    const htmlRes = await fetchImpl(`${prefix}/`, {
      cache: 'no-store',
      headers: { Accept: 'text/html' },
    });
    if (!htmlRes.ok) return null;
    return extractClientBuildIdFromHtml(await htmlRes.text());
  } catch {
    return null;
  }
}

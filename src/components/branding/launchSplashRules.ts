/**
 * Pure launch-splash visibility rules and asset URL helpers.
 * Kept DOM-free so tests can exercise every cold-start / skip branch directly.
 */

export const SPLASH_STORAGE_KEY = 'neo3.launchSplash.shown';
export const SPLASH_VIDEO_PATH = '/splash/neo3-gold-coin-v3.mp4';
export const SPLASH_POSTER_PATH = '/splash/neo3-gold-coin-poster-v3.jpg';

/** Smooth overlay fade-out duration in milliseconds. */
export const SPLASH_FADE_MS = 300;
/** Hard upper bound so the splash can never trap the user even if video stalls. */
export const SPLASH_MAX_DURATION_MS = 4000;
/** Bail out early if the video has not started playing at all (e.g. blocked autoplay). */
export const SPLASH_START_TIMEOUT_MS = 1400;

export type SplashDecisionInput = {
  modEnabled: boolean;
  alreadyShown: boolean;
  reducedMotion: boolean;
  forceShow: boolean;
};

/**
 * Resolve a public splash asset URL against an optional reverse-proxy basename
 * (e.g. '' or '/ai') without producing duplicate slashes.
 */
export function resolveSplashAssetUrl(basename: string, assetPath: string): string {
  const cleanBase = basename.trim().replace(/\/+$/, '');
  const cleanAsset = assetPath.startsWith('/') ? assetPath : `/${assetPath}`;
  return cleanBase ? `${cleanBase}${cleanAsset}` : cleanAsset;
}

/** Explicit `?splash=1` query flag lets the user preview the splash on demand. */
export function isSplashForcedBySearch(search: string): boolean {
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('splash') === '1';
  } catch {
    return false;
  }
}

/**
 * Show only on cold open (once per browser tab / PWA launch), unless forced via
 * `?splash=1`, and never when the built-in mod is switched off or reduced motion
 * is requested by the OS.
 */
export function shouldShowLaunchSplash(input: SplashDecisionInput): boolean {
  if (input.forceShow) return true;
  if (!input.modEnabled) return false;
  if (input.reducedMotion) return false;
  if (input.alreadyShown) return false;
  return true;
}

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

export function wasLaunchSplashShown(storage: ReadableStorage | null | undefined): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(SPLASH_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markLaunchSplashShown(storage: WritableStorage | null | undefined): void {
  if (!storage) return;
  try {
    storage.setItem(SPLASH_STORAGE_KEY, '1');
  } catch {
    // Private browsing or disabled storage: skip persistence without breaking launch.
  }
}

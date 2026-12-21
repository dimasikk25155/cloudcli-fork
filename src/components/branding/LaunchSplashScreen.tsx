import { useCallback, useEffect, useRef, useState } from 'react';

import { useModEnabled } from '../../hooks/useModEnabled';
import { readUiPreference } from '../../hooks/uiPreferencesStore';

import {
  SPLASH_FADE_MS,
  SPLASH_MAX_DURATION_MS,
  SPLASH_POSTER_PATH,
  SPLASH_START_TIMEOUT_MS,
  SPLASH_VIDEO_PATH,
  isSplashForcedBySearch,
  markLaunchSplashShown,
  resolveSplashAssetUrl,
  shouldShowLaunchSplash,
  wasLaunchSplashShown,
} from './launchSplashRules';

type LaunchSplashScreenProps = {
  basename?: string;
};

type InitialSplashState = {
  visible: boolean;
  forced: boolean;
};

function computeInitialSplashState(): InitialSplashState {
  if (typeof window === 'undefined') {
    return { visible: false, forced: false };
  }

  const forced = isSplashForcedBySearch(window.location.search);
  const reducedMotion = Boolean(
    typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const alreadyShown = wasLaunchSplashShown(window.sessionStorage);
  const modEnabled = readUiPreference('modSplashScreen');

  const visible = shouldShowLaunchSplash({
    modEnabled,
    alreadyShown,
    reducedMotion,
    forceShow: forced,
  });

  return { visible, forced };
}

/**
 * Full-screen 3D gold-coin launch splash (`₿ ↔ NEO³`) shown once per cold open
 * while the app authenticates and mounts underneath. Skippable on tap/click or
 * keyboard press, fades out smoothly, and can be disabled in Built-in Mods.
 */
export default function LaunchSplashScreen({ basename = '' }: LaunchSplashScreenProps) {
  const [{ visible: initialVisible, forced }] = useState<InitialSplashState>(computeInitialSplashState);
  const [mounted, setMounted] = useState(initialVisible);
  const [closing, setClosing] = useState(false);

  const modEnabled = useModEnabled('modSplashScreen');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const closingRef = useRef(false);
  const startedPlayingRef = useRef(false);

  const dismiss = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
  }, []);

  // If the mod is switched off via server sync while splash is still up, close immediately.
  useEffect(() => {
    if (mounted && !forced && !modEnabled) {
      dismiss();
    }
  }, [dismiss, forced, modEnabled, mounted]);

  // Unmount completely after the fade-out finishes so the overlay leaves the DOM.
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, SPLASH_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);

  // Mark as shown for this tab/PWA session once mounted (idempotent under StrictMode),
  // trigger playback, wire keyboard skip, and arm fail-safe timers.
  useEffect(() => {
    if (!mounted) return;

    markLaunchSplashShown(window.sessionStorage);

    const video = videoRef.current;
    if (video) {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Autoplay blocked by browser policy — dismiss cleanly instead of freezing.
          dismiss();
        });
      }
    }

    const startGuard = window.setTimeout(() => {
      if (!startedPlayingRef.current) {
        dismiss();
      }
    }, SPLASH_START_TIMEOUT_MS);

    const maxGuard = window.setTimeout(() => {
      dismiss();
    }, SPLASH_MAX_DURATION_MS);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        dismiss();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(startGuard);
      window.clearTimeout(maxGuard);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dismiss, mounted]);

  if (!mounted) {
    return null;
  }

  const videoSrc = resolveSplashAssetUrl(basename, SPLASH_VIDEO_PATH);
  const posterSrc = resolveSplashAssetUrl(basename, SPLASH_POSTER_PATH);

  return (
    <div
      role="presentation"
      aria-label="Заставка Neo3 — нажмите, чтобы пропустить"
      onClick={dismiss}
      className={`fixed inset-0 z-[200] flex flex-col items-center justify-center bg-black select-none cursor-pointer transition-opacity duration-300 ease-out ${
        closing ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <video
        ref={videoRef}
        src={videoSrc}
        poster={posterSrc}
        autoPlay
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        controls={false}
        onPlaying={() => {
          startedPlayingRef.current = true;
        }}
        onEnded={dismiss}
        onError={dismiss}
        className="w-[min(78vw,78vh,460px)] aspect-square object-contain pointer-events-none"
      />
      <span className="mt-2 text-[11px] tracking-wide text-white/25 pointer-events-none">
        Нажмите, чтобы пропустить
      </span>
    </div>
  );
}

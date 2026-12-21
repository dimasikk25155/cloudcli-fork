import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SPLASH_POSTER_PATH,
  SPLASH_STORAGE_KEY,
  SPLASH_VIDEO_PATH,
  isSplashForcedBySearch,
  markLaunchSplashShown,
  resolveSplashAssetUrl,
  shouldShowLaunchSplash,
  wasLaunchSplashShown,
} from './launchSplashRules.js';

test('shouldShowLaunchSplash shows once on cold open when mod is enabled', () => {
  assert.equal(
    shouldShowLaunchSplash({
      modEnabled: true,
      alreadyShown: false,
      reducedMotion: false,
      forceShow: false,
    }),
    true,
  );
});

test('shouldShowLaunchSplash skips on reload, when mod is off, or under reduced motion', () => {
  assert.equal(
    shouldShowLaunchSplash({
      modEnabled: true,
      alreadyShown: true,
      reducedMotion: false,
      forceShow: false,
    }),
    false,
  );
  assert.equal(
    shouldShowLaunchSplash({
      modEnabled: false,
      alreadyShown: false,
      reducedMotion: false,
      forceShow: false,
    }),
    false,
  );
  assert.equal(
    shouldShowLaunchSplash({
      modEnabled: true,
      alreadyShown: false,
      reducedMotion: true,
      forceShow: false,
    }),
    false,
  );
});

test('shouldShowLaunchSplash respects explicit ?splash=1 override', () => {
  assert.equal(isSplashForcedBySearch('?splash=1'), true);
  assert.equal(isSplashForcedBySearch('?foo=bar&splash=1'), true);
  assert.equal(isSplashForcedBySearch('?splash=0'), false);
  assert.equal(isSplashForcedBySearch(''), false);

  assert.equal(
    shouldShowLaunchSplash({
      modEnabled: false,
      alreadyShown: true,
      reducedMotion: true,
      forceShow: true,
    }),
    true,
  );
});

test('resolveSplashAssetUrl handles root and reverse-proxy basenames cleanly', () => {
  assert.equal(resolveSplashAssetUrl('', SPLASH_VIDEO_PATH), '/splash/neo3-gold-coin-v1.mp4');
  assert.equal(resolveSplashAssetUrl('/', SPLASH_POSTER_PATH), '/splash/neo3-gold-coin-poster-v1.jpg');
  assert.equal(resolveSplashAssetUrl('/ai', SPLASH_VIDEO_PATH), '/ai/splash/neo3-gold-coin-v1.mp4');
  assert.equal(resolveSplashAssetUrl('/ai/', SPLASH_POSTER_PATH), '/ai/splash/neo3-gold-coin-poster-v1.jpg');
});

test('sessionStorage helpers persist the flag and tolerate blocked storage', () => {
  const map = new Map<string, string>();
  const memoryStorage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };

  assert.equal(wasLaunchSplashShown(memoryStorage), false);
  markLaunchSplashShown(memoryStorage);
  assert.equal(map.get(SPLASH_STORAGE_KEY), '1');
  assert.equal(wasLaunchSplashShown(memoryStorage), true);

  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('SecurityError');
    },
  };
  assert.equal(wasLaunchSplashShown(throwingStorage), false);
  assert.doesNotThrow(() => markLaunchSplashShown(throwingStorage));
});

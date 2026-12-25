import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';
import { readVoiceConfig, voiceConfigHeaders, VOICE_CONFIG_SYNC_EVENT } from '../../../hooks/useVoiceConfig';
import { UI_PREFERENCE_DEFAULTS } from '../../../hooks/useUiPreferences';

// Voice UI is gated on the `voiceEnabled` UI preference (toggled in Quick Settings /
// the Settings modal) and a configured voice backend.
const STORAGE_KEY = 'uiPreferences';
const SYNC_EVENT = 'ui-preferences:sync';
// One request in flight per set of voice headers: a key typed while an older
// check runs must get its own answer.
let healthRequest: { signature: string; promise: Promise<boolean> } | null = null;

function checkVoiceHealth(): Promise<boolean> {
  // The user's own key (Settings -> Voice) counts: a server with no voice
  // backend of its own sends that key to Groq.
  const headers = voiceConfigHeaders();
  const signature = JSON.stringify(headers);
  if (healthRequest?.signature === signature) return healthRequest.promise;
  const entry = {
    signature,
    promise: authenticatedFetch('/api/voice/health', { headers })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Voice health check failed (${response.status})`);
        const data = await response.json();
        return data?.configured === true;
      })
      .finally(() => {
        if (healthRequest === entry) healthRequest = null;
      }),
  };
  healthRequest = entry;
  return entry.promise;
}

function readVoiceEnabled(): boolean {
  // No stored preference yet (fresh browser) -> use the shared default, so the
  // mic shows out of the box. An explicit stored value always wins.
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return UI_PREFERENCE_DEFAULTS.voiceEnabled;
    const parsed = JSON.parse(raw);
    if (parsed?.voiceEnabled === undefined) return UI_PREFERENCE_DEFAULTS.voiceEnabled;
    return parsed.voiceEnabled === true || parsed.voiceEnabled === 'true';
  } catch {
    return UI_PREFERENCE_DEFAULTS.voiceEnabled;
  }
}

const RETRY_BASE_MS = 3_000;
const RETRY_MAX_MS = 30_000;

export function useVoiceAvailable(): boolean {
  const [enabled, setEnabled] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : readVoiceEnabled(),
  );
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    const update = () => setEnabled(readVoiceEnabled());
    window.addEventListener('storage', update);
    window.addEventListener(SYNC_EVENT, update as EventListener);
    return () => {
      window.removeEventListener('storage', update);
      window.removeEventListener(SYNC_EVENT, update as EventListener);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let requestId = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelay = RETRY_BASE_MS;
    // Track whether the last check failed transiently (network/5xx) rather than
    // receiving an explicit `{ configured: false }` answer from the server.
    let needsRetry = false;

    const clearRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const scheduleRetry = () => {
      clearRetry();
      const delay = retryDelay;
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (active && needsRetry) void check();
      }, delay);
    };

    const check = async () => {
      clearRetry();
      if (!enabled) {
        needsRetry = false;
        setAvailable(false);
        return;
      }
      if (readVoiceConfig().baseUrl.trim()) {
        needsRetry = false;
        setAvailable(true);
        return;
      }
      const id = ++requestId;
      try {
        const result = await checkVoiceHealth();
        if (active && id === requestId) {
          needsRetry = false;
          retryDelay = RETRY_BASE_MS;
          setAvailable(result);
        }
      } catch {
        if (active && id === requestId) {
          needsRetry = true;
          setAvailable(false);
          scheduleRetry();
        }
      }
    };

    const retryIfNeeded = () => {
      if (!active || !needsRetry) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      retryDelay = RETRY_BASE_MS;
      void check();
    };

    void check();
    window.addEventListener(VOICE_CONFIG_SYNC_EVENT, check);
    window.addEventListener('online', retryIfNeeded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', retryIfNeeded);
    }
    return () => {
      active = false;
      clearRetry();
      window.removeEventListener(VOICE_CONFIG_SYNC_EVENT, check);
      window.removeEventListener('online', retryIfNeeded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', retryIfNeeded);
      }
    };
  }, [enabled]);

  return enabled && available;
}

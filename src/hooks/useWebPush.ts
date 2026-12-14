import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '../utils/api';
import {
  disableLiveDesktopPush,
  enableLiveDesktopPush,
  ensureLiveDesktopPushStarted,
  isElectronRenderer,
  isLiveDesktopPushEnabled,
  isLiveDesktopPushSupported,
} from '../utils/liveDesktopNotifications';

type WebPushState = {
  permission: NotificationPermission | 'unsupported';
  isSubscribed: boolean;
  isLoading: boolean;
  mode: 'webpush' | 'desktop-ws' | 'none';
  subscribe: () => Promise<void>;
  unsubscribe: () => Promise<void>;
};

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function useWebPush(): WebPushState {
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (
      typeof window === 'undefined'
      || Boolean((window as any).cloudcliDesktopNotifications)
      || !('Notification' in window)
    ) {
      return 'unsupported';
    }
    return Notification.permission;
  });
  const [isSubscribed, setIsSubscribed] = useState<boolean>(() => isLiveDesktopPushEnabled());
  const [mode, setMode] = useState<'webpush' | 'desktop-ws' | 'none'>(() => (
    isLiveDesktopPushEnabled() ? 'desktop-ws' : 'none'
  ));
  const [isLoading, setIsLoading] = useState(false);

  // Check existing subscription on mount
  useEffect(() => {
    if (permission === 'unsupported') return;

    if (isLiveDesktopPushEnabled()) {
      ensureLiveDesktopPushStarted();
      setIsSubscribed(true);
      setMode('desktop-ws');
      return;
    }

    if (isElectronRenderer() || !('serviceWorker' in navigator)) return;

    navigator.serviceWorker.ready.then((registration) => {
      registration.pushManager.getSubscription().then((sub) => {
        if (sub !== null) {
          setIsSubscribed(true);
          setMode('webpush');
        }
      }).catch(() => undefined);
    }).catch(() => {
      // SW not ready yet
    });
  }, [permission]);

  const subscribe = useCallback(async () => {
    if (permission === 'unsupported') {
      throw new Error('Уведомления не поддерживаются в этом окне.');
    }
    setIsLoading(true);

    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        throw new Error('Разрешение на уведомления отклонено — включи его в настройках системы.');
      }

      // Electron (Neo3 AI.exe) has no Google FCM push service: use the server's /desktop-notifications WS bridge.
      if (isElectronRenderer() || !('serviceWorker' in navigator)) {
        await enableLiveDesktopPush();
        setIsSubscribed(true);
        setMode('desktop-ws');
        return;
      }

      try {
        const keyRes = await authenticatedFetch('/api/settings/push/vapid-public-key');
        if (!keyRes.ok) {
          throw new Error(`VAPID key HTTP ${keyRes.status}`);
        }
        const { publicKey } = await keyRes.json();

        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey).buffer as ArrayBuffer,
        });

        const subJson = subscription.toJSON();
        const subRes = await authenticatedFetch('/api/settings/push/subscribe', {
          method: 'POST',
          body: JSON.stringify({
            endpoint: subJson.endpoint,
            keys: subJson.keys,
          }),
        });
        if (!subRes.ok) {
          throw new Error(`Subscribe HTTP ${subRes.status}`);
        }

        setIsSubscribed(true);
        setMode('webpush');
      } catch (webPushErr) {
        // Fallback for browsers / WebViews where FCM pushManager.subscribe fails (e.g. blocked or stripped Chromium).
        if (isLiveDesktopPushSupported()) {
          await enableLiveDesktopPush();
          setIsSubscribed(true);
          setMode('desktop-ws');
          return;
        }
        throw webPushErr;
      }
    } catch (err) {
      console.error('Push subscribe failed:', err);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [permission]);

  const unsubscribe = useCallback(async () => {
    setIsLoading(true);
    try {
      await disableLiveDesktopPush();
      if ('serviceWorker' in navigator && !isElectronRenderer()) {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
          const endpoint = subscription.endpoint;
          await subscription.unsubscribe();
          await authenticatedFetch('/api/settings/push/unsubscribe', {
            method: 'POST',
            body: JSON.stringify({ endpoint }),
          });
        }
      }
      setIsSubscribed(false);
      setMode('none');
    } catch (err) {
      console.error('Push unsubscribe failed:', err);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, []);

  return { permission, isSubscribed, isLoading, mode, subscribe, unsubscribe };
}

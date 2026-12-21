import { requestHubPanel } from '../components/hub/hubPanels';
import { isProjectRouteState, isSessionPathname } from '../hooks/projectRouteState';

import { authenticatedFetch } from './api';

const ENABLED_KEY = 'neo3_live_desktop_push_enabled';
const DEVICE_ID_KEY = 'neo3_live_desktop_push_device_id';

type IncomingPayload = {
  title?: string;
  body?: string;
  close?: boolean;
  silent?: boolean;
  requireInteraction?: boolean;
  data?: {
    tag?: string;
    panel?: string;
    urlPath?: string;
    sessionId?: string;
  };
};

type ServerMessage = {
  type?: string;
  id?: string;
  deviceId?: string;
  enabled?: boolean;
  message?: string;
  payload?: IncomingPayload;
};

let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectDelayMs = 3_000;
let activeNotifications = new Map<string, Notification>();
let pendingRegisterResolve: (() => void) | null = null;
let pendingRegisterReject: ((err: Error) => void) | null = null;

export function isElectronRenderer(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /\bElectron\//i.test(navigator.userAgent || '');
}

export function isLiveDesktopPushSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window && 'WebSocket' in window;
}

export function isLiveDesktopPushEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(ENABLED_KEY) === '1' && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const id = `web-desktop-${random}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return `web-desktop-${Date.now().toString(36)}`;
  }
}

function buildSocketUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const token = localStorage.getItem('auth-token');
  if (!token) return null;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/desktop-notifications?token=${encodeURIComponent(token)}`;
}

function clearReconnectTimer(): void {
  if (reconnectTimer != null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function showBrowserNotification(payload: IncomingPayload): void {
  if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') {
    return;
  }
  const tag = typeof payload.data?.tag === 'string' && payload.data.tag ? payload.data.tag : undefined;

  if (payload.close && tag) {
    const prev = activeNotifications.get(tag);
    if (prev) {
      try {
        prev.close();
      } catch {
        // Ignore already closed notifications
      }
      activeNotifications.delete(tag);
    }
    return;
  }

  try {
    const notification = new Notification(payload.title || 'Neo3', {
      body: payload.body || '',
      icon: '/logo-256.png',
      tag,
      silent: payload.silent === true,
      requireInteraction: payload.requireInteraction === true,
    });

    if (tag) {
      activeNotifications.set(tag, notification);
    }

    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus restriction
      }
      if (payload.data?.panel === 'consigliere') {
        requestHubPanel('consigliere');
      } else if (typeof payload.data?.urlPath === 'string' && payload.data.urlPath.startsWith('/')) {
        if (window.location.pathname !== payload.data.urlPath) {
          const currentState = window.history.state as { idx?: number; usr?: unknown } | null;
          const replace = isSessionPathname(window.location.pathname) || isProjectRouteState(currentState?.usr);
          if (replace) {
            window.history.replaceState(currentState ?? {}, '', payload.data.urlPath);
          } else {
            window.history.pushState({}, '', payload.data.urlPath);
          }
          window.dispatchEvent(new PopStateEvent('popstate'));
        }
      }
      notification.close();
    };

    notification.onclose = () => {
      if (tag && activeNotifications.get(tag) === notification) {
        activeNotifications.delete(tag);
      }
    };
  } catch (err) {
    console.warn('[live-desktop-push] Notification display failed:', err);
  }
}

function scheduleReconnect(): void {
  clearReconnectTimer();
  if (!isLiveDesktopPushEnabled()) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 30_000);
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connectSocket();
  }, delay);
}

function connectSocket(): void {
  if (typeof window === 'undefined') return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const wsUrl = buildSocketUrl();
  if (!wsUrl) {
    const err = new Error('Нет токена авторизации для канала уведомлений.');
    pendingRegisterReject?.(err);
    pendingRegisterResolve = null;
    pendingRegisterReject = null;
    return;
  }

  clearReconnectTimer();

  const ws = new WebSocket(wsUrl);
  socket = ws;

  ws.onopen = () => {
    reconnectDelayMs = 3_000;
    const label = isElectronRenderer() ? 'Neo3 AI (Desktop)' : 'Neo3 (Browser)';
    ws.send(JSON.stringify({
      type: 'register',
      deviceId: getOrCreateDeviceId(),
      label,
      platform: navigator.platform || 'desktop',
      appVersion: 'web-bridge',
    }));
  };

  ws.onmessage = (event) => {
    let msg: ServerMessage | null = null;
    try {
      msg = JSON.parse(String(event.data || '{}')) as ServerMessage;
    } catch {
      return;
    }
    if (!msg) return;

    if (msg.type === 'registered') {
      pendingRegisterResolve?.();
      pendingRegisterResolve = null;
      pendingRegisterReject = null;
      return;
    }

    if (msg.type === 'error') {
      const err = new Error(msg.message || 'Сервер отклонил регистрацию уведомлений.');
      pendingRegisterReject?.(err);
      pendingRegisterResolve = null;
      pendingRegisterReject = null;
      return;
    }

    if (msg.type === 'notification' && msg.payload) {
      showBrowserNotification(msg.payload);
      if (msg.id && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'notification_ack', id: msg.id }));
      }
    }
  };

  ws.onerror = () => {
    // onclose handles reconnect/rejection
  };

  ws.onclose = () => {
    if (socket === ws) {
      socket = null;
    }
    if (pendingRegisterReject) {
      pendingRegisterReject(new Error('Соединение канала уведомлений закрылось до регистрации.'));
      pendingRegisterResolve = null;
      pendingRegisterReject = null;
    }
    scheduleReconnect();
  };
}

async function markServerDesktopChannel(enabled: boolean): Promise<void> {
  const res = await authenticatedFetch('/api/settings/notification-preferences');
  const data = await res.json().catch(() => ({}));
  const prefs = data?.preferences || {};
  await authenticatedFetch('/api/settings/notification-preferences', {
    method: 'PUT',
    body: JSON.stringify({
      ...prefs,
      channels: { ...(prefs.channels || {}), desktop: enabled },
    }),
  });
}

export function ensureLiveDesktopPushStarted(): void {
  if (!isLiveDesktopPushSupported()) return;
  if (!isLiveDesktopPushEnabled()) return;
  connectSocket();
}

export async function enableLiveDesktopPush(): Promise<void> {
  if (!isLiveDesktopPushSupported()) {
    throw new Error('Системные уведомления не поддерживаются в этом окне.');
  }

  const perm = Notification.permission === 'granted'
    ? 'granted'
    : await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error('Уведомления заблокированы — разреши их в настройках системы.');
  }

  localStorage.setItem(ENABLED_KEY, '1');
  await markServerDesktopChannel(true).catch(() => undefined);

  if (!socket || socket.readyState !== WebSocket.OPEN) {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        pendingRegisterResolve = null;
        pendingRegisterReject = null;
        reject(new Error('Не удалось подключить канал уведомлений за 6 секунд.'));
      }, 6_000);

      pendingRegisterResolve = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      pendingRegisterReject = (err) => {
        window.clearTimeout(timeout);
        reject(err);
      };
      connectSocket();
    });
  }

  showBrowserNotification({
    title: 'Пуши Neo3 включены',
    body: 'Дедлайны канцелярии и уведомления агентов теперь будут приходить сюда.',
    data: { tag: 'neo3:push-enabled', panel: 'consigliere' },
  });
}

export async function disableLiveDesktopPush(): Promise<void> {
  try {
    localStorage.removeItem(ENABLED_KEY);
  } catch {
    // Ignore storage errors
  }
  clearReconnectTimer();
  if (socket) {
    try {
      socket.close();
    } catch {
      // Ignore close errors
    }
    socket = null;
  }
  activeNotifications = new Map();
  await markServerDesktopChannel(false).catch(() => undefined);
}

export function sendTestDesktopNotification(): void {
  showBrowserNotification({
    title: 'Neo3 · Проверка пушей',
    body: 'Системные уведомления работают — напоминания по дедлайнам придут сюда.',
    data: { tag: `neo3:test:${Date.now()}`, panel: 'consigliere' },
  });
}

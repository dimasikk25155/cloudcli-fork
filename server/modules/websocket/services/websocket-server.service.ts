import type { Server as HttpServer } from 'node:http';

import { WebSocketServer, type VerifyClientCallbackSync } from 'ws';

import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { verifyWebSocketClient } from '@/modules/websocket/services/websocket-auth.service.js';
import { handlePluginWsProxy } from '@/modules/websocket/services/plugin-websocket-proxy.service.js';
import { handleShellConnection } from '@/modules/websocket/services/shell-websocket.service.js';
import { handleDesktopNotificationsConnection } from '@/modules/notifications/index.js';
import { isAdminUser } from '@/shared/project-access.js';
import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';

type WebSocketServerDependencies = {
  verifyClient: Parameters<typeof verifyWebSocketClient>[1];
  chat: Parameters<typeof handleChatConnection>[2];
  shell: Parameters<typeof handleShellConnection>[1];
  getPluginPort: Parameters<typeof handlePluginWsProxy>[2];
};

/**
 * Creates and wires the server-wide websocket gateway used for chat, shell, and
 * plugin proxy routes.
 */
export function createWebSocketServer(
  server: HttpServer,
  dependencies: WebSocketServerDependencies
): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    verifyClient: ((
      info: Parameters<VerifyClientCallbackSync<AuthenticatedWebSocketRequest>>[0]
    ) => verifyWebSocketClient(info, dependencies.verifyClient)),
  });

  wss.on('connection', (ws, request) => {
    // Keep WebSocket alive across reverse-proxy idle timeouts (Cloudflare ~100s,
    // AWS ALB 60s, nginx 60s, etc.). Without app-level pings these connections
    // are silently torn down even when the UI is active, causing repeated
    // reconnect cycles. ws library heartbeat is opt-in.
    //
    // Pong tracking reaps half-open sockets (mobile sleep, network drop):
    // browsers answer pings at the protocol level, so a socket that misses a
    // whole ping cycle is dead even though readyState still says OPEN.
    // Without terminate() the writer keeps sending into the void until TCP
    // gives up, minutes later.
    const HEARTBEAT_INTERVAL_MS = 15_000;
    const MAX_MISSED_PONGS = 3;
    const incomingRequest = request as AuthenticatedWebSocketRequest;
    const url = incomingRequest.url ?? '/';
    const pathname = new URL(url, 'http://localhost').pathname;

    let missedPongs = 0;
    ws.on('pong', () => { missedPongs = 0; });
    ws.on('message', () => { missedPongs = 0; });
    const heartbeat = setInterval(() => {
      if (ws.readyState !== ws.OPEN) return;
      if (missedPongs >= MAX_MISSED_PONGS) {
        console.log('[WS] No pong within heartbeat window — terminating dead socket');
        ws.terminate();
        return;
      }
      missedPongs += 1;
      try {
        ws.ping();
        // Browsers answer protocol pings invisibly to JS, so long silent model
        // thinking phases tripped the client stall watchdog and tore down
        // healthy sockets every 30s. Emit a tiny JSON heartbeat on /ws so the
        // client's lastFrameAt reflects real socket liveness.
        if (pathname === '/ws') {
          ws.send(JSON.stringify({ kind: 'heartbeat', timestamp: Date.now() }));
        }
      } catch {
        // socket may have been closed concurrently — interval will be cleared below
      }
    }, HEARTBEAT_INTERVAL_MS);
    const stopHeartbeat = () => clearInterval(heartbeat);
    ws.on('close', stopHeartbeat);
    ws.on('error', stopHeartbeat);

    if (pathname === '/shell') {
      // DISABLE_TERMINAL locks down the raw shell for restricted instances
      // (e.g. a shared user's isolated instance). This is the real gate —
      // hiding the UI tab is only cosmetic.
      if (process.env.DISABLE_TERMINAL === '1') {
        try { ws.close(1008, 'Terminal disabled'); } catch { /* already closing */ }
        return;
      }
      handleShellConnection(ws, dependencies.shell, incomingRequest);
      return;
    }

    if (pathname === '/ws') {
      handleChatConnection(ws, incomingRequest, dependencies.chat);
      return;
    }

    if (pathname === '/desktop-notifications') {
      handleDesktopNotificationsConnection(ws, incomingRequest);
      return;
    }

    if (pathname.startsWith('/plugin-ws/')) {
      // Plugins run on Dima's machine with his stored plugin secrets: admins only.
      if (!isAdminUser(incomingRequest.user)) {
        try { ws.close(1008, 'Admin access required'); } catch { /* already closing */ }
        return;
      }
      handlePluginWsProxy(ws, pathname, dependencies.getPluginPort);
      return;
    }

    console.log('[WARN] Unknown WebSocket path:', pathname);
    ws.close();
  });

  return wss;
}

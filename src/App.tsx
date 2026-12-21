import { BrowserRouter as Router, Navigate, Route, Routes } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';

import { ThemeProvider } from './contexts/ThemeContext';
import { AuthProvider, ProtectedRoute } from './components/auth';
import { WebSocketProvider } from './contexts/WebSocketContext';
import { PluginsProvider } from './contexts/PluginsContext';
import AppContent from './components/app/AppContent';
import LaunchSplashScreen from './components/branding/LaunchSplashScreen';
import ErrorBoundary from './components/main-content/view/ErrorBoundary';
import { seedHomeHistoryEntry } from './hooks/projectRouteState';
import i18n from './i18n/config.js';

const DEPLOYMENT_ASSET_DIRECTORIES = new Set(['assets', 'static', 'icons', 'images']);

/**
 * Detect the router basename from explicit runtime config or deployment hints.
 *
 * CloudCLI can be served from a path prefix by a reverse proxy, for example:
 *   /ai/manifest.json
 *   /ai/assets/index-abc123.js
 *   /ai/icons/icon-192x192.png
 *
 * React Router needs that prefix as its basename, but the packaged app should
 * also keep working when served directly from the domain root. The direct-root
 * case is easy to misread because asset URLs such as /icons/icon-192x192.png
 * contain a directory even though there is no application basename.
 */
function detectRouterBasename() {
  const explicitBasename = typeof window !== 'undefined' ? window.__ROUTER_BASENAME__ || '' : '';
  if (explicitBasename) {
    // Keep the deployment escape hatch authoritative. A trailing slash is
    // harmless for humans but React Router expects a normalized basename.
    return explicitBasename.replace(/\/+$/, '');
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return '';
  }

  const candidatePaths = [
    { kind: 'manifest' as const, value: document.querySelector('link[rel="manifest"]')?.getAttribute('href') },
    { kind: 'script' as const, value: document.querySelector('script[type="module"][src]')?.getAttribute('src') },
    ...Array.from(
      document.querySelectorAll(
        'link[rel~="icon"][href], link[rel="apple-touch-icon"][href], link[rel="apple-touch-icon-precomposed"][href], link[rel="mask-icon"][href]'
      )
    ).map((node) => ({
      kind: 'icon' as const,
      value: node.getAttribute('href'),
    })),
  ].filter((candidate): candidate is { kind: 'manifest' | 'script' | 'icon'; value: string } => Boolean(candidate.value));

  let detectedBasename = '';
  for (const candidate of candidatePaths) {
    try {
      const candidateUrl = new URL(candidate.value, document.baseURI || window.location.href);
      if (candidateUrl.origin !== window.location.origin) {
        continue;
      }

      const pathname = candidateUrl.pathname;
      const normalizedPathname = pathname.replace(/\/+$/, '');

      let normalized = '';
      if (candidate.kind === 'script') {
        const match = normalizedPathname.match(/^(.*)\/assets\//);
        normalized = match?.[1] ? match[1].replace(/\/+$/, '') : '';
      } else {
        const manifestMatch = normalizedPathname.match(/^(.*)\/(?:manifest\.json|site\.webmanifest)$/);
        const iconMatch = normalizedPathname.match(
          /^(.*)\/(?:favicon(?:\.[^/]+)?|apple-touch-icon(?:-[^/]+)?(?:\.[^/]+)?|mask-icon(?:\.[^/]+)?|[^/]*icon[^/]*)$/
        );
        const match = candidate.kind === 'manifest' ? manifestMatch : iconMatch;
        if (match?.[1]) {
          const segments = match[1].split('/').filter(Boolean);

          // Strip directories that describe where static files live, not where
          // the app is mounted. This must also run for a single segment:
          //   /icons/icon-192x192.png       -> ''
          //   /ai/icons/icon-192x192.png    -> '/ai'
          // The previous implementation only stripped while more than one
          // segment remained, which incorrectly turned root deployments into a
          // Router basename of /icons and caused a blank page after login.
          while (segments.length > 0 && DEPLOYMENT_ASSET_DIRECTORIES.has(segments[segments.length - 1])) {
            segments.pop();
          }

          normalized = segments.length > 0 ? `/${segments.join('/')}` : '';
        }
      }

      if (normalized.length > detectedBasename.length) {
        detectedBasename = normalized;
      }
    } catch {
      // Ignore invalid candidate URLs and continue checking other hints.
    }
  }

  return detectedBasename;
}

let didSeedInitialHistory = false;

export default function App() {
  const routerBasename = detectRouterBasename();

  if (!didSeedInitialHistory) {
    didSeedInitialHistory = true;
    seedHomeHistoryEntry(routerBasename);
  }

  return (
    <I18nextProvider i18n={i18n}>
      {/* AuthProvider выше ThemeProvider: тема перечитывает настройки аккаунта
          после входа, а узнать о входе можно только изнутри AuthProvider. */}
      <AuthProvider>
        <ThemeProvider>
          <WebSocketProvider>
            <PluginsProvider>
              <LaunchSplashScreen basename={routerBasename} />
              <ProtectedRoute>
                <ErrorBoundary
                  showDetails
                  renderFallback={({ error, resetErrorBoundary }) => (
                    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
                      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-lg">
                        <h2 className="text-base font-semibold">Не удалось открыть интерфейс</h2>
                        <p className="mt-2 text-sm text-muted-foreground">
                          {error instanceof Error ? error.message : String(error)}
                        </p>
                        <div className="mt-5 flex justify-center gap-3">
                          <button
                            type="button"
                            onClick={resetErrorBoundary}
                            className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
                          >
                            Повторить
                          </button>
                          <button
                            type="button"
                            onClick={() => window.location.reload()}
                            className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground"
                          >
                            Обновить страницу
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                >
                  <Router basename={routerBasename}>
                    <Routes>
                      <Route path="/" element={<AppContent />} />
                      <Route path="/session/:sessionId" element={<AppContent />} />
                      <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                  </Router>
                </ErrorBoundary>
              </ProtectedRoute>
            </PluginsProvider>
          </WebSocketProvider>
        </ThemeProvider>
      </AuthProvider>
    </I18nextProvider>
  );
}

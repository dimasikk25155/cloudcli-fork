#!/usr/bin/env node

// Load environment variables before other imports execute
import './load-env.js';
import { workspaceRoutes, publicIntakeRoutes } from './modules/agent-workspace/runtime.js';
import fs, { promises as fsPromises } from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';

// cross-spawn is a drop-in for child_process.spawn that resolves .cmd
// shims/PATHEXT on Windows and delegates to the native spawn elsewhere.
import spawn from 'cross-spawn';
import express from 'express';
import cors from 'cors';
import mime from 'mime-types';

import { WORKSPACES_ROOT, apiErrorHandler, validateWorkspacePath } from '@/shared/utils.js';
import { checkUsageGuard } from '@/shared/claude-usage.js';
import { createClientBuildReader } from '@/shared/client-build-version.js';
import { closeSessionsWatcher, initializeSessionsWatcher } from '@/modules/providers/index.js';
import { broadcastProjectEvent, chatRunRegistry, createAgentRunControl, createAutoRelayRunControl, createPermissionAnswerEngine, createQueuedSendControl, createThreadRunControl, createWebSocketServer } from '@/modules/websocket/index.js';

import { getConnectableHost } from '../shared/networkHosts.js';

import { findAppRoot, getModuleDir } from './utils/runtime-paths.js';
import { findByBasename, getSearchRoots, resolveProjectFilePath } from './utils/file-reference-resolver.js';
import fileShareRoutes, { serveSharedFile } from './routes/file-share.js';
import { createFilePreviewRoutes } from './modules/file-preview/file-preview.routes.js';
import { createFileOpenRouter } from './modules/file-open/index.js';
import autopilotRoutes, { serveAutopilotAsset } from './routes/autopilot.js';
import {
    queryClaudeSDK,
    abortClaudeSDKSession,
    stopClaudeTask,
    getClaudeBackgroundTasks,
    sendToHeldClaudeRun,
    releaseHeldClaudeRun,
    abortAllActiveClaudeSDKSessions,
    resolveToolApproval,
    getPendingApprovalsForSession,
    getPendingApprovalById,
} from './claude-sdk.js';
import {
    spawnCursor,
    abortCursorSession,
} from './cursor-cli.js';
import {
    queryCodex,
    abortCodexSession,
    getCodexBackgroundTasks,
    stopCodexTask,
} from './openai-codex.js';
import {
    spawnOpenCode,
    abortOpenCodeSession,
} from './opencode-cli.js';
import {
    spawnKimi,
    abortKimiSession,
} from './kimi-cli.js';
import {
    spawnGemini,
    abortGeminiSession,
} from './gemini-cli.js';
import {
    spawnGrok,
    abortGrokSession,
    getGrokBackgroundTasks,
    stopGrokTask,
} from './grok-cli.js';
import {
    stripAnsiSequences,
    normalizeDetectedUrl,
    extractUrlsFromText,
    shouldAutoOpenUrlFromOutput,
} from './utils/url-detection.js';
import gitRoutes from './routes/git.js';
import authRoutes from './routes/auth.js';
import cursorRoutes from './routes/cursor.js';
import commandsRoutes from './routes/commands.js';
import settingsRoutes from './routes/settings.js';
import usageRoutes from './routes/usage.js';
import agentRoutes from './routes/agent.js';
import projectModuleRoutes from './modules/projects/projects.routes.js';
import notificationRoutes from './modules/notifications/notifications.routes.js';
import governanceRoutes from './modules/governance/governance.routes.js';
import nightshiftRoutes from './modules/nightshift/nightshift.routes.js';
import pipelinesRoutes from './modules/pipelines/pipelines.routes.js';
import schedulesRoutes from './modules/schedules/schedules.routes.js';
import telegramRoutes from './modules/telegram/telegram.routes.js';
import telegramWebhookRoutes from './modules/telegram/telegram-webhook.routes.js';
import { telegramAttention } from './modules/telegram/index.js';
import vpsRoutes, { vpsIngestRouter } from './modules/vps/vps.routes.js';
import { startAlertLoop } from './modules/vps/vps-alerts.service.js';
import { krabikRoutes, startKrabikWatch } from './modules/krabik/index.js';
import { duetRoutes, startDuetWatch } from './modules/duet/index.js';
import { bridgeRoutes, startBridgeWatch } from './modules/bridge/index.js';
import { agentsRoutes, agentsService } from './modules/agents/index.js';
import { agentQueueRoutes, startAgentQueueWatch, stopAgentQueueWatch } from './modules/agent-queue/index.js';
import { startScheduleResultWatch, stopScheduleResultWatch } from './modules/schedules/schedule-result-watch.js';
import { safariLiveRoutes, safariLiveService, serveSafariLiveStream } from './modules/safari-live/index.js';
import stickyPushRoutes from './modules/sticky-push/sticky-push.routes.js';
import billingFeedRoutes from './modules/billing-feed/billing-feed.routes.js';
import { sessionAttention, sessionAttentionRoutes } from './modules/session-attention/index.js';
import secretsStashRoutes from './modules/secrets-stash/secrets-stash.routes.js';
import claudeApiAccessRoutes from './modules/claude-api-access/claude-api-access.routes.js';
import { secretRequestsRoutes } from './modules/secret-requests/index.js';
import { sessionLinksRoutes, btwService } from './modules/session-links/index.js';
import { createSessionMoveRoutes, sessionMoveService } from './modules/session-move/index.js';
import { codeStatusRoutes } from './modules/code-status/index.js';
// «Рабочий стол» (сборка 04.11.2026): модули смонтированы здесь один раз,
// их роуты наполняют свои таски без правки этого файла.
import { masterSessionRoutes, setMasterSessionRunControl } from './modules/master-session/index.js';
import { artifactsRoutes, setArtifactsChangedListener } from './modules/artifacts/index.js';
import { sidebarGroupsRoutes } from './modules/sidebar-groups/index.js';
import { goalsBoardRoutes } from './modules/goals-board/index.js';
import { settingsProfileRoutes } from './modules/settings-profile/index.js';
import { diagnosticsRoutes } from './modules/diagnostics/index.js';
import { startKeepAwake } from './modules/keep-awake/index.js';
import { sessionTokenUsageRoute } from './routes/session-token-usage.js';
import { relayRoutes } from './modules/relay/index.js';
import { autoRelayRoutes, autoRelayService } from './modules/auto-relay/index.js';
import { queuedAttentionListener, queuedMessagesRoutes, queuedMessagesService, setQueuedSendControl } from './modules/queued-messages/index.js';
import { improvementIdeas } from './modules/improvement-ideas/improvement-ideas.service.js';
import { createImprovementIdeasRouter } from './modules/improvement-ideas/improvement-ideas.routes.js';
import { createIdeaRunControl } from './modules/websocket/services/chat-websocket.service.js';
import { memorySuggestionsRoutes, startMemorySuggestionsLoop } from './modules/memory-suggestions/index.js';
import { pendingAnswers, pendingAnswersRoutes } from './modules/pending-answers/index.js';
import { registerThreadsMcp, shouldRegisterThreadsMcp, threadsRoutes, threadsService, threadTokens } from './modules/threads/index.js';
import { teamTelegramRoutes } from './modules/team-telegram/index.js';
import { teamKieRoutes } from './modules/team-kie/index.js';
import { createAttentionPushListener } from './modules/notifications/index.js';
import userRoutes from './routes/user.js';
import adminRoutes from './routes/admin.js';
import pluginsRoutes from './routes/plugins.js';
import providerRoutes from './modules/providers/provider.routes.js';
import voiceRoutes from './voice-proxy.js';
import browserUseRoutes from './modules/browser-use/browser-use.routes.js';
import { assetsRoutes } from './modules/assets/index.js';
import browserUseMcpRoutes from './modules/browser-use/browser-use-mcp.routes.js';
import { browserUseService } from './modules/browser-use/browser-use.service.js';
import { startEnabledPluginServers, stopAllPlugins, getPluginPort } from './utils/plugin-process-manager.js';
import { initializeDatabase, projectsDb, sessionsDb } from './modules/database/index.js';
import { configureWebPush } from './services/vapid-keys.js';
import { validateApiKey, authenticateToken, authenticateWebSocket, requireAdmin, requireProjectParamAccess } from './middleware/auth.js';
import { noStoreApi } from './middleware/no-store.js';
import { IS_PLATFORM } from './constants/config.js';
import { createUpstreamChecker, mountUpstreamRoutes } from './modules/upstream-updates/index.js';
import { c } from './utils/colors.js';

const __dirname = getModuleDir(import.meta.url);
// The server source runs from /server, while the compiled output runs from /dist-server/server.
// Resolving the app root once keeps every repo-level lookup below aligned across both layouts.
const APP_ROOT = findAppRoot(__dirname);
const installMode = fs.existsSync(path.join(APP_ROOT, '.git')) ? 'git' : 'npm';
const readClientBuildId = createClientBuildReader(path.join(APP_ROOT, 'dist', 'index.html'));
// Version of the code that is actually running, captured once at process
// startup. This intentionally does NOT re-read package.json per request: after
// an update replaces the files on disk, package.json reflects the NEW version
// while this long-lived process still runs the OLD code. The frontend bundle is
// rebuilt on update, so a mismatch between this value and the frontend's
// build-time version means the server was updated but not restarted.
const RUNNING_VERSION = (() => {
    try {
        return JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version || null;
    } catch {
        return null;
    }
})();
const MAX_FILE_UPLOAD_SIZE_MB = 200;
const MAX_FILE_UPLOAD_SIZE_BYTES = MAX_FILE_UPLOAD_SIZE_MB * 1024 * 1024;
const MAX_FILE_UPLOAD_COUNT = 20;

console.log('SERVER_PORT from env:', process.env.SERVER_PORT);

function readUsageNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

const app = express();
const server = http.createServer(app);

// Engine runtimes shared by the chat websocket and answers from push/Telegram.
const chatDependencies = {
    spawnFns: {
        claude: queryClaudeSDK,
        cursor: spawnCursor,
        codex: queryCodex,
        opencode: spawnOpenCode,
        kimi: spawnKimi,
        gemini: spawnGemini,
        grok: spawnGrok,
    },
    abortFns: {
        claude: abortClaudeSDKSession,
        cursor: abortCursorSession,
        codex: abortCodexSession,
        opencode: abortOpenCodeSession,
        kimi: abortKimiSession,
        gemini: abortGeminiSession,
        grok: abortGrokSession,
    },
    // «Стоп»: Claude through the SDK's stopTask; Codex and Grok have no such
    // API — the command's own process under the engine process is stopped,
    // and a row gets the button only when that process was found
    // (server/shared/process-tree.ts).
    stopTaskFns: {
        claude: stopClaudeTask,
        codex: stopCodexTask,
        grok: stopGrokTask,
    },
    backgroundTasksFns: {
        claude: getClaudeBackgroundTasks,
        codex: getCodexBackgroundTasks,
        grok: getGrokBackgroundTasks,
    },
    // «Фон доживает до конца»: a Claude process kept for its background takes
    // the chat's next message between turns (or lets go of the hold).
    heldInputFns: {
        claude: sendToHeldClaudeRun,
    },
    releaseHeldFns: {
        claude: releaseHeldClaudeRun,
    },
    // The queue asks Claude's 5-hour guard before it starts a run: the
    // runtime's own refusal comes after the message has left the queue.
    usageGuardFns: {
        claude: checkUsageGuard,
    },
    resolveToolApproval,
    getPendingApprovalsForSession,
    getPendingApprovalById,
};

// Answers from any channel (UI, push, Telegram) reach the engines through the
// same delivery the chat websocket uses.
pendingAnswers.setEngine(createPermissionAnswerEngine(chatDependencies));

// «Результаты»: a new version of any artifact (agent publish, auto-publish of a
// written page, manual edit) refreshes the list and the open tab of the project.
setArtifactsChangedListener(({ projectId, artifactId }) => {
  broadcastProjectEvent(JSON.stringify({ kind: 'artifacts_changed', projectId, artifactId, timestamp: new Date().toISOString() }), projectId);
});

// Agent threads (neo3-threads MCP): thread runs and the «Треды готовы» message
// go through the same chat gateway — registry, indicator, Stop.
threadsService.setRunControl(createThreadRunControl(chatDependencies));

// Auto-relay: the handoff request and the continuation's first message go
// through the same chat gateway — registry, indicator, Stop.
autoRelayService.setRunControl(createAutoRelayRunControl(chatDependencies));
improvementIdeas.setRunControl(createIdeaRunControl(chatDependencies));
// Side chat (/btw) starts its run through the same gateway.
btwService.setRunControl(createAutoRelayRunControl(chatDependencies));
// Master session sends text answers through the threads run control.
setMasterSessionRunControl(createThreadRunControl(chatDependencies));
// «Агенты»: the first message of a chat with an agent goes through the same gateway.
agentsService.setRunControl(createAgentRunControl(chatDependencies));
// «Очередь сообщений»: a message queued during a turn is sent by the server
// through the same gateway when the turn ends — no open tab is needed.
setQueuedSendControl(createQueuedSendControl(chatDependencies));

// Single WebSocket server that handles chat, shell, and plugin proxy paths.
const wss = createWebSocketServer(server, {
    verifyClient: {
        isPlatform: IS_PLATFORM,
        authenticateWebSocket,
    },
    chat: chatDependencies,
    shell: {
        resolveProviderSessionId: (sessionId, provider) => {
            const dbSession = sessionsDb.getSessionById(sessionId);
            if (dbSession) {
                return dbSession.provider_session_id ?? null;
            }

            return null;
        },
        stripAnsiSequences,
        normalizeDetectedUrl,
        extractUrlsFromText,
        shouldAutoOpenUrlFromOutput,
    },
    getPluginPort,
});

// Make WebSocket server available to routes
app.locals.wss = wss;

app.use(cors({ exposedHeaders: ['X-Refreshed-Token'] }));
// Only explicitly configured proxy addresses may supply the visitor IP.
const trustedProxies = (process.env.NEO3_TRUSTED_PROXIES || '').split(',').map(value => value.trim()).filter(Boolean);
app.set('trust proxy', trustedProxies.length ? trustedProxies : false);

// Public intake authenticates with form/session capabilities, never the staff API key.
app.use('/api/public-intake', publicIntakeRoutes);

app.use(express.json({
    limit: '50mb',
    type: (req) => {
        // Skip multipart/form-data requests (for file uploads like images)
        const contentType = req.headers['content-type'] || '';
        if (contentType.includes('multipart/form-data')) {
            return false;
        }
        return contentType.includes('json');
    }
}));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Public health check endpoint (no authentication required)
app.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        installMode,
        version: RUNNING_VERSION,
        clientBuild: readClientBuildId(),
    });
});

// API responses carry tokens and must not be cached or answered with 304
app.use('/api', noStoreApi);

// Agent threads API for the neo3-threads MCP server running inside engine
// processes. The thread token of the run is the credential (Bearer); mounted
// before the optional API key and every JWT check — the MCP has neither.
app.use('/api/threads', threadsRoutes);

// Telegram for teammates' jailed runs: read chats and fetch files into the
// project only (server/modules/team-telegram). Bearer = the run's token.
app.use('/api/team-mcp/telegram', teamTelegramRoutes);

// Kie.ai for allowed teammates: generation with Dima's key kept on the server,
// daily credit limit (server/modules/team-kie). Bearer = the same run token.
app.use('/api/team-mcp/kie', teamKieRoutes);


// Optional API key validation (if configured)
const filePreviewRoutes = createFilePreviewRoutes({ resolve: resolveProjectFilePath });
app.use('/api/file-preview', filePreviewRoutes.assets);

app.use('/api', validateApiKey);

// Authentication routes (public)
app.use('/api/auth', authRoutes);
app.use('/api/agent-workspace', authenticateToken, workspaceRoutes);

// Projects API Routes (protected)
app.use('/api/projects/:projectId/code-status', authenticateToken, codeStatusRoutes);
app.use('/api/projects/:projectId/files/preview', authenticateToken, requireProjectParamAccess, filePreviewRoutes.create);
// «Открыть файл где угодно»: найти названный в чате файл (мак, T7, Windows) и выдать ссылку просмотра.
app.use('/api/projects/:projectId/file-open', authenticateToken, requireProjectParamAccess, createFileOpenRouter({ searchRoots: getSearchRoots }));
// Артефакты проекта — до общего /api/projects, как code-status и file preview.
app.use('/api/projects/:projectId/artifacts', authenticateToken, artifactsRoutes);
app.use('/api/projects', authenticateToken, projectModuleRoutes);

// Chat image asset upload/serving (global ~/.cloudcli/assets store, protected)
app.use('/api/assets', authenticateToken, assetsRoutes);

// Git API Routes (protected)
app.use('/api/git', authenticateToken, gitRoutes);

// Cursor API Routes (protected)
app.use('/api/cursor', authenticateToken, requireAdmin, cursorRoutes);

// Commands API Routes (protected)
app.use('/api/commands', authenticateToken, commandsRoutes);

// Settings API Routes (protected)
app.use('/api/settings', authenticateToken, settingsRoutes);

// Subscription usage limits (protected)
app.use('/api/usage', authenticateToken, usageRoutes);

app.use('/api/notifications', authenticateToken, notificationRoutes);
// Push answer buttons. Public by design (the service worker has no JWT): the
// one-time token is the right to answer. Must stay before the protected
// /api/attention router below.
app.use('/api/attention/answer', pendingAnswersRoutes);
app.use('/api/attention', authenticateToken, sessionAttentionRoutes);

app.use('/api/nightshift', authenticateToken, requireAdmin, nightshiftRoutes);

// Saved step chains and their run history (protected)
app.use('/api/pipelines', authenticateToken, pipelinesRoutes);

// Recurring runs owned by the app itself (protected)
app.use('/api/schedules', authenticateToken, schedulesRoutes);

// Audit feed and spend — what ran, who triggered it, what it cost (protected)
app.use('/api/governance', authenticateToken, governanceRoutes);

// Telegram binding management (protected)
app.use('/api/telegram', authenticateToken, telegramRoutes);

// Telegram webhook. Public by necessity — Telegram cannot carry our session
// cookie — so the router authenticates the caller by the secret token header
// instead. Mounted before no other auth middleware on purpose.
app.use('/api/telegram-webhook', telegramWebhookRoutes);

// User API Routes (protected)
app.use('/api/user', authenticateToken, userRoutes);

// Admin API Routes (protected, admin-only)
app.use('/api/admin', authenticateToken, requireAdmin, adminRoutes);

// Server panel: health of the host this instance runs on. Admin-only —
// it can stop and start system services, which is not a tenant's business.
// Mounted before the panel router so the shared-token ingest path is not
// swallowed by the admin-only JWT check: a reporting machine has no login.
app.use('/api/vps/ingest', vpsIngestRouter);
app.use('/api/vps', authenticateToken, requireAdmin, vpsRoutes);
app.use('/api/krabik', authenticateToken, requireAdmin, krabikRoutes);
app.use('/api/duet', authenticateToken, requireAdmin, duetRoutes);
app.use('/api/bridge', authenticateToken, requireAdmin, bridgeRoutes);
// «Агенты»: named agents, their memory and a chat with an agent (admin only).
app.use('/api/agents', authenticateToken, requireAdmin, agentsRoutes);
// «Конвейер»: queues an agent works through, with verdicts and «брак» (admin only).
app.use('/api/agent-queue', authenticateToken, requireAdmin, agentQueueRoutes);
// «Браузер вживую»: pages of the invisible Neo3 browser, chat → page binding, the user's input (admin only).
app.use('/api/safari-live', authenticateToken, requireAdmin, safariLiveRoutes);
// Sticky phone pushes (Consigliere tasks + dead bots). Public by design:
// the service worker has no JWT, and the Mac/VPS reminder job has only a shared token.
app.use('/api/sticky-push', stickyPushRoutes);
// «Счета и списания»: локальная лента биллинг-писем из pochta-bot (только админу).
app.use('/api/billing-feed', authenticateToken, requireAdmin, billingFeedRoutes);
// Secret guard: the composer moves a pasted key into the secrets file. Admin-only.
app.use('/api/secrets', authenticateToken, requireAdmin, secretsStashRoutes);
// «Claude без подписки»: Claude Code по ключу API (OpenRouter / Anthropic). Admin-only.
app.use('/api/claude-api-access', authenticateToken, requireAdmin, claudeApiAccessRoutes);
// «Запрос ключа»: an agent asks for a key by name, Dima answers in «Ждут тебя» (admin only).
app.use('/api/secret-requests', authenticateToken, requireAdmin, secretRequestsRoutes);
// Reply chips over the composer: local model, best effort, cached per reply.
// «Перенести в проект» (перетаскивание чата на другой проект в сайдбаре).
app.use('/api/session-move', authenticateToken, createSessionMoveRoutes(sessionMoveService));
app.use('/api/sessions', authenticateToken, sessionLinksRoutes);
// Relay: checks the handoff note an agent wrote before a continuation chat is opened.
app.use('/api/sessions', authenticateToken, relayRoutes);
app.use('/api/sessions', authenticateToken, autoRelayRoutes);
// «Очередь сообщений»: /:sessionId/queued-message (requireSessionAccess inside).
app.use('/api/sessions', authenticateToken, queuedMessagesRoutes);
// Vault-note suggestions (replaces the obsidian-memory Stop hook inside Neo3).
// Writing and dismissing are admin-only inside the router.
app.use('/api/memory-suggestions', authenticateToken, memorySuggestionsRoutes);
app.use('/api/improvement-ideas', authenticateToken, createImprovementIdeasRouter());
// «Рабочий стол»: мастер-сессия, группы сайдбара, профиль настроек.
app.use('/api/master-session', authenticateToken, masterSessionRoutes);
app.use('/api/sidebar-groups', authenticateToken, sidebarGroupsRoutes);
app.use('/api/goals-board', authenticateToken, goalsBoardRoutes);
app.use('/api/settings-profile', authenticateToken, settingsProfileRoutes);
// Диагностика: админ-проверку отчётов делает сам модуль, /advisor — всем.
app.use('/api/diagnostics', authenticateToken, diagnosticsRoutes);

// Plugins API Routes (protected)
app.use('/api/plugins', authenticateToken, pluginsRoutes);

// Browser MCP bridge API (local token protected)
app.use('/api/browser-use-mcp', browserUseMcpRoutes);

// Browser API Routes (protected)
app.use('/api/browser-use', authenticateToken, requireAdmin, browserUseRoutes);

// Unified provider MCP routes (protected)
app.use('/api/providers', authenticateToken, providerRoutes);

// Agent API Routes (uses API key authentication)
app.use('/api/agent', agentRoutes);

app.use('/api/voice', authenticateToken, voiceRoutes);

// Ссылки на файлы: выдача — только своим, скачивание по подписанной ссылке —
// открыто наружу (её и пересылают тому, у кого доступа в Neo3 нет).
app.use('/api/files', fileShareRoutes);
app.get('/d/:token', serveSharedFile);

// Дашборд автопилота: статус спрашивает вкладка (со своим токеном), сами файлы
// идут по подписанной ссылке — iframe заголовков не шлёт, а `state.js?t=…`
// затирает query, поэтому токен живёт в пути. Подробности в routes/autopilot.js.
app.use('/api', autopilotRoutes);
app.get('/ap/:token/:file', serveAutopilotAsset);
// «Браузер вживую»: MJPEG for a plain <img> — no Authorization header, short JWT in the path.
app.get('/sl/:token/stream', serveSafariLiveStream);

// Digital Asset Links for the Android TWA (ru.neo3.claudecli). express.static
// ignores dotfiles by default, so .well-known must be mounted explicitly or
// /.well-known/assetlinks.json would 404 and the TWA would fall back to a browser bar.
app.use('/.well-known', express.static(path.join(APP_ROOT, 'public', '.well-known')));

// Serve public files (like api-docs.html and versioned launch splash media)
app.use(express.static(path.join(APP_ROOT, 'public'), {
    setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}splash${path.sep}`) && /\.(mp4|webm|webp|jpe?g|png)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }
}));

// Static files served after API routes
// Add cache control: HTML files should not be cached, but assets can be cached
app.use(express.static(path.join(APP_ROOT, 'dist'), {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
            // Prevent HTML caching to avoid service worker issues after builds
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        } else if (filePath.match(/\.(js|css|woff2?|ttf|eot|svg|png|jpg|jpeg|webp|gif|ico|mp4|webm)$/)) {
            // Cache static assets for 1 year (they have hashed or versioned names)
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }
}));

// API Routes (protected)
// /api/config endpoint removed - no longer needed
// Frontend now uses window.location for WebSocket URLs

// Check-only upstream API; stock installers are disabled in every fork mode.
mountUpstreamRoutes(app, {
    authenticateToken,
    requireAdmin,
    checker: createUpstreamChecker({ repo: APP_ROOT }),
});

const expandWorkspacePath = (inputPath) => {
    if (!inputPath) return inputPath;
    if (inputPath === '~') {
        return WORKSPACES_ROOT;
    }
    if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
        return path.join(WORKSPACES_ROOT, inputPath.slice(2));
    }
    return inputPath;
};

// Browse filesystem endpoint for project suggestions - uses existing getFileTree
// Admin only: a teammate never browses or creates folders on Dima's Mac.
app.get('/api/browse-filesystem', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { path: dirPath } = req.query;

        console.log('[API] Browse filesystem request for path:', dirPath);
        console.log('[API] WORKSPACES_ROOT is:', WORKSPACES_ROOT);
        // Default to home directory if no path provided
        const defaultRoot = WORKSPACES_ROOT;
        let targetPath = dirPath ? expandWorkspacePath(dirPath) : defaultRoot;

        // Resolve and normalize the path
        targetPath = path.resolve(targetPath);

        // Security check - ensure path is within allowed workspace root.
        // Admins browse the whole machine (they own it and have the Terminal
        // tab anyway); guests stay inside the workspace root.
        const validation = await validateWorkspacePath(targetPath, {
            allowAnyPath: req.user?.role === 'admin',
        });
        if (!validation.valid) {
            return res.status(403).json({ error: validation.error });
        }
        const resolvedPath = validation.resolvedPath || targetPath;

        // Security check - ensure path is accessible
        try {
            await fs.promises.access(resolvedPath);
            const stats = await fs.promises.stat(resolvedPath);

            if (!stats.isDirectory()) {
                return res.status(400).json({ error: 'Path is not a directory' });
            }
        } catch (err) {
            return res.status(404).json({ error: 'Directory not accessible' });
        }

        // Use existing getFileTree function with shallow depth (only direct children)
        const fileTree = await getFileTree(resolvedPath, 1, 0, false); // maxDepth=1, showHidden=false

        // `withFiles=1` — режим проводника: человек пришёл забрать файл, а не
        // выбрать папку под новый проект, поэтому файлы нужны вместе с размером
        // и датой. Без флага ответ прежний (только папки) — им пользуется мастер
        // создания проекта, и лишние записи ему только мешают.
        const wantsFiles = req.query.withFiles === '1' || req.query.withFiles === 'true';
        const files = wantsFiles
            ? fileTree
                .filter(item => item.type === 'file')
                .map(item => ({
                    path: item.path,
                    name: item.name,
                    type: 'file',
                    size: item.size ?? null,
                    modified: item.modified ?? null,
                }))
                .sort((a, b) => a.name.localeCompare(b.name))
            : [];

        // Filter only directories and format for suggestions
        const directories = fileTree
            .filter(item => item.type === 'directory')
            .map(item => ({
                path: item.path,
                name: item.name,
                type: 'directory'
            }))
            .sort((a, b) => {
                const aHidden = a.name.startsWith('.');
                const bHidden = b.name.startsWith('.');
                if (aHidden && !bHidden) return 1;
                if (!aHidden && bHidden) return -1;
                return a.name.localeCompare(b.name);
            });

        // Add common directories if browsing home directory
        const suggestions = [];
        let resolvedWorkspaceRoot = defaultRoot;
        try {
            resolvedWorkspaceRoot = await fsPromises.realpath(defaultRoot);
        } catch (error) {
            // Use default root as-is if realpath fails
        }
        if (resolvedPath === resolvedWorkspaceRoot) {
            const commonDirs = ['Desktop', 'Documents', 'Projects', 'Development', 'Dev', 'Code', 'workspace'];
            const existingCommon = directories.filter(dir => commonDirs.includes(dir.name));
            const otherDirs = directories.filter(dir => !commonDirs.includes(dir.name));

            suggestions.push(...existingCommon, ...otherDirs);
        } else {
            suggestions.push(...directories);
        }

        res.json({
            path: resolvedPath,
            parent: path.dirname(resolvedPath) === resolvedPath ? null : path.dirname(resolvedPath),
            suggestions: suggestions,
            files
        });

    } catch (error) {
        console.error('Error browsing filesystem:', error);
        res.status(500).json({ error: 'Failed to browse filesystem' });
    }
});

app.post('/api/create-folder', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { path: folderPath } = req.body;
        if (!folderPath) {
            return res.status(400).json({ error: 'Path is required' });
        }
        const expandedPath = expandWorkspacePath(folderPath);
        const resolvedInput = path.resolve(expandedPath);
        const validation = await validateWorkspacePath(resolvedInput, {
            allowAnyPath: req.user?.role === 'admin',
        });
        if (!validation.valid) {
            return res.status(403).json({ error: validation.error });
        }
        const targetPath = validation.resolvedPath || resolvedInput;
        const parentDir = path.dirname(targetPath);
        try {
            await fs.promises.access(parentDir);
        } catch (err) {
            return res.status(404).json({ error: 'Parent directory does not exist' });
        }
        try {
            await fs.promises.access(targetPath);
            return res.status(409).json({ error: 'Folder already exists' });
        } catch (err) {
            // Folder doesn't exist, which is what we want
        }
        try {
            await fs.promises.mkdir(targetPath, { recursive: false });
            res.json({ success: true, path: targetPath });
        } catch (mkdirError) {
            if (mkdirError.code === 'EEXIST') {
                return res.status(409).json({ error: 'Folder already exists' });
            }
            throw mkdirError;
        }
    } catch (error) {
        console.error('Error creating folder:', error);
        res.status(500).json({ error: 'Failed to create folder' });
    }
});

const BINARY_SNIFF_BYTES = 8192;

/**
 * Detects binary files so the text endpoints never touch them. Reading a binary
 * as utf8 turns every invalid byte into U+FFFD, and writing that back destroys
 * the file. A NUL byte catches nearly every binary format; an invalid utf8
 * sequence catches the rest. Missing/unreadable files are treated as non-binary
 * so the callers keep their existing ENOENT and create-new-file behaviour.
 */
async function isBinaryFile(resolved) {
    let handle;
    try {
        handle = await fsPromises.open(resolved, 'r');
        const { size } = await handle.stat();
        if (size === 0) return false;

        const length = Math.min(size, BINARY_SNIFF_BYTES);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, 0);

        if (buffer.includes(0)) return true;

        // A truncated sniff can split a multi-byte character, so only trust the
        // strict decoder when the whole file was read.
        if (size <= BINARY_SNIFF_BYTES) {
            try {
                new TextDecoder('utf-8', { fatal: true }).decode(buffer);
            } catch {
                return true;
            }
        }
        return false;
    } catch {
        return false;
    } finally {
        await handle?.close();
    }
}

// Read file content endpoint
app.get('/api/projects/:projectId/file', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { filePath } = req.query;


        // Security: ensure the requested path is inside the project root
        if (!filePath) {
            return res.status(400).json({ error: 'Invalid file path' });
        }

        // Resolve the absolute project root via the DB-backed helper; the
        // caller passes the DB-assigned `projectId`, not a folder name.
        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Resolves absolute, project-relative and other-project references alike
        // (a chat message often points at a file that lives in another workspace).
        const outcome = await resolveProjectFilePath({ filePath, projectRoot, user: req.user });
        if (!outcome.ok) {
            return res.status(outcome.status).json({ error: outcome.error });
        }
        const resolved = outcome.resolved;

        if (await isBinaryFile(resolved)) {
            return res.status(415).json({
                error: 'Binary file. Use the download endpoint (files/content) instead of the text editor.'
            });
        }

        const content = await fsPromises.readFile(resolved, 'utf8');
        res.json({ content, path: resolved });
    } catch (error) {
        console.error('Error reading file:', error);
        if (error.code === 'ENOENT') {
            res.status(404).json({ error: 'File not found' });
        } else if (error.code === 'EACCES') {
            res.status(403).json({ error: 'Permission denied' });
        } else {
            res.status(500).json({ error: error.message });
        }
    }
});

// Serve raw file bytes for previews and downloads.
app.get('/api/projects/:projectId/files/content', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { path: filePath } = req.query;


        // Security: ensure the requested path is inside the project root
        if (!filePath) {
            return res.status(400).json({ error: 'Invalid file path' });
        }

        // Projects are now addressed by DB `projectId`, resolved to their path here.
        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Match the text reader endpoint so callers can pass either project-relative
        // or absolute paths without changing how the bytes are served.
        const outcome = await resolveProjectFilePath({ filePath, projectRoot, user: req.user });
        if (!outcome.ok) {
            return res.status(outcome.status).json({ error: outcome.error });
        }
        const resolved = outcome.resolved;

        // Check if file exists
        try {
            await fsPromises.access(resolved);
        } catch (error) {
            return res.status(404).json({ error: 'File not found' });
        }

        // Get file extension and set appropriate content type
        const mimeType = mime.lookup(resolved) || 'application/octet-stream';
        res.setHeader('Content-Type', mimeType);

        // `download=1` turns the same bytes into a real browser download instead
        // of an inline preview. The RFC 5987 form keeps Cyrillic names intact —
        // a plain `filename=` mangles them into question marks.
        if (req.query.download === '1' || req.query.download === 'true') {
            const fileName = path.basename(resolved);
            const asciiFallback = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
            res.setHeader(
                'Content-Disposition',
                `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
            );
        }

        // Stream the file
        const fileStream = fs.createReadStream(resolved);
        fileStream.pipe(res);

        fileStream.on('error', (error) => {
            console.error('Error streaming file:', error);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Error reading file' });
            }
        });

    } catch (error) {
        console.error('Error serving binary file:', error);
        if (!res.headersSent) {
            res.status(500).json({ error: error.message });
        }
    }
});

// What is this path, before we open anything?
//
// A reference from chat can be a file, a folder or simply wrong, and each needs
// a different window. Guessing on the client meant the editor opened for all
// three and showed `// Error loading file: 404` for the last two. One cheap
// round-trip decides it — and when nothing is there, the same answer already
// carries files with that name found elsewhere, so the dead end offers a way out.
app.get('/api/projects/:projectId/path-info', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { path: filePath } = req.query;

        if (!filePath) {
            return res.status(400).json({ error: 'Invalid file path' });
        }

        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        const outcome = await resolveProjectFilePath({ filePath, projectRoot, user: req.user });
        if (!outcome.ok) {
            return res.status(outcome.status).json({ error: outcome.error });
        }
        const resolved = outcome.resolved;

        let stats = null;
        try {
            stats = await fsPromises.stat(resolved);
        } catch (error) {
            if (error.code !== 'ENOENT' && error.code !== 'EACCES') {
                throw error;
            }
        }

        if (!stats) {
            const matches = await findByBasename({
                name: filePath,
                projectRoot,
                user: req.user,
            });
            return res.json({
                exists: false,
                isDirectory: false,
                path: resolved,
                name: path.basename(resolved),
                matches,
            });
        }

        res.json({
            exists: true,
            isDirectory: stats.isDirectory(),
            path: resolved,
            name: path.basename(resolved),
            size: stats.size,
            modified: stats.mtime.toISOString(),
            matches: [],
        });
    } catch (error) {
        console.error('Error reading path info:', error);
        res.status(500).json({ error: error.message });
    }
});

// Save file content endpoint
app.put('/api/projects/:projectId/file', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { filePath, content } = req.body;


        // Security: ensure the requested path is inside the project root
        if (!filePath) {
            return res.status(400).json({ error: 'Invalid file path' });
        }

        if (content === undefined) {
            return res.status(400).json({ error: 'Content is required' });
        }

        // Projects are now addressed by DB `projectId`, resolved to their path here.
        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Same resolution as the reader, so a cross-project file opened from chat
        // saves back to the file it was read from — the editor sends back the
        // absolute path the reader reported. Searching is off here on purpose:
        // a *relative* path that misses must create the file in this project,
        // never silently overwrite a same-named file found elsewhere.
        const outcome = await resolveProjectFilePath({
            filePath,
            projectRoot,
            user: req.user,
            allowSearch: false,
        });
        if (!outcome.ok) {
            return res.status(outcome.status).json({ error: outcome.error });
        }
        const resolved = outcome.resolved;

        // Never let a utf8 write land on a binary file: every invalid byte was
        // already replaced with U+FFFD on read, so saving would destroy it
        // (a 1.1MB APK came back as 1.8MB of replacement characters).
        if (await isBinaryFile(resolved)) {
            return res.status(415).json({
                error: 'Refusing to overwrite a binary file through the text editor.'
            });
        }

        // Write the new content
        await fsPromises.writeFile(resolved, content, 'utf8');

        res.json({
            success: true,
            path: resolved,
            message: 'File saved successfully'
        });
    } catch (error) {
        console.error('Error saving file:', error);
        if (error.code === 'ENOENT') {
            res.status(404).json({ error: 'File or directory not found' });
        } else if (error.code === 'EACCES') {
            res.status(403).json({ error: 'Permission denied' });
        } else {
            res.status(500).json({ error: error.message });
        }
    }
});

app.get('/api/projects/:projectId/files', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {

        // Using fsPromises from import

        // Resolve the project's absolute path through the DB (projectId is the
        // primary key of the `projects` table after the identifier migration).
        const actualPath = await projectsDb.getProjectPathById(req.params.projectId);
        if (!actualPath) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Check if path exists
        try {
            await fsPromises.access(actualPath);
        } catch (e) {
            return res.status(404).json({ error: `Project path not found: ${actualPath}` });
        }

        const files = await getFileTree(actualPath, 10, 0, true);
        res.json(files);
    } catch (error) {
        console.error('[ERROR] File tree error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ============================================================================
// FILE OPERATIONS API ENDPOINTS
// ============================================================================

/**
 * Validate that a path is within the project root
 * @param {string} projectRoot - The project root path
 * @param {string} targetPath - The path to validate
 * @returns {{ valid: boolean, resolved?: string, error?: string }}
 */
function validatePathInProject(projectRoot, targetPath) {
    const resolved = path.isAbsolute(targetPath)
        ? path.resolve(targetPath)
        : path.resolve(projectRoot, targetPath);
    const normalizedRoot = path.resolve(projectRoot) + path.sep;
    if (!resolved.startsWith(normalizedRoot)) {
        return { valid: false, error: 'Path must be under project root' };
    }
    return { valid: true, resolved };
}

/**
 * Validate filename - check for invalid characters
 * @param {string} name - The filename to validate
 * @returns {{ valid: boolean, error?: string }}
 */
function validateFilename(name) {
    if (!name || !name.trim()) {
        return { valid: false, error: 'Filename cannot be empty' };
    }
    // Check for invalid characters (Windows + Unix)
    const invalidChars = /[<>:"/\\|?*\x00-\x1f]/;
    if (invalidChars.test(name)) {
        return { valid: false, error: 'Filename contains invalid characters' };
    }
    // Check for reserved names (Windows)
    const reserved = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
    if (reserved.test(name)) {
        return { valid: false, error: 'Filename is a reserved name' };
    }
    // Check for dots only
    if (/^\.+$/.test(name)) {
        return { valid: false, error: 'Filename cannot be only dots' };
    }
    return { valid: true };
}

// POST /api/projects/:projectId/files/create - Create new file or directory
app.post('/api/projects/:projectId/files/create', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { path: parentPath, type, name } = req.body;

        // Validate input
        if (!name || !type) {
            return res.status(400).json({ error: 'Name and type are required' });
        }

        if (!['file', 'directory'].includes(type)) {
            return res.status(400).json({ error: 'Type must be "file" or "directory"' });
        }

        const nameValidation = validateFilename(name);
        if (!nameValidation.valid) {
            return res.status(400).json({ error: nameValidation.error });
        }

        // Resolve the project directory through the DB using the new projectId.
        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Build and validate target path
        const targetDir = parentPath || '';
        const targetPath = targetDir ? path.join(targetDir, name) : name;
        const validation = validatePathInProject(projectRoot, targetPath);
        if (!validation.valid) {
            return res.status(403).json({ error: validation.error });
        }

        const resolvedPath = validation.resolved;

        // Check if already exists
        try {
            await fsPromises.access(resolvedPath);
            return res.status(409).json({ error: `${type === 'file' ? 'File' : 'Directory'} already exists` });
        } catch {
            // Doesn't exist, which is what we want
        }

        // Create file or directory
        if (type === 'directory') {
            await fsPromises.mkdir(resolvedPath, { recursive: false });
        } else {
            // Ensure parent directory exists
            const parentDir = path.dirname(resolvedPath);
            try {
                await fsPromises.access(parentDir);
            } catch {
                await fsPromises.mkdir(parentDir, { recursive: true });
            }
            await fsPromises.writeFile(resolvedPath, '', 'utf8');
        }

        res.json({
            success: true,
            path: resolvedPath,
            name,
            type,
            message: `${type === 'file' ? 'File' : 'Directory'} created successfully`
        });
    } catch (error) {
        console.error('Error creating file/directory:', error);
        if (error.code === 'EACCES') {
            res.status(403).json({ error: 'Permission denied' });
        } else if (error.code === 'ENOENT') {
            res.status(404).json({ error: 'Parent directory not found' });
        } else {
            res.status(500).json({ error: error.message });
        }
    }
});

// PUT /api/projects/:projectId/files/rename - Rename file or directory
app.put('/api/projects/:projectId/files/rename', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { oldPath, newName } = req.body;

        // Validate input
        if (!oldPath || !newName) {
            return res.status(400).json({ error: 'oldPath and newName are required' });
        }

        const nameValidation = validateFilename(newName);
        if (!nameValidation.valid) {
            return res.status(400).json({ error: nameValidation.error });
        }

        // Resolve the project directory through the DB using the new projectId.
        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Validate old path
        const oldValidation = validatePathInProject(projectRoot, oldPath);
        if (!oldValidation.valid) {
            return res.status(403).json({ error: oldValidation.error });
        }

        const resolvedOldPath = oldValidation.resolved;

        // Check if old path exists
        try {
            await fsPromises.access(resolvedOldPath);
        } catch {
            return res.status(404).json({ error: 'File or directory not found' });
        }

        // Build and validate new path
        const parentDir = path.dirname(resolvedOldPath);
        const resolvedNewPath = path.join(parentDir, newName);
        const newValidation = validatePathInProject(projectRoot, resolvedNewPath);
        if (!newValidation.valid) {
            return res.status(403).json({ error: newValidation.error });
        }

        // Check if new path already exists
        try {
            await fsPromises.access(resolvedNewPath);
            return res.status(409).json({ error: 'A file or directory with this name already exists' });
        } catch {
            // Doesn't exist, which is what we want
        }

        // Rename
        await fsPromises.rename(resolvedOldPath, resolvedNewPath);

        res.json({
            success: true,
            oldPath: resolvedOldPath,
            newPath: resolvedNewPath,
            newName,
            message: 'Renamed successfully'
        });
    } catch (error) {
        console.error('Error renaming file/directory:', error);
        if (error.code === 'EACCES') {
            res.status(403).json({ error: 'Permission denied' });
        } else if (error.code === 'ENOENT') {
            res.status(404).json({ error: 'File or directory not found' });
        } else if (error.code === 'EXDEV') {
            res.status(400).json({ error: 'Cannot move across different filesystems' });
        } else {
            res.status(500).json({ error: error.message });
        }
    }
});

// DELETE /api/projects/:projectId/files - Delete file or directory
app.delete('/api/projects/:projectId/files', authenticateToken, requireProjectParamAccess, async (req, res) => {
    try {
        const { projectId } = req.params;
        const { path: targetPath, type } = req.body;

        // Validate input
        if (!targetPath) {
            return res.status(400).json({ error: 'Path is required' });
        }

        // Resolve the project directory through the DB using the new projectId.
        const projectRoot = await projectsDb.getProjectPathById(projectId);
        if (!projectRoot) {
            return res.status(404).json({ error: 'Project not found' });
        }

        // Validate path
        const validation = validatePathInProject(projectRoot, targetPath);
        if (!validation.valid) {
            return res.status(403).json({ error: validation.error });
        }

        const resolvedPath = validation.resolved;

        // Check if path exists and get stats
        let stats;
        try {
            stats = await fsPromises.stat(resolvedPath);
        } catch {
            return res.status(404).json({ error: 'File or directory not found' });
        }

        // Prevent deleting the project root itself
        if (resolvedPath === path.resolve(projectRoot)) {
            return res.status(403).json({ error: 'Cannot delete project root directory' });
        }

        // Delete based on type
        if (stats.isDirectory()) {
            await fsPromises.rm(resolvedPath, { recursive: true, force: true });
        } else {
            await fsPromises.unlink(resolvedPath);
        }

        res.json({
            success: true,
            path: resolvedPath,
            type: stats.isDirectory() ? 'directory' : 'file',
            message: 'Deleted successfully'
        });
    } catch (error) {
        console.error('Error deleting file/directory:', error);
        if (error.code === 'EACCES') {
            res.status(403).json({ error: 'Permission denied' });
        } else if (error.code === 'ENOENT') {
            res.status(404).json({ error: 'File or directory not found' });
        } else if (error.code === 'ENOTEMPTY') {
            res.status(400).json({ error: 'Directory is not empty' });
        } else {
            res.status(500).json({ error: error.message });
        }
    }
});

// POST /api/projects/:projectId/files/upload - Upload files
// Dynamic import of multer for file uploads
const uploadFilesHandler = async (req, res) => {
    // Dynamic import of multer
    const multer = (await import('multer')).default;

    const uploadMiddleware = multer({
        storage: multer.diskStorage({
            destination: (req, file, cb) => {
                cb(null, os.tmpdir());
            },
            filename: (req, file, cb) => {
                // Use a unique temp name, but preserve original name in file.originalname
                // Note: file.originalname may contain path separators for folder uploads
                const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
                // For temp file, just use a safe unique name without the path
                cb(null, `upload-${uniqueSuffix}`);
            }
        }),
        limits: {
            fileSize: MAX_FILE_UPLOAD_SIZE_BYTES,
            files: MAX_FILE_UPLOAD_COUNT
        }
    });

    // Use multer middleware
    uploadMiddleware.array('files', MAX_FILE_UPLOAD_COUNT)(req, res, async (err) => {
        if (err) {
            console.error('Multer error:', err);
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ error: `File too large. Maximum size is ${MAX_FILE_UPLOAD_SIZE_MB}MB.` });
            }
            if (err.code === 'LIMIT_FILE_COUNT') {
                return res.status(400).json({ error: `Too many files. Maximum is ${MAX_FILE_UPLOAD_COUNT} files.` });
            }
            return res.status(500).json({ error: err.message });
        }

        try {
            const { projectId } = req.params;
            const { targetPath, relativePaths, requestedFileCount: requestedFileCountRaw } = req.body;

            // Parse relative paths if provided (for folder uploads)
            let filePaths = [];
            if (relativePaths) {
                try {
                    filePaths = JSON.parse(relativePaths);
                } catch (e) {
                    console.log('[DEBUG] Failed to parse relativePaths:', relativePaths);
                }
            }

            console.log('[DEBUG] File upload request:', {
                projectId,
                targetPath: JSON.stringify(targetPath),
                targetPathType: typeof targetPath,
                filesCount: req.files?.length,
                relativePaths: filePaths
            });

            if (!req.files || req.files.length === 0) {
                return res.status(400).json({ error: 'No files provided' });
            }

            const parsedRequestedFileCount = Number.parseInt(requestedFileCountRaw, 10);
            const requestedFileCount = Number.isFinite(parsedRequestedFileCount) && parsedRequestedFileCount > 0
                ? parsedRequestedFileCount
                : req.files.length;

            // Resolve the project directory through the DB using the new projectId.
            const projectRoot = await projectsDb.getProjectPathById(projectId);
            if (!projectRoot) {
                return res.status(404).json({ error: 'Project not found' });
            }

            console.log('[DEBUG] Project root:', projectRoot);

            // Validate and resolve target path
            // If targetPath is empty or '.', use project root directly
            const targetDir = targetPath || '';
            let resolvedTargetDir;

            console.log('[DEBUG] Target dir:', JSON.stringify(targetDir));

            if (!targetDir || targetDir === '.' || targetDir === './') {
                // Empty path means upload to project root
                resolvedTargetDir = path.resolve(projectRoot);
                console.log('[DEBUG] Using project root as target:', resolvedTargetDir);
            } else {
                const validation = validatePathInProject(projectRoot, targetDir);
                if (!validation.valid) {
                    console.log('[DEBUG] Path validation failed:', validation.error);
                    return res.status(403).json({ error: validation.error });
                }
                resolvedTargetDir = validation.resolved;
                console.log('[DEBUG] Resolved target dir:', resolvedTargetDir);
            }

            // Ensure target directory exists
            try {
                await fsPromises.access(resolvedTargetDir);
            } catch {
                await fsPromises.mkdir(resolvedTargetDir, { recursive: true });
            }

            // Move uploaded files from temp to target directory
            const uploadedFiles = [];
            console.log('[DEBUG] Processing files:', req.files.map(f => ({ originalname: f.originalname, path: f.path })));
            for (let i = 0; i < req.files.length; i++) {
                const file = req.files[i];
                // Use relative path if provided (for folder uploads), otherwise use originalname
                const fileName = (filePaths && filePaths[i]) ? filePaths[i] : file.originalname;
                console.log('[DEBUG] Processing file:', fileName, '(originalname:', file.originalname + ')');
                const destPath = path.join(resolvedTargetDir, fileName);

                // Validate destination path
                const destValidation = validatePathInProject(projectRoot, destPath);
                if (!destValidation.valid) {
                    console.log('[DEBUG] Destination validation failed for:', destPath);
                    // Clean up temp file
                    await fsPromises.unlink(file.path).catch(() => {});
                    continue;
                }

                // Ensure parent directory exists (for nested files from folder upload)
                const parentDir = path.dirname(destPath);
                try {
                    await fsPromises.access(parentDir);
                } catch {
                    await fsPromises.mkdir(parentDir, { recursive: true });
                }

                // Move file (copy + unlink to handle cross-device scenarios)
                await fsPromises.copyFile(file.path, destPath);
                await fsPromises.unlink(file.path);

                uploadedFiles.push({
                    name: fileName,
                    path: destPath,
                    size: file.size,
                    mimeType: file.mimetype
                });
            }

            res.json({
                success: true,
                files: uploadedFiles,
                uploadedCount: uploadedFiles.length,
                requestedFileCount,
                targetPath: resolvedTargetDir,
                message: `Uploaded ${uploadedFiles.length} ${uploadedFiles.length === 1 ? 'file' : 'files'} successfully`
            });
        } catch (error) {
            console.error('Error uploading files:', error);
            // Clean up any remaining temp files
            if (req.files) {
                for (const file of req.files) {
                    await fsPromises.unlink(file.path).catch(() => {});
                }
            }
            if (error.code === 'EACCES') {
                res.status(403).json({ error: 'Permission denied' });
            } else {
                res.status(500).json({ error: error.message });
            }
        }
    });
};

app.post('/api/projects/:projectId/files/upload', authenticateToken, requireProjectParamAccess, uploadFilesHandler);

// Chat image uploads moved to POST /api/assets/images (server/modules/assets),
// which stores them in the global ~/.cloudcli/assets folder.

// Token usage of one session (only for users who may open that session).
app.get('/api/projects/:projectId/sessions/:sessionId/token-usage', authenticateToken, ...sessionTokenUsageRoute);

// Serve React app for all other routes (excluding static files)
app.get('*', (req, res) => {
    // Skip requests for static assets (files with extensions)
    if (path.extname(req.path)) {
        return res.status(404).send('Not found');
    }

    // Only serve index.html for HTML routes, not for static assets
    // Static assets should already be handled by express.static middleware above
    const indexPath = path.join(APP_ROOT, 'dist', 'index.html');

    // Check if dist/index.html exists (production build available)
    if (fs.existsSync(indexPath)) {
        // Set no-cache headers for HTML to prevent service worker issues
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.sendFile(indexPath);
    } else {
        // In development, redirect to Vite dev server only if dist doesn't exist
        const redirectHost = getConnectableHost(req.hostname);
        res.redirect(`${req.protocol}://${redirectHost}:${VITE_PORT}`);
    }
});

// global error middleware must be last
app.use(apiErrorHandler);

// Helper function to convert permissions to rwx format
function permToRwx(perm) {
    const r = perm & 4 ? 'r' : '-';
    const w = perm & 2 ? 'w' : '-';
    const x = perm & 1 ? 'x' : '-';
    return r + w + x;
}

// Directories that are almost never interesting for a project tree but can
// contain tens of thousands of files. Skipping them before recursion keeps
// traversal time bounded on large monorepos and high-latency filesystems
// (NFS / SMB).
const IGNORED_DIRS = new Set([
    // JS / TS toolchains
    'node_modules', 'dist', 'build', '.next', '.nuxt', '.cache', '.parcel-cache',
    // VCS
    '.git', '.svn', '.hg',
    // Python
    '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'venv', '.venv',
    // Rust / Go / Java / Ruby
    'target', 'vendor',
    // Build output / IDE
    '.gradle', '.idea', 'coverage', '.nyc_output'
]);

const DEFAULT_FS_CONCURRENCY = 64;
const parsedFsConcurrency = Number.parseInt(process.env.FS_CONCURRENCY || '', 10);
const FS_CONCURRENCY = Number.isFinite(parsedFsConcurrency) && parsedFsConcurrency > 0
    ? parsedFsConcurrency
    : DEFAULT_FS_CONCURRENCY;
let activeFsOperations = 0;
const pendingFsOperations = [];

async function acquire() {
    if (activeFsOperations < FS_CONCURRENCY) {
        activeFsOperations += 1;
        return;
    }

    await new Promise((resolve) => {
        pendingFsOperations.push(resolve);
    });
}

function release() {
    const next = pendingFsOperations.shift();
    if (next) {
        next();
        return;
    }

    activeFsOperations = Math.max(0, activeFsOperations - 1);
}

async function getFileTree(dirPath, maxDepth = 3, currentDepth = 0, showHidden = true) {
    // Using fsPromises from import
    let entries;
    try {
        await acquire();
        try {
            entries = await fsPromises.readdir(dirPath, { withFileTypes: true });
        } finally {
            release();
        }
    } catch (error) {
        // Only log non-permission errors to avoid spam
        if (error.code !== 'EACCES' && error.code !== 'EPERM') {
            console.error('Error reading directory:', error);
        }
        return [];
    }

    const filteredEntries = entries.filter((entry) => !(entry.isDirectory() && IGNORED_DIRS.has(entry.name)));

    // Process every entry in parallel. On high-latency filesystems (NFS/SMB)
    // serial stat() was the real bottleneck — issuing them concurrently lets
    // the kernel pipeline the round-trips and the recursive calls overlap too.
    const items = await Promise.all(filteredEntries.map(async (entry) => {
        const itemPath = path.join(dirPath, entry.name);
        const item = {
            name: entry.name,
            path: itemPath,
            type: entry.isDirectory() ? 'directory' : 'file'
        };

        // Get file stats for additional metadata
        try {
            await acquire();
            try {
              const stats = await fsPromises.lstat(itemPath);
              item.size = stats.size;
              item.modified = stats.mtime.toISOString();

              // Mark symlinks so UI can distinguish them
              if (stats.isSymbolicLink()) {
                item.isSymlink = true;
              }

              // Convert permissions to rwx format
              const mode = stats.mode;
              const ownerPerm = (mode >> 6) & 7;
              const groupPerm = (mode >> 3) & 7;
              const otherPerm = mode & 7;
              item.permissions =
                ((mode >> 6) & 7).toString() +
                ((mode >> 3) & 7).toString() +
                (mode & 7).toString();
              item.permissionsRwx =
                permToRwx(ownerPerm) +
                permToRwx(groupPerm) +
                permToRwx(otherPerm);
            } finally {
                release();
            }
        } catch (statError) {
            // If stat fails, provide default values
            item.size = 0;
            item.modified = null;
            item.permissions = '000';
            item.permissionsRwx = '---------';
        }

        if (entry.isDirectory() && currentDepth < maxDepth) {
            // Recurse. Let readdir's own EACCES bubble up through the catch in
            // the recursive call rather than doing a separate access() probe
            // (which doubled the round-trip count on SMB without adding info).
            // The recursive call starts with a bounded readdir; holding a permit
            // for the whole subtree can deadlock when sibling directories are
            // waiting on their own children.
            item.children = await getFileTree(itemPath, maxDepth, currentDepth + 1, showHidden);
        }

        return item;
    }));

    return items.sort((a, b) => {
        if (a.type !== b.type) {
            return a.type === 'directory' ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
    });
}

const SERVER_PORT = process.env.SERVER_PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const DISPLAY_HOST = getConnectableHost(HOST);
const VITE_PORT = process.env.VITE_PORT || 5173;
const LOCAL_SERVER_MARKER_PATH = path.join(os.homedir(), '.cloudcli', 'local-server.json');

async function writeLocalServerMarker() {
    const marker = {
        pid: process.pid,
        host: HOST,
        port: Number.parseInt(String(SERVER_PORT), 10),
        url: `http://${DISPLAY_HOST}:${SERVER_PORT}`,
        installMode,
        appRoot: APP_ROOT,
        updatedAt: new Date().toISOString(),
    };

    await fsPromises.mkdir(path.dirname(LOCAL_SERVER_MARKER_PATH), { recursive: true });
    await fsPromises.writeFile(LOCAL_SERVER_MARKER_PATH, JSON.stringify(marker, null, 2), 'utf8');
}

async function removeLocalServerMarker() {
    try {
        const raw = await fsPromises.readFile(LOCAL_SERVER_MARKER_PATH, 'utf8');
        const marker = JSON.parse(raw);
        if (marker.pid && marker.pid !== process.pid) return;
    } catch (error) {
        if (error.code === 'ENOENT') return;
    }

    try {
        await fsPromises.unlink(LOCAL_SERVER_MARKER_PATH);
    } catch (error) {
        if (error.code !== 'ENOENT') {
            console.warn('[WARN] Could not remove local server marker:', error.message);
        }
    }
}

// Initialize database and start server
async function startServer() {
    try {
        // Initialize authentication database
        await initializeDatabase();

        // Configure Web Push (VAPID keys)
        configureWebPush();

        // Pipeline runs live in this process, so anything still marked running
        // belongs to a previous one and will never finish on its own.
        try {
            const { pipelinesService } = await import('./modules/pipelines/pipelines.service.js');
            pipelinesService.recoverInterruptedRuns();
        } catch (error) {
            console.warn('[pipelines] could not close interrupted runs:', error?.message || error);
        }

        // "Нужен ответ" push for every engine: one per request, closed by tag
        // once the session stops waiting. Registered before the boot
        // reconcile so pushes of requests that died with the old process close.
        sessionAttention.onChange(createAttentionPushListener());
        // The same «нужен ответ» in Telegram, with answer buttons, for bound chats.
        sessionAttention.onChange((change) => { void telegramAttention.onAttentionChange(change); });

        // Threads: a settled thread or a parent that finished its turn may
        // complete a batch → one «Треды готовы» message to the parent.
        sessionAttention.onChange((change) => { void threadsService.handleAttentionChange(change.sessionId); });

        // Auto-relay: a finished turn of a grown chat starts the move; the end
        // of the handoff turn opens the continuation.
        sessionAttention.onChange((change) => { void autoRelayService.handleAttentionChange(change); });

        // «Очередь сообщений»: a turn that ended with «готово» releases the
        // chat's queued message; a question, an error or «Стоп» holds it.
        const pokeQueue = queuedAttentionListener();
        sessionAttention.onChange(pokeQueue);
        // «Фон доживает до конца»: a held run that went between turns («ждёт
        // помощников» changes no status) or ended after it had parked («готово»
        // → «готово», also after «Стоп») is the queue's cue just the same.
        chatRunRegistry.onTurnBoundary((sessionId) => pokeQueue({ sessionId }));
        // The same boundary wakes the threads: a held parent between turns is
        // free for «Треды готовы», and the end of a held run is the next cue
        // when its process did not take the message.
        chatRunRegistry.onTurnBoundary((sessionId) => { void threadsService.handleAttentionChange(sessionId); });

        // «Не засыпать»: Mac не уходит в сон, пока идут прогоны (мод modKeepAwake).
        startKeepAwake({ sessionAttention });

        // "Ждут тебя": a session still marked working belongs to the previous
        // process and will never finish — show it as interrupted, not running.
        try {
            sessionAttention.reconcileOnBoot();
        } catch (error) {
            console.warn('[attention] could not reconcile session statuses:', error?.message || error);
        }

        // «Очередь сообщений»: the runs of the previous process are gone —
        // whatever was queued stays in its card and waits for the user.
        try {
            queuedMessagesService.recoverOnBoot();
        } catch (error) {
            console.warn('[queue] could not hold queued messages:', error?.message || error);
        }

        // Auto-relay moves cut short by the restart: told once, switched off.
        try {
            autoRelayService.reconcileOnBoot();
        } catch (error) {
            console.warn('[auto-relay] could not reconcile moves:', error?.message || error);
        }

        // Thread tokens of runs cut short by the restart: 24 hours from now.
        try {
            threadTokens.reconcileOnBoot();
        } catch (error) {
            console.warn('[threads] could not reconcile thread tokens:', error?.message || error);
        }

        // neo3-threads MCP in ~/.claude.json (Claude, Grok) and ~/.codex/config.toml.
        // Production only: the LaunchAgent sets NEO3_THREADS_MCP=on; dev and test
        // instances never write the real configs. Idempotent, .bak before the first change.
        if (shouldRegisterThreadsMcp(process.env)) {
            void registerThreadsMcp().then((results) => {
                for (const result of results) {
                    if (result.error) {
                        console.warn(`[threads] MCP registration for ${result.provider} failed:`, result.error);
                    } else if (result.changed) {
                        console.log(`[threads] neo3-threads MCP registered for ${result.provider}`);
                    }
                }
            });
        }

        // Check if running in production mode (dist folder exists)
        const distIndexPath = path.join(APP_ROOT, 'dist', 'index.html');
        const isProduction = fs.existsSync(distIndexPath);

        // Log Claude implementation mode
        console.log(`${c.info('[INFO]')} Using Claude Agents SDK for Claude integration`);
        console.log('');

        if (isProduction) {
            console.log(`${c.info('[INFO]')} To run in production mode, go to http://${DISPLAY_HOST}:${SERVER_PORT}`);            
        }

        console.log(`${c.info('[INFO]')} To run in development mode with hot-module replacement, go to http://${DISPLAY_HOST}:${VITE_PORT}`);
   
        server.listen(SERVER_PORT, HOST, async () => {
            const appInstallPath = APP_ROOT;
            await writeLocalServerMarker().catch((error) => {
                console.warn('[WARN] Could not write local server marker:', error.message);
            });

            console.log('');
            console.log(c.dim('═'.repeat(63)));
            console.log(`  ${c.bright('CloudCLI Server - Ready')}`);
            console.log(c.dim('═'.repeat(63)));
            console.log('');
            console.log(`${c.info('[INFO]')} Server URL:  ${c.bright('http://' + DISPLAY_HOST + ':' + SERVER_PORT)}`);
            console.log(`${c.info('[INFO]')} Installed at: ${c.dim(appInstallPath)}`);
            console.log(`${c.tip('[TIP]')}  Run "cloudcli status" for full configuration details`);
            console.log('');

            // Start watching the projects folder for changes
            await initializeSessionsWatcher();

            // Start server-side plugin processes for enabled plugins
            startEnabledPluginServers().catch(err => {
                console.error('[Plugins] Error during startup:', err.message);
            });

            // Telegram answer buttons need callback_query on the webhook: widen
            // an existing registration (same URL and secret) once, if needed.
            void telegramAttention.ensureWebhookAcceptsCallbacks().then((result) => {
                if (result.action === 'reregistered') {
                    console.log(`${c.info('[INFO]')} Telegram webhook now accepts answer buttons`);
                }
            });

            // Vault-note suggestions: every 10 minutes the local model reviews
            // quiet admin sessions (no-op without a vault folder or with
            // NEO3_MEMORY_SUGGESTIONS=off).
            try {
                startMemorySuggestionsLoop();
            } catch (err) {
                console.error('[memory-suggestions] loop failed to start:', err.message);
            }

            // Server-panel watchdog: alerts to Telegram when a service dies or
            // a disk fills up. No-op until it is enabled in the panel.
            try {
                startAlertLoop();
            } catch (err) {
                console.error('[ServerPanel] alert loop failed to start:', err.message);
            }

            // «Агент крабик»: пуш и Telegram, когда агент на VPS закончил или ждёт ответа.
            try {
                startKrabikWatch();
            } catch (err) {
                console.error('[krabik] watch failed to start:', err.message);
            }

            // «Дуэт»: следит за ботами, утренний бриф, решения с кнопками.
            try {
                startDuetWatch();
            } catch (err) {
                console.error('[duet] watch failed to start:', err.message);
            }

            // «Пульт моста»: сообщает, когда мост ИИ сменил путь или лёг; кнопки br:* в Telegram.
            try {
                startBridgeWatch();
            } catch (err) {
                console.error('[bridge] watch failed to start:', err.message);
            }

            // «Конвейер»: очередь пунктов агенту, продолжает с места после рестарта.
            try {
                startAgentQueueWatch();
            } catch (err) {
                console.error('[agent-queue] watch failed to start:', err.message);
            }

            // «Расписания» с «Прислать итог»: досылает итог прогона пушем и в Telegram.
            try {
                startScheduleResultWatch();
            } catch (err) {
                console.error('[schedules] result watch failed to start:', err.message);
            }
        });

        await closeSessionsWatcher();
        // Clean up plugin processes on shutdown
        const shutdownRuntimeServices = async () => {
            try {
                // Must run before anything else: a bare process.exit() kills
                // in-flight CLI child processes without letting them close a
                // tool_use turn cleanly, corrupting the session transcript on
                // disk (see abortAllActiveClaudeSDKSessions for the full story).
                await abortAllActiveClaudeSDKSessions();
            } catch (err) {
                console.error('[Claude SDK] Error interrupting active sessions during shutdown:', err?.message || err);
            }
            try {
                stopAgentQueueWatch();
                stopScheduleResultWatch();
            } catch (err) {
                console.error('[agent-queue] Error stopping watches during shutdown:', err?.message || err);
            }
            try {
                await browserUseService.stopAllSessions();
            } catch (err) {
                console.error('[Browser] Error stopping sessions during shutdown:', err?.message || err);
            }
            try {
                await stopAllPlugins();
            } catch (err) {
                console.error('[Plugins] Error stopping plugins during shutdown:', err?.message || err);
            }
            try {
                // Closes the pages of the invisible browser and stops its helper.
                safariLiveService.stopAll();
            } catch (err) {
                console.error('[Browser live] Error stopping the browser helper during shutdown:', err?.message || err);
            }
            try {
                await removeLocalServerMarker();
            } catch (err) {
                console.error('[Local Server] Error removing server marker during shutdown:', err?.message || err);
            }
            process.exit(0);
        };
        process.on('SIGTERM', () => void shutdownRuntimeServices());
        process.on('SIGINT', () => void shutdownRuntimeServices());
    } catch (error) {
        console.error('[ERROR] Failed to start server:', error);
        process.exit(1);
    }
}

startServer();

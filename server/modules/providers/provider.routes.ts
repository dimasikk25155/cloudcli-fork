import express, { type Request, type Response } from 'express';

import { appConfigDb, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { assertCanLinkNewChild, linkSession, relatedSessionIds } from '@/modules/session-links/index.js';
import {
  broadcastSessionEvent,
  canAccessProject,
  canAccessSession,
  chatRunRegistry,
} from '@/modules/websocket/index.js';
import { providerAuthService } from '@/modules/providers/services/provider-auth.service.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { mcpServerNamesByScope, providerMcpService, redactMcpServerSecrets } from '@/modules/providers/services/mcp.service.js';
import { autoRelayService } from '@/modules/auto-relay/index.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { providerSkillsService } from '@/modules/providers/services/skills.service.js';
import { sessionConversationsSearchService } from '@/modules/providers/services/session-conversations-search.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import type {
  AuthenticatedWebSocketUser,
  LLMProvider,
  McpScope,
  McpTransport,
  ProviderChangeActiveModelInput,
  ProviderSkillCreateFile,
  ProviderSkillCreateInput,
  UpsertProviderMcpServerInput,
} from '@/shared/types.js';
import { isAdminUser, projectAccessFor } from '@/shared/project-access.js';
import { isSupportedProvider } from '@/shared/providers.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

const router = express.Router();

// Check stable session IDs before any history read or session mutation.
router.param('sessionId', (req, res, next, sessionId: string) => {
  const user = (req as Request & { user?: AuthenticatedWebSocketUser }).user;
  if (!canAccessSession(user, sessionId)) {
    res.status(403).json({ error: 'Project access denied', code: 'PROJECT_ACCESS_DENIED' });
    return;
  }
  next();
});

const readPathParam = (value: unknown, name: string): string => {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }

  throw new AppError(`${name} path parameter is invalid.`, {
    code: 'INVALID_PATH_PARAMETER',
    statusCode: 400,
  });
};

const normalizeProviderParam = (value: unknown): string =>
  readPathParam(value, 'provider').trim().toLowerCase();

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]{1,120}$/;

const parseSessionId = (value: unknown): string => {
  const sessionId = readPathParam(value, 'sessionId').trim();
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new AppError('Invalid sessionId.', {
      code: 'INVALID_SESSION_ID',
      statusCode: 400,
    });
  }

  return sessionId;
};

const readOptionalQueryString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const parseOptionalBooleanQuery = (value: unknown, name: string): boolean | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const normalized = readOptionalQueryString(value);
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }

  throw new AppError(`${name} must be "true" or "false".`, {
    code: 'INVALID_QUERY_PARAMETER',
    statusCode: 400,
  });
};

const parseMcpScope = (value: unknown): McpScope | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const normalized = readOptionalQueryString(value);
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'user' || normalized === 'local' || normalized === 'project') {
    return normalized;
  }

  throw new AppError(`Unsupported MCP scope "${normalized}".`, {
    code: 'INVALID_MCP_SCOPE',
    statusCode: 400,
  });
};

const parseMcpTransport = (value: unknown): McpTransport => {
  const normalized = readOptionalQueryString(value);
  if (!normalized) {
    throw new AppError('transport is required.', {
      code: 'MCP_TRANSPORT_REQUIRED',
      statusCode: 400,
    });
  }

  if (normalized === 'stdio' || normalized === 'http' || normalized === 'sse') {
    return normalized;
  }

  throw new AppError(`Unsupported MCP transport "${normalized}".`, {
    code: 'INVALID_MCP_TRANSPORT',
    statusCode: 400,
  });
};

const parseMcpUpsertPayload = (payload: unknown): UpsertProviderMcpServerInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const name = readOptionalQueryString(body.name);
  if (!name) {
    throw new AppError('name is required.', {
      code: 'MCP_NAME_REQUIRED',
      statusCode: 400,
    });
  }

  const transport = parseMcpTransport(body.transport);
  const scope = parseMcpScope(body.scope);
  const workspacePath = readOptionalQueryString(body.workspacePath);

  return {
    name,
    transport,
    scope,
    workspacePath,
    command: readOptionalQueryString(body.command),
    args: Array.isArray(body.args) ? body.args.filter((entry): entry is string => typeof entry === 'string') : undefined,
    env: typeof body.env === 'object' && body.env !== null
      ? Object.fromEntries(
        Object.entries(body.env as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
    cwd: readOptionalQueryString(body.cwd),
    url: readOptionalQueryString(body.url),
    headers: typeof body.headers === 'object' && body.headers !== null
      ? Object.fromEntries(
        Object.entries(body.headers as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
    envVars: Array.isArray(body.envVars)
      ? body.envVars.filter((entry): entry is string => typeof entry === 'string')
      : undefined,
    bearerTokenEnvVar: readOptionalQueryString(body.bearerTokenEnvVar),
    envHttpHeaders: typeof body.envHttpHeaders === 'object' && body.envHttpHeaders !== null
      ? Object.fromEntries(
        Object.entries(body.envHttpHeaders as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
  };
};

const parseProviderSkillCreatePayload = (payload: unknown): ProviderSkillCreateInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const rawEntries = Array.isArray(body.entries)
    ? body.entries
    : typeof body.content === 'string'
      ? [{
          content: body.content,
          directoryName: body.directoryName,
          fileName: body.fileName,
          files: body.files,
        }]
      : null;

  if (!rawEntries || rawEntries.length === 0) {
    throw new AppError('At least one skill entry is required.', {
      code: 'PROVIDER_SKILLS_REQUIRED',
      statusCode: 400,
    });
  }

  const entries = rawEntries.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new AppError(`Skill entry ${index + 1} must be an object.`, {
        code: 'INVALID_REQUEST_BODY',
        statusCode: 400,
      });
    }

    const record = entry as Record<string, unknown>;
    const content = typeof record.content === 'string' ? record.content : '';
    const directoryName = readOptionalQueryString(record.directoryName);
    const fileName = readOptionalQueryString(record.fileName);
    const rawFiles = record.files;

    if (!content.trim()) {
      throw new AppError(`Skill entry ${index + 1} must include markdown content.`, {
        code: 'PROVIDER_SKILL_CONTENT_REQUIRED',
        statusCode: 400,
      });
    }

    if (rawFiles !== undefined && !Array.isArray(rawFiles)) {
      throw new AppError(`Skill entry ${index + 1} files must be an array.`, {
        code: 'INVALID_REQUEST_BODY',
        statusCode: 400,
      });
    }

    const files: ProviderSkillCreateFile[] | undefined = rawFiles?.map((file, fileIndex) => {
      if (!file || typeof file !== 'object') {
        throw new AppError(`Skill entry ${index + 1} file ${fileIndex + 1} must be an object.`, {
          code: 'INVALID_REQUEST_BODY',
          statusCode: 400,
        });
      }

      const fileRecord = file as Record<string, unknown>;
      const relativePath = readOptionalQueryString(fileRecord.relativePath);
      const fileContent = typeof fileRecord.content === 'string' ? fileRecord.content : null;
      const encoding = fileRecord.encoding === 'utf8' || fileRecord.encoding === 'base64'
        ? fileRecord.encoding
        : null;

      if (!relativePath || fileContent === null || !encoding) {
        throw new AppError(
          `Skill entry ${index + 1} file ${fileIndex + 1} requires relativePath, content, and encoding.`,
          {
            code: 'INVALID_REQUEST_BODY',
            statusCode: 400,
          },
        );
      }

      return {
        relativePath,
        content: fileContent,
        encoding,
      };
    });

    return {
      content,
      directoryName,
      fileName,
      files,
    };
  });

  return { entries };
};

const parseProvider = (value: unknown): LLMProvider => {
  const normalized = normalizeProviderParam(value);
  // One list (shared/providers.js). A hand-copied whitelist here omitted
  // gemini, so a new Antigravity chat died with 400 before agy ever started.
  if (!isSupportedProvider(normalized)) {
    throw new AppError(`Unsupported provider "${normalized}".`, {
      code: 'UNSUPPORTED_PROVIDER',
      statusCode: 400,
    });
  }

  return normalized as LLMProvider;
};

const parseSessionRenameSummary = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  if (!summary) {
    throw new AppError('Summary is required.', {
      code: 'INVALID_SESSION_SUMMARY',
      statusCode: 400,
    });
  }

  if (summary.length > 500) {
    throw new AppError('Summary must not exceed 500 characters.', {
      code: 'INVALID_SESSION_SUMMARY',
      statusCode: 400,
    });
  }

  return summary;
};

const parseSessionSearchQuery = (value: unknown): string => {
  const query = readOptionalQueryString(value) ?? '';
  if (query.length < 2) {
    throw new AppError('Query must be at least 2 characters', {
      code: 'INVALID_SEARCH_QUERY',
      statusCode: 400,
    });
  }

  return query;
};

const parseSessionSearchLimit = (value: unknown): number => {
  const raw = readOptionalQueryString(value);
  if (!raw) {
    return 50;
  }

  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new AppError('limit must be a valid integer.', {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return Math.max(1, Math.min(parsed, 100));
};

const parseChangeActiveModelPayload = (payload: unknown): ProviderChangeActiveModelInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const model = readOptionalQueryString(body.model);
  if (!model) {
    throw new AppError('model is required.', {
      code: 'MODEL_REQUIRED',
      statusCode: 400,
    });
  }

  return {
    sessionId: '',
    model,
    effort: readOptionalQueryString(body.effort),
  };
};

const parseChangeActiveEffortPayload = (payload: unknown): ProviderChangeActiveModelInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const effort = readOptionalQueryString(body.effort);
  if (!effort) {
    throw new AppError('effort is required.', {
      code: 'EFFORT_REQUIRED',
      statusCode: 400,
    });
  }

  return {
    sessionId: '',
    effort,
  };
};

router.get(
  '/:provider/auth/status',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const status = await providerAuthService.getProviderAuthStatus(provider);
    res.json(createApiSuccessResponse(status));
  }),
);

router.get(
  '/:provider/models',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const bypassCache = parseOptionalBooleanQuery(req.query.bypassCache, 'bypassCache') ?? false;
    const [result, authStatus] = await Promise.all([
      providerModelsService.getProviderModels(provider, { bypassCache }),
      providerAuthService
        .getProviderAuthStatus(provider, { useCache: !bypassCache })
        .catch(() => null),
    ]);
    res.json(createApiSuccessResponse({
      provider,
      models: result.models,
      cache: result.cache,
      ...(authStatus ? { auth: { installed: authStatus.installed, authenticated: authStatus.authenticated } } : {}),
    }));
  }),
);

router.post(
  '/:provider/sessions/:sessionId/active-model',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    const payload = parseChangeActiveModelPayload(req.body);
    // Persisted directly on the sessions row by its stable app id, so this
    // works from the session's very first message (no provider-native id
    // translation needed, unlike the old file-cache override).
    const result = await providerModelsService.changeActiveModel(provider, {
      ...payload,
      sessionId,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/:provider/sessions/:sessionId/active-effort',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    const payload = parseChangeActiveEffortPayload(req.body);
    const result = await providerModelsService.changeActiveModel(provider, {
      ...payload,
      sessionId,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

/**
 * Skills (`~/.claude/skills`, …) and MCP configs (`~/.claude.json`,
 * `~/.codex/config.toml`, …) are Dima's: a skill is instructions every engine
 * follows, an MCP entry a command the engines run with his keys. Only an admin
 * (role from the database) adds, changes or removes them.
 */
function requireAdmin(req: Request, message: string): void {
  if (!isAdminUser((req as Request & { user?: AuthenticatedWebSocketUser }).user)) {
    throw new AppError(message, { code: 'ADMIN_REQUIRED', statusCode: 403 });
  }
}

// ----------------- Skills routes -----------------
router.get(
  '/:provider/skills',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    if (workspacePath && !isAdminUser((req as Request & { user?: AuthenticatedWebSocketUser }).user)) {
      assertWorkspaceAccess((req as Request & { user?: AuthenticatedWebSocketUser }).user, workspacePath);
    }
    const skills = await providerSkillsService.listProviderSkills(provider, { workspacePath });
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.post(
  '/:provider/skills',
  asyncHandler(async (req: Request, res: Response) => {
    requireAdmin(req, 'Добавлять навыки может только администратор');
    const provider = parseProvider(req.params.provider);
    const input = parseProviderSkillCreatePayload(req.body);
    const skills = await providerSkillsService.addProviderSkills(provider, input);
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.delete(
  '/:provider/skills/:directoryName',
  asyncHandler(async (req: Request, res: Response) => {
    requireAdmin(req, 'Удалять навыки может только администратор');
    const provider = parseProvider(req.params.provider);
    const result = await providerSkillsService.removeProviderSkill(provider, {
      directoryName: readPathParam(req.params.directoryName, 'directoryName'),
    });
    res.json(createApiSuccessResponse(result));
  }),
);

// ----------------- MCP routes -----------------
function requireMcpAdmin(req: Request): void {
  requireAdmin(req, 'Менять MCP-серверы может только администратор');
}

/**
 * A teammate reads project MCP configs only of a project granted to him: the
 * `workspacePath` must be a known project's folder that `projectAccessFor`
 * lets him open (403 otherwise).
 */
function assertWorkspaceAccess(user: AuthenticatedWebSocketUser | undefined, workspacePath: string): void {
  const projectId = projectsDb.getProjectPath(workspacePath)?.project_id ?? null;
  if (!projectId || !projectAccessFor(user)(projectId)) {
    throw new AppError('Нет доступа к этому проекту', { code: 'PROJECT_ACCESS_DENIED', statusCode: 403 });
  }
}

/** Without a project the server's own folder stands in: its project/local servers are not a teammate's. */
const SERVER_FOLDER_SCOPES: ReadonlySet<McpScope> = new Set(['project', 'local']);

router.get(
  '/:provider/mcp/servers',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    const scope = parseMcpScope(req.query.scope);
    // Teammates see servers and keys, never env/header/argument values (role from the database).
    const user = (req as Request & { user?: AuthenticatedWebSocketUser }).user;
    const isAdmin = isAdminUser(user);
    if (!isAdmin && workspacePath) assertWorkspaceAccess(user, workspacePath);
    const foreignFolder = !isAdmin && !workspacePath;
    const visible = <T,>(value: T): T => (isAdmin ? value : redactMcpServerSecrets(value));

    if (scope) {
      const servers = foreignFolder && SERVER_FOLDER_SCOPES.has(scope)
        ? []
        : await providerMcpService.listProviderMcpServersForScope(provider, scope, { workspacePath });
      res.json(createApiSuccessResponse({ provider, scope, servers: visible(servers) }));
      return;
    }

    const groupedServers = await providerMcpService.listProviderMcpServers(provider, { workspacePath });
    if (foreignFolder) {
      for (const hidden of SERVER_FOLDER_SCOPES) {
        if (hidden in groupedServers) groupedServers[hidden] = [];
      }
    }
    // `?fields=names` — read-only panels get names only, never env/header values.
    if (req.query.fields === 'names') {
      res.json(createApiSuccessResponse({ provider, scopes: mcpServerNamesByScope(groupedServers) }));
      return;
    }
    res.json(createApiSuccessResponse({ provider, scopes: visible(groupedServers) }));
  }),
);

router.post(
  '/:provider/mcp/servers',
  asyncHandler(async (req: Request, res: Response) => {
    requireMcpAdmin(req);
    const provider = parseProvider(req.params.provider);
    const payload = parseMcpUpsertPayload(req.body);
    const server = await providerMcpService.upsertProviderMcpServer(provider, payload);
    res.status(201).json(createApiSuccessResponse({ server }));
  }),
);

router.delete(
  '/:provider/mcp/servers/:name',
  asyncHandler(async (req: Request, res: Response) => {
    requireMcpAdmin(req);
    const provider = parseProvider(req.params.provider);
    const scope = parseMcpScope(req.query.scope);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    const result = await providerMcpService.removeProviderMcpServer(provider, {
      name: readPathParam(req.params.name, 'name'),
      scope,
      workspacePath,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/mcp/servers/global',
  asyncHandler(async (req: Request, res: Response) => {
    requireMcpAdmin(req);
    const payload = parseMcpUpsertPayload(req.body);
    if (payload.scope === 'local') {
      throw new AppError('Global MCP add supports only "user" or "project" scopes.', {
        code: 'INVALID_GLOBAL_MCP_SCOPE',
        statusCode: 400,
      });
    }

    const results = await providerMcpService.addMcpServerToAllProviders({
      ...payload,
      scope: payload.scope === 'user' ? 'user' : 'project',
    });
    res.status(201).json(createApiSuccessResponse({ results }));
  }),
);

router.get(
  '/capabilities',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse({
      providers: providerCapabilitiesService.listAllProviderCapabilities(),
    }));
  }),
);

router.get(
  '/:provider/capabilities',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    res.json(createApiSuccessResponse(
      providerCapabilitiesService.getProviderCapabilities(provider),
    ));
  }),
);

// ----------------- Session routes -----------------
/**
 * Chat links show the other chat's name and hide archived ones, so renaming,
 * archiving, restoring or deleting a chat re-sends its parent's and
 * children's sidebar cards (ids collected before the change).
 */
const broadcastLinkedCards = (sessionIds: string[]): void => {
  for (const id of sessionIds) {
    chatRunRegistry.broadcastSessionUpsert(id);
  }
};

/**
 * Session gateway entry point: allocates the stable app-facing session id for
 * a brand-new chat. The frontend must call this before the first `chat.send`
 * so the session id in the URL, the store, and the websocket all agree from
 * the very first message — there is no client-visible session-id handoff.
 */
router.post(
  '/sessions',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const provider = parseProvider(body.provider);
    const projectPath = typeof body.projectPath === 'string' ? body.projectPath : '';
    const user = (req as Request & { user?: AuthenticatedWebSocketUser }).user;
    const project = projectsDb.getProjectPath(projectPath);
    if (!canAccessProject(user, project?.project_id ?? null)) {
      throw new AppError('Project access denied', { code: 'PROJECT_ACCESS_DENIED', statusCode: 403 });
    }
    const parentSessionId = typeof body.parentSessionId === 'string' ? body.parentSessionId.trim() : '';
    const userId = Number(user?.id ?? user?.userId);
    const actorId = Number.isInteger(userId) && userId > 0 ? userId : null;
    if (!parentSessionId) {
      const created = sessionsService.createAppSession(provider, projectPath);
      autoRelayService.applyNewChatDefaults({ sessionId: created.sessionId, userId: actorId });
      res.status(201).json(createApiSuccessResponse(created));
      return;
    }
    // Child chat (relay / thread): the parent is vetted before anything is
    // written, so a refusal leaves no session or project row behind.
    const relation = assertCanLinkNewChild({ parentSessionId, relation: String(body.relation ?? ''), projectPath, user });
    const result = sessionsService.createAppSession(provider, projectPath);
    try {
      linkSession({ childSessionId: result.sessionId, parentSessionId, relation, user });
    } catch (error) {
      sessionsDb.deleteSessionById(result.sessionId);
      throw error;
    }
    // A relay continuation inherits the parent's «Авто-перенос».
    autoRelayService.applyNewChatDefaults({ sessionId: result.sessionId, userId: actorId, parentSessionId, relation });
    // Both sidebar cards update without a refetch: the child appears with
    // «↳ …», the parent gains «→ продолжен в» / «треды: N».
    chatRunRegistry.broadcastSessionUpsert(result.sessionId);
    chatRunRegistry.broadcastSessionUpsert(parentSessionId);
    res.status(201).json(createApiSuccessResponse({ ...result, parentSessionId, relation }));
  }),
);

router.get(
  '/sessions/running',
  asyncHandler(async (req: Request, res: Response) => {
    const sessions = sessionsService.listRunningSessions();
    res.json(createApiSuccessResponse({ sessions: sessions.filter(session => canAccessSession((req as Request & { user?: AuthenticatedWebSocketUser }).user, session.sessionId)) }));
  }),
);

router.get(
  '/sessions/archived',
  asyncHandler(async (req: Request, res: Response) => {
    const sessions = sessionsService.listArchivedSessions();
    res.json(createApiSuccessResponse({ sessions: sessions.filter(session => canAccessSession((req as Request & { user?: AuthenticatedWebSocketUser }).user, session.sessionId)) }));
  }),
);

// Recent-journal "hidden" list. Stored as a single JSON blob in app_config so
// the choice of which sessions to hide from the Recent tab syncs across every
// device (phone + desktop). The map is { sessionId -> ISO activity marker at the
// moment it was hidden }; the frontend re-surfaces a session once it sees newer
// activity than that marker.
const RECENT_HIDDEN_CONFIG_KEY = 'recent_hidden_sessions';

/** Entries keyed by session id that this user may see (admins: all). */
function visibleSessionKeys<T>(user: AuthenticatedWebSocketUser | undefined, map: Record<string, T>): Record<string, T> {
  if (isAdminUser(user)) {
    return map;
  }
  return Object.fromEntries(Object.entries(map).filter(([sessionId]) => canAccessSession(user, sessionId)));
}

/** The complement: entries this user may not see (kept untouched on their writes). */
function hiddenKeys<T>(user: AuthenticatedWebSocketUser | undefined, map: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(map).filter(([sessionId]) => !canAccessSession(user, sessionId)));
}

/** Entries keyed by project id split by access (admins: all visible). */
function splitByProject<T>(user: AuthenticatedWebSocketUser | undefined, map: Record<string, T>): { visible: Record<string, T>; foreign: Record<string, T> } {
  if (isAdminUser(user)) {
    return { visible: map, foreign: {} };
  }
  const can = projectAccessFor(user);
  const visible: Record<string, T> = {};
  const foreign: Record<string, T> = {};
  for (const [projectId, value] of Object.entries(map)) {
    (can(projectId) ? visible : foreign)[projectId] = value;
  }
  return { visible, foreign };
}

const readRecentHiddenMap = (): Record<string, string> => {
  const raw = appConfigDb.get(RECENT_HIDDEN_CONFIG_KEY);
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === 'string' && typeof value === 'string') {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
};

router.get(
  '/recent-hidden',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ hidden: visibleSessionKeys((req as Request & { user?: AuthenticatedWebSocketUser }).user, readRecentHiddenMap()) }));
  }),
);

router.put(
  '/recent-hidden',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { hidden?: unknown };
    const hidden = body.hidden;
    if (!hidden || typeof hidden !== 'object' || Array.isArray(hidden)) {
      throw new AppError('hidden must be an object map of sessionId -> ISO timestamp.', {
        code: 'INVALID_BODY',
        statusCode: 400,
      });
    }

    const sanitized: Record<string, string> = {};
    for (const [key, value] of Object.entries(hidden as Record<string, unknown>)) {
      if (typeof key === 'string' && typeof value === 'string') {
        sanitized[key] = value;
      }
    }

    // One shared map: a teammate replaces only the entries of chats they can see,
    // everything else stays as it was.
    const user = (req as Request & { user?: AuthenticatedWebSocketUser }).user;
    const stored = isAdminUser(user)
      ? sanitized
      : { ...hiddenKeys(user, readRecentHiddenMap()), ...visibleSessionKeys(user, sanitized) };
    appConfigDb.set(RECENT_HIDDEN_CONFIG_KEY, JSON.stringify(stored));
    res.json(createApiSuccessResponse({ hidden: visibleSessionKeys(user, stored) }));
  }),
);

// Manual session order. Sidebar lists used to re-sort themselves by last
// activity, so cards jumped around while several sessions ran in parallel.
// The order is now pinned per project and only changes when the user drags a
// card (or a brand-new session arrives and takes the top slot). Stored as a
// single JSON blob in app_config so the layout follows the user across devices.
const SESSION_ORDER_CONFIG_KEY = 'session_manual_order';

// Guards the blob against unbounded growth on projects with a long history.
const MAX_PINNED_SESSIONS_PER_PROJECT = 100;

const sanitizeSessionOrderMap = (value: unknown): Record<string, string[]> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const result: Record<string, string[]> = {};
  for (const [projectId, sessionIds] of Object.entries(value as Record<string, unknown>)) {
    if (!projectId || !Array.isArray(sessionIds)) {
      continue;
    }

    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const sessionId of sessionIds) {
      if (typeof sessionId !== 'string' || !sessionId || seen.has(sessionId)) {
        continue;
      }
      seen.add(sessionId);
      ordered.push(sessionId);
      if (ordered.length >= MAX_PINNED_SESSIONS_PER_PROJECT) {
        break;
      }
    }

    if (ordered.length > 0) {
      result[projectId] = ordered;
    }
  }

  return result;
};

const readSessionOrderMap = (): Record<string, string[]> => {
  const raw = appConfigDb.get(SESSION_ORDER_CONFIG_KEY);
  if (!raw) {
    return {};
  }
  try {
    return sanitizeSessionOrderMap(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
};

router.get(
  '/session-order',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ order: splitByProject((req as Request & { user?: AuthenticatedWebSocketUser }).user, readSessionOrderMap()).visible }));
  }),
);

router.put(
  '/session-order',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { order?: unknown };
    const order = body.order;
    if (!order || typeof order !== 'object' || Array.isArray(order)) {
      throw new AppError('order must be an object map of projectId -> sessionId[].', {
        code: 'INVALID_BODY',
        statusCode: 400,
      });
    }

    const user = (req as Request & { user?: AuthenticatedWebSocketUser }).user;
    const sanitized = sanitizeSessionOrderMap(order);
    // A teammate writes only the projects granted to them; other projects keep their order.
    const stored = isAdminUser(user)
      ? sanitized
      : { ...splitByProject(user, readSessionOrderMap()).foreign, ...splitByProject(user, sanitized).visible };
    appConfigDb.set(SESSION_ORDER_CONFIG_KEY, JSON.stringify(stored));
    res.json(createApiSuccessResponse({ order: splitByProject(user, stored).visible }));
  }),
);

const broadcastAttentionChanged = (sessionId: string): void => {
  try {
    broadcastSessionEvent(
      JSON.stringify({ kind: 'attention_changed', sessionId, timestamp: new Date().toISOString() }),
      sessionId,
    );
  } catch {
    // Non-fatal in unit tests or when websocket server is not attached.
  }
};

router.delete(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const force = parseOptionalBooleanQuery(req.query.force, 'force') ?? false;
    const deletedFromDisk = parseOptionalBooleanQuery(req.query.deletedFromDisk, 'deletedFromDisk') ?? force;
    const linked = relatedSessionIds(sessionId);
    const result = await sessionsService.deleteOrArchiveSessionById(sessionId, {
      force,
      deletedFromDisk,
    });
    broadcastLinkedCards(linked);
    broadcastAttentionChanged(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/:sessionId/restore',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const result = sessionsService.restoreSessionById(sessionId);
    broadcastLinkedCards(relatedSessionIds(sessionId));
    broadcastAttentionChanged(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.put(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const summary = parseSessionRenameSummary(req.body);
    const result = sessionsService.renameSessionById(sessionId, summary);
    broadcastLinkedCards(relatedSessionIds(sessionId));
    res.json(createApiSuccessResponse(result));
  }),
);

router.get(
  '/sessions/:sessionId/messages',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const limitRaw = readOptionalQueryString(req.query.limit);
    const offsetRaw = readOptionalQueryString(req.query.offset);

    let limit: number | null = null;
    if (limitRaw !== undefined) {
      const parsedLimit = Number.parseInt(limitRaw, 10);
      if (Number.isNaN(parsedLimit) || parsedLimit < 0) {
        throw new AppError('limit must be a non-negative integer.', {
          code: 'INVALID_QUERY_PARAMETER',
          statusCode: 400,
        });
      }
      limit = parsedLimit;
    }

    let offset = 0;
    if (offsetRaw !== undefined) {
      const parsedOffset = Number.parseInt(offsetRaw, 10);
      if (Number.isNaN(parsedOffset) || parsedOffset < 0) {
        throw new AppError('offset must be a non-negative integer.', {
          code: 'INVALID_QUERY_PARAMETER',
          statusCode: 400,
        });
      }
      offset = parsedOffset;
    }

    const result = await sessionsService.fetchHistory(sessionId, {
      limit,
      offset,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.get('/search/sessions', asyncHandler(async (req: Request, res: Response) => {
  const query = parseSessionSearchQuery(req.query.q);
  const limit = parseSessionSearchLimit(req.query.limit);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  const abortController = new AbortController();
  req.on('close', () => {
    closed = true;
    abortController.abort();
  });

  try {
    const user = (req as Request & { user?: { id?: unknown; role?: unknown } }).user;
    const canSeeProject = projectAccessFor(user as never);
    await sessionConversationsSearchService.search({
      query,
      limit,
      signal: abortController.signal,
      // Teammates: only projects granted to them (by the project row of the path).
      canSeeProjectPath: user && isAdminUser(user as never)
        ? undefined
        : (projectPath) => {
          if (!projectPath) return false;
          const row = projectsDb.getProjectPath(projectPath);
          return Boolean(row?.project_id) && canSeeProject(row!.project_id);
        },
      onProgress: ({ projectResult, totalMatches, scannedProjects, totalProjects }) => {
        if (closed) {
          return;
        }

        if (projectResult) {
          res.write(`event: result\ndata: ${JSON.stringify({ projectResult, totalMatches, scannedProjects, totalProjects })}\n\n`);
          return;
        }

        res.write(`event: progress\ndata: ${JSON.stringify({ totalMatches, scannedProjects, totalProjects })}\n\n`);
      },
    });

    if (!closed) {
      res.write('event: done\ndata: {}\n\n');
    }
  } catch (error) {
    console.error('Error searching conversations:', error);
    if (!closed) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'Search failed' })}\n\n`);
    }
  } finally {
    if (!closed) {
      res.end();
    }
  }
}));

export default router;

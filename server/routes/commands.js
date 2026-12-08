import { promises as fs } from "fs";
import os from "os";
import path from "path";

import express from "express";

import { providerModelsService } from "../modules/providers/services/provider-models.service.js";
import { findClaudeModelOption } from "../modules/providers/list/claude/claude-models.provider.js";
import { parseFrontMatter } from "../shared/frontmatter.js";
import { getSessionCostSnapshot } from "../shared/session-usage.js";
import { findAppRoot, getModuleDir } from "../utils/runtime-paths.js";
import { SUPPORTED_PROVIDERS } from "../shared/providers.js";
import { runDoctor, runSkillDoctor } from "../modules/diagnostics/index.js";
import { isModOn as defaultIsModOn, modOffError } from "../shared/mods.js";
import { canAccessProject, canAccessSession, isAdminUser } from "../shared/project-access.js";
import { projectsDb, sessionsDb } from "../modules/database/index.js";

const __dirname = getModuleDir(import.meta.url);
// This route reads the top-level package.json for the status command, so it needs the real
// app root even after compilation moves the route file under dist-server/server/routes.
const APP_ROOT = findAppRoot(__dirname);

const router = express.Router();

const MODEL_PROVIDERS = SUPPORTED_PROVIDERS;

const MODEL_PROVIDER_LABELS = {
  claude: "Claude",
  cursor: "Cursor",
  codex: "Codex",
  opencode: "OpenCode",
  kimi: "Kimi",
  gemini: "Gemini",
  grok: "Grok",
};

// Raw transcript model ids → human labels. Catalog values (`opus[1m]`,
// `kimi-k3`, …) are labeled via findClaudeModelOption instead.
const RAW_MODEL_LABELS = {
  "claude-opus-5-5": "Opus 5.5",
  "claude-opus-5": "Opus 5",
  "claude-opus-4-8": "Opus 4.8",
  "claude-sonnet-5": "Sonnet 5",
  "claude-sonnet-4-6": "Sonnet 4.6",
  "claude-fable-5-2": "Fable 5.2",
  "claude-fable-5-1": "Fable 5.1",
  "claude-fable-5": "Fable 5",
  "claude-haiku-4-5-20251001": "Haiku 4.5",
  k3: "Kimi K3",
  "kimi-for-coding": "Kimi K2.7 Coding",
  "kimi-for-coding-highspeed": "Kimi K2.7 Coding Highspeed",
};

const friendlyModelLabel = (modelId) => {
  if (!modelId || typeof modelId !== "string") {
    return "Unknown";
  }
  // Strip routing prefixes (`kimi-code/kimi-for-coding`).
  const bare = modelId.includes("/") ? modelId.split("/").pop() : modelId;
  return (
    RAW_MODEL_LABELS[bare] ||
    findClaudeModelOption(bare)?.label ||
    bare
  );
};

const readModelProvider = (value) => {
  if (typeof value !== "string") {
    return "claude";
  }

  const normalized = value.trim().toLowerCase();
  return MODEL_PROVIDERS.includes(normalized) ? normalized : "claude";
};

const hasConcreteSessionId = (value) =>
  typeof value === "string" && value.trim().length > 0;

const resolveCommandModel = async (provider, catalog, sessionId) => {
  if (!hasConcreteSessionId(sessionId)) {
    return catalog.DEFAULT;
  }

  const currentActiveModel = await providerModelsService.getCurrentActiveModel(
    provider,
    sessionId,
  );
  return currentActiveModel?.model || catalog.DEFAULT;
};

export const executeModelsCommand = async (args, context) => {
  const currentProvider = readModelProvider(context?.provider);
  const result = await providerModelsService.getProviderModels(currentProvider);
  const catalog = result.models;
  const currentModel = await resolveCommandModel(
    currentProvider,
    catalog,
    context?.sessionId,
  );
  const availableModels = catalog.OPTIONS.map((option) => option.value);
  const availableOptions = catalog.OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
    description: option.description,
  }));

  return {
    type: "builtin",
    action: "models",
    data: {
      current: {
        provider: currentProvider,
        providerLabel: MODEL_PROVIDER_LABELS[currentProvider],
        model: currentModel,
      },
      available: {
        [currentProvider]: availableModels,
      },
      availableModels,
      availableOptions,
      defaultModel: catalog.DEFAULT,
      cache: result.cache,
      message: `Current model: ${currentModel}`,
    },
  };
};

/**
 * Recursively scan directory for command files (.md)
 * @param {string} dir - Directory to scan
 * @param {string} baseDir - Base directory for relative paths
 * @param {string} namespace - Namespace for commands (e.g., 'project', 'user')
 * @returns {Promise<Array>} Array of command objects
 */
async function scanCommandsDirectory(dir, baseDir, namespace) {
  const commands = [];

  try {
    // Check if directory exists
    await fs.access(dir);

    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        // Recursively scan subdirectories
        const subCommands = await scanCommandsDirectory(
          fullPath,
          baseDir,
          namespace,
        );
        commands.push(...subCommands);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        // Parse markdown file for metadata
        try {
          const content = await fs.readFile(fullPath, "utf8");
          const { data: frontmatter, content: commandContent } =
            parseFrontMatter(content);

          // Calculate relative path from baseDir for command name
          const relativePath = path.relative(baseDir, fullPath);
          // Remove .md extension and convert to command name
          const commandName =
            "/" + relativePath.replace(/\.md$/, "").replace(/\\/g, "/");

          // Extract description from frontmatter or first line of content
          let description = frontmatter.description || "";
          if (!description) {
            const firstLine = commandContent.trim().split("\n")[0];
            description = firstLine.replace(/^#+\s*/, "").trim();
          }

          commands.push({
            name: commandName,
            path: fullPath,
            relativePath,
            description,
            namespace,
            metadata: frontmatter,
          });
        } catch (err) {
          console.error(`Error parsing command file ${fullPath}:`, err.message);
        }
      }
    }
  } catch (err) {
    // Directory doesn't exist or can't be accessed - this is okay
    if (err.code !== "ENOENT" && err.code !== "EACCES") {
      console.error(`Error scanning directory ${dir}:`, err.message);
    }
  }

  return commands;
}

/**
 * Built-in commands that are always available
 */
const builtInCommands = [
  {
    name: "/help",
    description: "Show help documentation for Claude Code",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/models",
    description: "View available models for the current provider",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/cost",
    description: "Display token usage information",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/memory",
    description: "Open CLAUDE.md memory file for editing",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/config",
    description: "Open settings and configuration",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/status",
    description: "Show system status and version information",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/btw",
    description: "Спросить в стороне: вопрос в отдельном чате, основной не прерывается",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/doctor",
    description: "Проверить настройку: движки, MCP, диск, база, служба (только админ)",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/skill-doctor",
    description: "Проверить навыки Claude и Codex: дубли, пустые описания, битые ссылки (только админ)",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
  {
    name: "/advisor",
    description: "Спросить сильную модель (Claude Opus) с последними сообщениями чата",
    namespace: "builtin",
    metadata: { type: "builtin" },
  },
];

/** Built-in commands that exist only while their mod is on. */
const MOD_GATED_COMMANDS = {
  "/btw": "modSideChat",
  "/doctor": "modDiagnostics",
  "/skill-doctor": "modDiagnostics",
  "/advisor": "modDiagnostics",
};

/** Built-in commands only an administrator is offered and may run. */
const ADMIN_ONLY_COMMANDS = new Set(["/doctor", "/skill-doctor"]);

const defaultIsAdmin = (userId) => {
  try {
    return isAdminUser({ id: userId });
  } catch {
    // No readable user database: nobody counts as admin.
    return false;
  }
};

/** The built-in commands this user is offered (a switched-off mod hides its command). */
export function builtInCommandsFor(userId, isModOn = defaultIsModOn, isAdmin = defaultIsAdmin) {
  return builtInCommands.filter((command) => {
    const mod = MOD_GATED_COMMANDS[command.name];
    if (mod && !isModOn(userId, mod)) return false;
    return !ADMIN_ONLY_COMMANDS.has(command.name) || isAdmin(userId);
  });
}

/**
 * Built-in command handlers
 * Each handler returns { type: 'builtin', action: string, data: any }
 */
const builtInHandlers = {
  "/help": async (args, context) => {
    const helpText = `# Claude Code Commands

## Built-in Commands

${builtInCommands
  .map(
    (cmd) => `### ${cmd.name}
${cmd.description}
`,
  )
  .join("\n")}

## Custom Commands

Custom commands can be created in:
- Project: \`.claude/commands/\` (project-specific)
- User: \`~/.claude/commands/\` (available in all projects)

### Command Syntax

- **Arguments**: Use \`$ARGUMENTS\` for all args or \`$1\`, \`$2\`, etc. for positional
- **File Includes**: Use \`@filename\` to include file contents
- **Bash Commands**: Use \`!command\` to execute bash commands

### Examples

\`\`\`markdown
/mycommand arg1 arg2
\`\`\`
`;

    return {
      type: "builtin",
      action: "help",
      data: {
        content: helpText,
        format: "markdown",
        commands: builtInCommands.map((command) => ({
          name: command.name,
          description: command.description,
          namespace: command.namespace,
        })),
      },
    };
  },

  "/models": executeModelsCommand,

  "/cost": async (args, context) => {
    const tokenUsage = context?.tokenUsage || {};
    const provider = readModelProvider(context?.provider);

    // Disk truth first: the transcript knows the full-session burn and the
    // model that actually generated the answers. The in-memory `tokenUsage`
    // only holds the last streamed event of a running session, so it goes to
    // zero the moment the user reopens an old chat.
    const snapshot = context?.sessionId
      ? await getSessionCostSnapshot(context.sessionId, {
          projectPath: context?.projectPath,
        }).catch(() => null)
      : null;

    const liveUsed =
      Number(
        tokenUsage.used ?? tokenUsage.totalUsed ?? tokenUsage.total_tokens ?? 0,
      ) || 0;
    const liveTotal =
      Number(
        tokenUsage.total ??
          tokenUsage.contextWindow ??
          0,
      ) || 0;
    const normalizedInputValue =
      tokenUsage.inputTokens ??
      tokenUsage.input ??
      tokenUsage.cumulativeInputTokens ??
      tokenUsage.breakdown?.input ??
      tokenUsage.promptTokens;
    const directInputTokens =
      Number(
        normalizedInputValue ??
          tokenUsage.input_tokens ??
          0
      ) || 0;
    const cacheReadTokens =
      Number(
        tokenUsage.cacheReadTokens ??
          tokenUsage.cache_read_input_tokens ??
          tokenUsage.cacheReadInputTokens ??
          0,
      ) || 0;
    const cacheCreationTokens =
      Number(
        tokenUsage.cacheCreationTokens ??
          tokenUsage.cache_creation_input_tokens ??
          tokenUsage.cacheCreationInputTokens ??
          0,
      ) || 0;
    const liveInputTokens = normalizedInputValue == null
      ? directInputTokens + cacheReadTokens + cacheCreationTokens
      : directInputTokens;
    const liveOutputTokens =
      Number(
        tokenUsage.outputTokens ??
          tokenUsage.output ??
          tokenUsage.output_tokens ??
          tokenUsage.cumulativeOutputTokens ??
          tokenUsage.breakdown?.output ??
          tokenUsage.completionTokens ??
          0,
      ) || 0;

    const inputTokens = snapshot ? snapshot.inputTokens : liveInputTokens;
    const outputTokens = snapshot ? snapshot.outputTokens : liveOutputTokens;
    const used = snapshot
      ? snapshot.totalTokens
      : Math.max(liveUsed, liveInputTokens + liveOutputTokens);
    const hasTokenBreakdown = inputTokens + outputTokens > 0;

    // Current context-window fill: freshest live event wins, otherwise the
    // last usage row in the transcript.
    const contextUsed =
      (liveUsed > 0 ? liveUsed : 0) || snapshot?.contextTokens || null;
    // The window belongs to the model: fall back to the transcript's model when
    // no live event is around (reopened session), so the fill level always has
    // a denominator instead of showing a bare number.
    const contextWindow = liveTotal > 0 ? liveTotal : snapshot?.contextWindow ?? 0;
    const contextUsage = contextUsed
      ? { used: contextUsed, ...(contextWindow > 0 ? { total: contextWindow } : {}) }
      : null;

    // Model: what the transcript recorded (truth) → what the UI has selected
    // → the catalog default as the last resort (labeled, never raw).
    let modelId = snapshot?.model || context?.model || null;
    if (!modelId) {
      try {
        const catalog = (await providerModelsService.getProviderModels(provider)).models;
        modelId = await resolveCommandModel(provider, catalog, context?.sessionId);
      } catch {
        modelId = null;
      }
    }

    return {
      type: "builtin",
      action: "cost",
      data: {
        tokenUsage: {
          used,
          total: liveTotal,
        },
        ...(hasTokenBreakdown
          ? {
              tokenBreakdown: {
                input: inputTokens,
                output: outputTokens,
                // Cache read is ~97% of a typical agent session and is billed
                // at a tenth of fresh input — the UI shows it so the cost makes
                // sense next to the raw token count.
                cacheRead: snapshot?.cacheReadTokens ?? cacheReadTokens,
                cacheWrite: snapshot?.cacheCreationTokens ?? cacheCreationTokens,
              },
            }
          : {}),
        // What this session would have cost at API rates; null when the model
        // has no published rates (Kimi and friends) — a blank beats a guess.
        costUsd: snapshot?.costUsd ?? null,
        contextUsage,
        provider,
        providerLabel: MODEL_PROVIDER_LABELS[provider] || provider,
        model: friendlyModelLabel(modelId),
        modelId: modelId || null,
        source: snapshot
          ? "transcript"
          : hasTokenBreakdown || contextUsage
            ? "live"
            : "none",
      },
    };
  },

  "/status": async (args, context) => {
    // Read version from package.json
    const packageJsonPath = path.join(APP_ROOT, "package.json");
    let version = "unknown";
    let packageName = "claude-code-ui";

    try {
      const packageJson = JSON.parse(
        await fs.readFile(packageJsonPath, "utf8"),
      );
      version = packageJson.version;
      packageName = packageJson.name;
    } catch (err) {
      console.error("Error reading package.json:", err);
    }

    const uptime = process.uptime();
    const uptimeMinutes = Math.floor(uptime / 60);
    const uptimeHours = Math.floor(uptimeMinutes / 60);
    const uptimeFormatted =
      uptimeHours > 0
        ? `${uptimeHours}h ${uptimeMinutes % 60}m`
        : `${uptimeMinutes}m`;

    const statusProvider = readModelProvider(context?.provider);
    const statusCatalog = (await providerModelsService.getProviderModels(statusProvider)).models;
    const model = await resolveCommandModel(statusProvider, statusCatalog, context?.sessionId);
    const memoryUsage = process.memoryUsage();

    return {
      type: "builtin",
      action: "status",
      data: {
        version,
        packageName,
        uptime: uptimeFormatted,
        uptimeSeconds: Math.floor(uptime),
        model,
        provider: statusProvider,
        nodeVersion: process.version,
        platform: process.platform,
        pid: process.pid,
        memoryUsage: {
          rssMb: Math.round(memoryUsage.rss / 1024 / 1024),
          heapUsedMb: Math.round(memoryUsage.heapUsed / 1024 / 1024),
          heapTotalMb: Math.round(memoryUsage.heapTotal / 1024 / 1024),
        },
      },
    };
  },

  "/memory": async (args, context) => {
    const projectPath = context?.projectPath;

    if (!projectPath) {
      return {
        type: "builtin",
        action: "memory",
        data: {
          error: "No project selected",
          message: "Please select a project to access its CLAUDE.md file",
        },
      };
    }

    const claudeMdPath = path.join(projectPath, "CLAUDE.md");

    // Check if CLAUDE.md exists
    let exists = false;
    try {
      await fs.access(claudeMdPath);
      exists = true;
    } catch (err) {
      // File doesn't exist
    }

    return {
      type: "builtin",
      action: "memory",
      data: {
        path: claudeMdPath,
        exists,
        message: exists
          ? `Opening CLAUDE.md at ${claudeMdPath}`
          : `CLAUDE.md not found at ${claudeMdPath}. Create it to store project-specific instructions.`,
      },
    };
  },

  "/config": async (args, context) => {
    return {
      type: "builtin",
      action: "config",
      data: {
        message: "Opening settings...",
      },
    };
  },

  // The side chat itself is created by the composer (POST /api/sessions/:id/btw):
  // the command only hands the question over.
  "/btw": async (args) => {
    return {
      type: "builtin",
      action: "btw",
      data: {
        question: (Array.isArray(args) ? args : []).join(" ").trim(),
      },
    };
  },

  // Reports are read-only; the admin check sits in executeBuiltInCommand.
  "/doctor": async () => ({
    type: "builtin",
    action: "doctor",
    data: { report: await runDoctor() },
  }),

  "/skill-doctor": async () => ({
    type: "builtin",
    action: "skill-doctor",
    data: { report: await runSkillDoctor() },
  }),

  // The question goes to POST /api/diagnostics/advisor from the composer:
  // one call per command, the answer lands in the `advisor` canvas tab.
  "/advisor": async (args) => ({
    type: "builtin",
    action: "advisor",
    data: { question: (Array.isArray(args) ? args : []).join(" ").trim() },
  }),
};

/**
 * Runs a built-in command for a user; `null` when `commandName` is not one.
 * A command of a switched-off mod is refused with 409 MOD_OFF.
 */
export async function executeBuiltInCommand(commandName, args, context, userId, isModOn = defaultIsModOn, isAdmin = defaultIsAdmin) {
  const handler = builtInHandlers[commandName];
  if (!handler) {
    return null;
  }
  const mod = MOD_GATED_COMMANDS[commandName];
  if (mod && !isModOn(userId, mod)) {
    throw modOffError(mod);
  }
  if (ADMIN_ONLY_COMMANDS.has(commandName) && !isAdmin(userId)) {
    const error = new Error("Команда доступна только администратору.");
    error.code = "FORBIDDEN";
    throw error;
  }
  return handler(args, context);
}

/**
 * Teammates: a folder or chat named in the request must belong to a project
 * granted to them. Without this, `projectPath` scanned any folder on the Mac
 * and `/cost` read any chat's transcript. Admins pass unchanged.
 */
function isInsideRoot(target, root) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function teammateCommandScopeError(user, { projectPath, sessionId } = {}) {
  if (isAdminUser(user)) {
    return null;
  }
  if (projectPath !== undefined && projectPath !== null && projectPath !== "") {
    if (typeof projectPath !== "string") {
      return "projectPath";
    }
    const target = path.resolve(projectPath);
    const allowed = projectsDb.getProjectPaths()
      .filter((row) => canAccessProject(user, row.project_id))
      .some((row) => isInsideRoot(target, path.resolve(row.project_path)));
    if (!allowed) {
      return "projectPath";
    }
  }
  if (sessionId !== undefined && sessionId !== null && sessionId !== "") {
    if (typeof sessionId !== "string") {
      return "sessionId";
    }
    const byProvider = sessionsDb.getSessionByProviderSessionId(sessionId);
    const ok = canAccessSession(user, sessionId)
      || (byProvider ? canAccessSession(user, byProvider.session_id) : false);
    if (!ok) {
      return "sessionId";
    }
  }
  return null;
}

router.use(["/list", "/execute"], (req, res, next) => {
  const body = req.body ?? {};
  const context = body.context ?? {};
  const failed =
    teammateCommandScopeError(req.user, { projectPath: body.projectPath }) ??
    teammateCommandScopeError(req.user, { projectPath: context.projectPath, sessionId: context.sessionId });
  if (failed) {
    return res.status(403).json({ error: "FORBIDDEN", message: "Нет доступа к этому проекту или чату" });
  }
  return next();
});

/**
 * POST /api/commands/list
 * List all available commands from project and user directories
 */
router.post("/list", async (req, res) => {
  try {
    const { projectPath } = req.body;
    const offeredBuiltIns = builtInCommandsFor(req.user?.id);
    const allCommands = [...offeredBuiltIns];

    // Scan project-level commands (.claude/commands/)
    if (projectPath) {
      const projectCommandsDir = path.join(projectPath, ".claude", "commands");
      const projectCommands = await scanCommandsDirectory(
        projectCommandsDir,
        projectCommandsDir,
        "project",
      );
      allCommands.push(...projectCommands);
    }

    // Scan user-level commands (~/.claude/commands/) — Dima's own, admins only.
    const homeDir = os.homedir();
    const userCommandsDir = path.join(homeDir, ".claude", "commands");
    const userCommands = isAdminUser(req.user)
      ? await scanCommandsDirectory(userCommandsDir, userCommandsDir, "user")
      : [];
    allCommands.push(...userCommands);

    // Separate built-in and custom commands
    const customCommands = allCommands.filter(
      (cmd) => cmd.namespace !== "builtin",
    );

    // Sort commands alphabetically by name
    customCommands.sort((a, b) => a.name.localeCompare(b.name));

    res.json({
      builtIn: offeredBuiltIns,
      custom: customCommands,
      count: allCommands.length,
    });
  } catch (error) {
    console.error("Error listing commands:", error);
    res.status(500).json({
      error: "Failed to list commands",
      message: error.message,
    });
  }
});

/**
 * POST /api/commands/execute
 * Execute a command with argument replacement
 * This endpoint prepares the command content but doesn't execute bash commands yet
 * (that will be handled in the command parser utility)
 */
router.post("/execute", async (req, res) => {
  try {
    const { commandName, commandPath, args = [], context = {} } = req.body;

    if (!commandName) {
      return res.status(400).json({
        error: "Command name is required",
      });
    }

    // Handle built-in commands
    if (builtInHandlers[commandName]) {
      try {
        const result = await executeBuiltInCommand(commandName, args, context, req.user?.id);
        return res.json({
          ...result,
          command: commandName,
        });
      } catch (error) {
        if (error?.code === "MOD_OFF") {
          return res.status(409).json({ error: error.code, message: error.message, command: commandName });
        }
        if (error?.code === "FORBIDDEN") {
          return res.status(403).json({ error: error.code, message: error.message, command: commandName });
        }
        console.error(
          `Error executing built-in command ${commandName}:`,
          error,
        );
        return res.status(500).json({
          error: "Command execution failed",
          message: error.message,
          command: commandName,
        });
      }
    }

    // Handle custom commands
    if (!commandPath) {
      return res.status(400).json({
        error: "Command path is required for custom commands",
      });
    }

    // Load command content
    // Security: validate commandPath is within allowed directories
    {
      const resolvedPath = path.resolve(commandPath);
      const userBase = path.resolve(
        path.join(os.homedir(), ".claude", "commands"),
      );
      const projectBase = context?.projectPath
        ? path.resolve(path.join(context.projectPath, ".claude", "commands"))
        : null;
      const isUnder = (base) => {
        const rel = path.relative(base, resolvedPath);
        return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
      };
      if (!((isAdminUser(req.user) && isUnder(userBase)) || (projectBase && isUnder(projectBase)))) {
        return res.status(403).json({
          error: "Access denied",
          message: "Command must be in .claude/commands directory",
        });
      }
    }
    const content = await fs.readFile(commandPath, "utf8");
    const { data: metadata, content: commandContent } =
      parseFrontMatter(content);
    // Basic argument replacement (will be enhanced in command parser utility)
    let processedContent = commandContent;

    // Replace $ARGUMENTS with all arguments joined
    const argsString = args.join(" ");
    processedContent = processedContent.replace(/\$ARGUMENTS/g, argsString);

    // Replace $1, $2, etc. with positional arguments
    args.forEach((arg, index) => {
      const placeholder = `$${index + 1}`;
      processedContent = processedContent.replace(
        new RegExp(`\\${placeholder}\\b`, "g"),
        arg,
      );
    });

    res.json({
      type: "custom",
      command: commandName,
      content: processedContent,
      metadata,
      hasFileIncludes: processedContent.includes("@"),
      hasBashCommands: processedContent.includes("!"),
    });
  } catch (error) {
    if (error.code === "ENOENT") {
      return res.status(404).json({
        error: "Command not found",
        message: `Command file not found: ${req.body.commandPath}`,
      });
    }

    console.error("Error executing command:", error);
    res.status(500).json({
      error: "Failed to execute command",
      message: error.message,
    });
  }
});

export default router;

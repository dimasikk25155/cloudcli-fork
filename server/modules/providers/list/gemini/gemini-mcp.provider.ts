import fsSync from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import {
  AppError,
  getGeminiHome,
  readObjectRecord,
  readOptionalString,
  readStringArray,
  readStringRecord,
} from '@/shared/utils.js';

/**
 * Antigravity CLI (`agy`) reads global MCP servers from
 * `~/.gemini/config/mcp_config.json` (and workspace `.agents/mcp_config.json`,
 * with legacy `.gemini/settings.json` fallback on read).
 *
 * Entries may carry Antigravity-specific metadata (`$typeName`, `disabled`) and
 * use `serverUrl` for Streamable HTTP servers alongside `url`. Preserve all
 * unknown root and per-server fields on writes.
 */
const resolveGeminiMcpReadPath = (scope: McpScope, workspacePath: string): string => {
  if (scope === 'user') {
    return path.join(getGeminiHome(), 'config', 'mcp_config.json');
  }
  const agentsPath = path.join(workspacePath, '.agents', 'mcp_config.json');
  if (fsSync.existsSync(agentsPath)) {
    return agentsPath;
  }
  const legacyPath = path.join(workspacePath, '.gemini', 'settings.json');
  return fsSync.existsSync(legacyPath) ? legacyPath : agentsPath;
};

const resolveGeminiMcpWritePath = (scope: McpScope, workspacePath: string): string =>
  scope === 'user'
    ? path.join(getGeminiHome(), 'config', 'mcp_config.json')
    : path.join(workspacePath, '.agents', 'mcp_config.json');

const readGeminiMcpConfig = async (filePath: string): Promise<Record<string, unknown>> => {
  try {
    const content = await readFile(filePath, 'utf8');
    return readObjectRecord(JSON.parse(content)) ?? {};
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return {};
    }

    throw error;
  }
};

const writeGeminiMcpConfig = async (filePath: string, data: Record<string, unknown>): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
};

export class GeminiMcpProvider extends McpProvider {
  constructor() {
    super('gemini', ['user', 'project'], ['stdio', 'http']);
  }

  protected async readScopedServers(scope: McpScope, workspacePath: string): Promise<Record<string, unknown>> {
    const config = await readGeminiMcpConfig(resolveGeminiMcpReadPath(scope, workspacePath));
    return readObjectRecord(config.mcpServers) ?? {};
  }

  protected async writeScopedServers(
    scope: McpScope,
    workspacePath: string,
    servers: Record<string, unknown>,
  ): Promise<void> {
    const filePath = resolveGeminiMcpWritePath(scope, workspacePath);
    const config = await readGeminiMcpConfig(filePath);
    config.mcpServers = servers;
    await writeGeminiMcpConfig(filePath, config);
  }

  protected buildServerConfig(input: UpsertProviderMcpServerInput): Record<string, unknown> {
    if (input.transport === 'stdio') {
      if (!input.command?.trim()) {
        throw new AppError('command is required for stdio MCP servers.', {
          code: 'MCP_COMMAND_REQUIRED',
          statusCode: 400,
        });
      }

      return {
        command: input.command,
        args: input.args ?? [],
        ...(input.env ? { env: input.env } : {}),
      };
    }

    if (!input.url?.trim()) {
      throw new AppError('url is required for http MCP servers.', {
        code: 'MCP_URL_REQUIRED',
        statusCode: 400,
      });
    }

    return {
      serverUrl: input.url,
      ...(input.headers ? { headers: input.headers } : {}),
    };
  }

  protected mergeServerConfig(previous: unknown, input: UpsertProviderMcpServerInput): Record<string, unknown> {
    const preserved = { ...(readObjectRecord(previous) ?? {}) };
    const oppositeKeys = input.transport === 'stdio'
      ? ['url', 'serverUrl', 'headers']
      : ['command', 'args', 'env', 'url'];
    for (const key of oppositeKeys) {
      delete preserved[key];
    }
    return {
      ...preserved,
      ...this.buildServerConfig(input),
    };
  }

  protected normalizeServerConfig(
    scope: McpScope,
    name: string,
    rawConfig: unknown,
  ): ProviderMcpServer | null {
    const config = readObjectRecord(rawConfig);
    if (!config || config.disabled === true) {
      return null;
    }

    const command = readOptionalString(config.command);
    if (command) {
      return {
        provider: 'gemini',
        name,
        scope,
        transport: 'stdio',
        command,
        args: readStringArray(config.args),
        env: readStringRecord(config.env),
      };
    }

    const url = readOptionalString(config.url) ?? readOptionalString(config.serverUrl);
    if (url) {
      return {
        provider: 'gemini',
        name,
        scope,
        transport: 'http',
        url,
        headers: readStringRecord(config.headers),
      };
    }

    return null;
  }
}

import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { sessionsDb } from '@/modules/database/index.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';
import { listJailGeminiHomes } from '@/shared/user-jail.js';
import {
  findFilesRecursivelyCreatedAfter,
  getGeminiHome,
  normalizeSessionName,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

import { stripAgentOnlyBlocks } from '../../../../../shared/agent-only-blocks.js';

type SummaryRow = {
  conversation_id: string;
  title: string;
  preview: string;
  last_modified_time: string;
  workspace_uris: string;
  parent_conversation_id: string;
};

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName: string;
  createdAt?: string;
  updatedAt?: string;
  jsonlPath: string;
};

const ENGINE_DIRS = ['antigravity-cli', 'antigravity'] as const;
const TRANSCRIPT_SUFFIX = path.join('.system_generated', 'logs', 'transcript.jsonl');
const DEFAULT_DESKTOP_PROJECT_PATH = '/Users/dimasik/Antigravity Project/claude agent';
const UNTITLED = 'Untitled Gemini Session';

const isTempWorkspace = (projectPath: string): boolean => (
  projectPath === '/tmp'
  || projectPath.startsWith('/tmp/')
  || projectPath === '/private/tmp'
  || projectPath.startsWith('/private/tmp/')
);

const isDefaultGeminiHome = (): boolean => (
  path.resolve(getGeminiHome()) === path.resolve(path.join(os.homedir(), '.gemini'))
);

const decodeWorkspacePath = (rawUris: string | undefined): string => {
  if (!rawUris) return '';
  try {
    const parsed = JSON.parse(rawUris);
    if (!Array.isArray(parsed)) return '';
    for (const entry of parsed) {
      if (typeof entry !== 'string' || !entry.trim()) continue;
      if (entry.startsWith('file://')) {
        return fileURLToPath(entry);
      }
      if (path.isAbsolute(entry)) {
        return entry;
      }
    }
  } catch {
    // Ignore malformed workspace_uris JSON.
  }
  return '';
};

const inspectTranscript = async (filePath: string): Promise<{
  text?: string;
  createdAt?: string;
  updatedAt?: string;
  isSubagentPrompt: boolean;
  hasUserInput: boolean;
}> => {
  try {
    const content = await readFile(filePath, 'utf8');
    const lines = content.split(/\r?\n/).filter((line) => line.trim());
    let firstText: string | undefined;
    let createdAt: string | undefined;
    let updatedAt: string | undefined;
    let isSubagentPrompt = false;
    let hasUserInput = false;

    for (const line of lines) {
      const row = readObjectRecord(JSON.parse(line));
      if (!row) continue;
      const ts = readOptionalString(row.created_at);
      if (ts) {
        if (!createdAt) createdAt = ts;
        updatedAt = ts;
      }
      if (!hasUserInput && row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT' && typeof row.content === 'string') {
        hasUserInput = true;
        if (row.content.trimStart().startsWith('The following is a <SYSTEM_MESSAGE>') && !row.content.includes('<USER_REQUEST>')) {
          isSubagentPrompt = true;
          break;
        }
        const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(row.content);
        const rawText = match ? match[1] : row.content;
        const cleaned = stripAgentOnlyBlocks(rawText)
          .replace(/<images_input>[\s\S]*?<\/images_input>/g, '')
          .replace(/<attached_files>[\s\S]*?<\/attached_files>/g, '')
          .trim();
        if (cleaned) {
          firstText = cleaned;
        }
      }
    }
    return { text: firstText, createdAt, updatedAt, isSubagentPrompt, hasUserInput };
  } catch {
    return { isSubagentPrompt: false, hasUserInput: false };
  }
};

/**
 * Antigravity (`agy` CLI + desktop app) session indexer.
 *
 * Reads both `~/.gemini/antigravity-cli` and `~/.gemini/antigravity`
 * (`conversation_summaries.db` + `brain/<id>/.system_generated/logs/transcript.jsonl`).
 * Skips child subagents and `/tmp` probe runs while indexing all real user sessions.
 */
export class GeminiSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'gemini' as const;

  private geminiHomes(): string[] {
    const homes = [getGeminiHome()];
    if (isDefaultGeminiHome()) {
      for (const jailedHome of listJailGeminiHomes()) {
        if (!homes.includes(jailedHome)) homes.push(jailedHome);
      }
    }
    return homes;
  }

  private brainRoots(): string[] {
    return this.geminiHomes().flatMap((home) => ENGINE_DIRS.map((dir) => path.join(home, dir, 'brain')));
  }

  private summariesDbPaths(): string[] {
    return this.geminiHomes().flatMap((home) => ENGINE_DIRS.map((dir) => path.join(home, dir, 'conversation_summaries.db')));
  }

  private readSummaryMap(): Map<string, SummaryRow> {
    const map = new Map<string, SummaryRow>();
    for (const dbPath of this.summariesDbPaths()) {
      if (!fsSync.existsSync(dbPath)) continue;

      let db: Database.Database | null = null;
      try {
        db = new Database(dbPath, { readonly: true, fileMustExist: true });
        const rows = db.prepare(
          `SELECT conversation_id, title, preview, last_modified_time, workspace_uris, parent_conversation_id
           FROM conversation_summaries`,
        ).all() as SummaryRow[];
        for (const row of rows) {
          if (row.conversation_id && !map.has(row.conversation_id)) {
            map.set(row.conversation_id, row);
          }
        }
      } catch {
        // Missing or busy DB falls back to transcript files.
      } finally {
        db?.close();
      }
    }
    return map;
  }

  private readSingleSummary(sessionId: string): SummaryRow | null {
    for (const dbPath of this.summariesDbPaths()) {
      if (!fsSync.existsSync(dbPath)) continue;

      let db: Database.Database | null = null;
      try {
        db = new Database(dbPath, { readonly: true, fileMustExist: true });
        const row = db.prepare(
          `SELECT conversation_id, title, preview, last_modified_time, workspace_uris, parent_conversation_id
           FROM conversation_summaries
           WHERE conversation_id = ?
           LIMIT 1`,
        ).get(sessionId) as SummaryRow | undefined;
        if (row) return row;
      } catch {
        // Ignore single DB failure and try next root.
      } finally {
        db?.close();
      }
    }
    return null;
  }

  async synchronize(_since?: Date): Promise<number> {
    const summaryMap = this.readSummaryMap();
    const seenIds = new Set<string>();
    let processed = 0;

    for (const root of this.brainRoots()) {
      const files = (await findFilesRecursivelyCreatedAfter(root, '.jsonl', null))
        .filter((filePath) => filePath.endsWith(TRANSCRIPT_SUFFIX));

      for (const filePath of files) {
        const sessionDir = path.dirname(path.dirname(path.dirname(filePath)));
        const sessionId = path.basename(sessionDir);
        if (!sessionId || seenIds.has(sessionId)) continue;
        seenIds.add(sessionId);

        const parsed = await this.buildParsedSession(sessionId, filePath, summaryMap.get(sessionId) ?? null);
        if (!parsed) continue;

        sessionsDb.createSession(
          parsed.sessionId,
          this.provider,
          parsed.projectPath,
          parsed.sessionName,
          parsed.createdAt,
          parsed.updatedAt,
          parsed.jsonlPath,
        );
        processed += 1;
      }
    }

    for (const [sessionId, summary] of summaryMap) {
      if (seenIds.has(sessionId)) continue;
      for (const root of this.brainRoots()) {
        const transcriptPath = path.join(root, sessionId, TRANSCRIPT_SUFFIX);
        if (!fsSync.existsSync(transcriptPath)) continue;
        seenIds.add(sessionId);

        const parsed = await this.buildParsedSession(sessionId, transcriptPath, summary);
        if (!parsed) break;

        sessionsDb.createSession(
          parsed.sessionId,
          this.provider,
          parsed.projectPath,
          parsed.sessionName,
          parsed.createdAt,
          parsed.updatedAt,
          parsed.jsonlPath,
        );
        processed += 1;
        break;
      }
    }

    return processed;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!filePath.endsWith(TRANSCRIPT_SUFFIX)) {
      return null;
    }

    const sessionDir = path.dirname(path.dirname(path.dirname(filePath)));
    const sessionId = path.basename(sessionDir);
    if (!sessionId) {
      return null;
    }

    const summary = this.readSingleSummary(sessionId);
    const parsed = await this.buildParsedSession(sessionId, filePath, summary);
    if (!parsed) {
      return null;
    }

    return sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      parsed.createdAt,
      parsed.updatedAt,
      parsed.jsonlPath,
    );
  }

  private async buildParsedSession(
    sessionId: string,
    transcriptPath: string,
    summary: SummaryRow | null,
  ): Promise<ParsedSession | null> {
    if (summary && summary.parent_conversation_id && summary.parent_conversation_id.trim()) {
      return null;
    }

    const transcriptInfo = await inspectTranscript(transcriptPath);
    if (transcriptInfo.isSubagentPrompt || !transcriptInfo.hasUserInput) {
      return null;
    }

    let mapped = sessionsDb.getSessionByProviderSessionId(sessionId)
      ?? sessionsDb.getSessionById(sessionId);

    let projectPath = mapped?.project_path || decodeWorkspacePath(summary?.workspace_uris);
    if (!projectPath && isDefaultGeminiHome() && fsSync.existsSync(DEFAULT_DESKTOP_PROJECT_PATH)) {
      projectPath = DEFAULT_DESKTOP_PROJECT_PATH;
    }
    if (!projectPath || isTempWorkspace(projectPath)) {
      return null;
    }

    if (!mapped) {
      const pending = sessionsDb.findLatestPendingAppSession(this.provider, projectPath);
      if (pending) {
        sessionsDb.assignProviderSessionId(pending.session_id, sessionId);
        mapped = sessionsDb.getSessionByProviderSessionId(sessionId)
          ?? sessionsDb.getSessionById(sessionId);
      }
    }

    const existingName = mapped?.custom_name?.trim();
    const rawTitle = summary?.title?.trim() || transcriptInfo.text || summary?.preview?.trim();
    const cleanedTitle = rawTitle ? stripAgentOnlyBlocks(rawTitle) || undefined : undefined;
    const sessionName = existingName && existingName !== UNTITLED
      ? existingName
      : normalizeSessionName(cleanedTitle, UNTITLED);

    const fullTranscriptPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    const preferredPath = fsSync.existsSync(fullTranscriptPath) ? fullTranscriptPath : transcriptPath;

    return {
      sessionId,
      projectPath,
      sessionName,
      createdAt: transcriptInfo.createdAt,
      updatedAt: summary?.last_modified_time || transcriptInfo.updatedAt,
      jsonlPath: preferredPath,
    };
  }
}

#!/usr/bin/env node
/**
 * Isolated Antigravity CLI (agy) hook adapter for jailed (non-admin) Neo3 runs.
 *
 * Unlike Dima's personal ~/.gemini/config/hooks/agy-hooks.mjs, this hook never
 * touches Dima's Obsidian vault, personal protocol, or ~/.claude skills. It
 * injects only:
 *   - project-scoped CLAUDE.md files strictly inside NEO3_JAIL_ROOT;
 *   - current Moscow time, server-verified sender/jail instructions, and workMode;
 *   - a defense-in-depth PreToolUse guard blocking direct Keychain CLI invocations
 *     from agent shell commands (agy itself needs /usr/bin/security to read its
 *     Google OAuth token).
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const MAX_PROJECT_RULES_BYTES = 24_000;
const MAX_MEMORY_LINES = 200;
const MAX_MEMORY_BYTES = 25_000;

const BLOCKED_KEYCHAIN_CMD = new RegExp(
  [
    '(?:^|[;&|(\\s`"\'])(?:/usr/bin/)?security(?:\\s|$)',
    '\\bfind-(?:generic|internet)-password\\b',
    '\\bdump-keychain\\b',
    '\\bgit-credential-osxkeychain\\b',
  ].join('|'),
  'i',
);

function readStdin() {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj ?? {}));
}

function systemStep(text) {
  return { systemMessage: { systemMessage: text } };
}

function moscowNowLine() {
  try {
    const fmt = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Moscow',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
    return `РЕАЛЬНОЕ ВРЕМЯ СЕЙЧАС: ${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} МСК. Это системное время, бери его для метки в конце ответа.`;
  } catch {
    return '';
  }
}

function isInsideRoot(target, root) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveReal(target) {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

function isPureNativeIncludeStub(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((line) => /^@(?:AGENTS|GEMINI)\.md$/i.test(line));
}

function trimMemoryContent(rawText, filePath) {
  const lines = rawText.split(/\r?\n/);
  let truncated = false;
  let kept = lines;
  if (kept.length > MAX_MEMORY_LINES) {
    kept = kept.slice(0, MAX_MEMORY_LINES);
    truncated = true;
  }
  let text = kept.join('\n');
  if (Buffer.byteLength(text, 'utf8') > MAX_MEMORY_BYTES) {
    while (text.length > 0 && Buffer.byteLength(text, 'utf8') > MAX_MEMORY_BYTES) {
      text = text.slice(0, Math.max(0, text.length - 512));
    }
    truncated = true;
  }
  if (truncated) {
    text = `${text}\n\n[truncated at ${MAX_MEMORY_LINES} lines / ${MAX_MEMORY_BYTES} bytes — read the rest of ${filePath} with read_file]`;
  }
  return text;
}

/**
 * Loads Claude Code project auto-memory from NEO3_CLAUDE_PROJECT_MEMORY_DIR
 * (set strictly by the Neo3 server for the active project so teammates only
 * ever see their own project's memory).
 */
function projectClaudeMemory() {
  const memDir = (process.env.NEO3_CLAUDE_PROJECT_MEMORY_DIR || '').trim();
  if (!memDir) return [];

  const indexPath = path.join(memDir, 'MEMORY.md');
  const hasIndex = existsSync(indexPath);
  let topicFiles = [];
  if (existsSync(memDir)) {
    try {
      topicFiles = readdirSync(memDir)
        .filter((name) => name.endsWith('.md') && name !== 'MEMORY.md')
        .sort();
    } catch {
      topicFiles = [];
    }
  }

  if (!hasIndex && topicFiles.length === 0) {
    return [
      `PROJECT MEMORY (Claude Code auto-memory — shared with Claude Code):\n`
      + `No MEMORY.md exists for this project yet. If the user asks you to remember project rules, preferences, or durable facts, create topic files in ${memDir}/ and index them in ${indexPath}.`,
    ];
  }

  const headerLines = [
    'PROJECT MEMORY (Claude Code auto-memory — persistent across sessions and shared with Claude Code):',
    `Directory: ${memDir}`,
    `Index file: ${indexPath}`,
  ];
  if (topicFiles.length > 0) {
    headerLines.push(`Topic files in this directory: ${topicFiles.join(', ')}`);
  }
  headerLines.push(
    'Rules (same as Claude Code auto-memory):',
    '- Follow the rules and facts in MEMORY.md below immediately.',
    `- When a topic file listed above relates to the user's request, read it with read_file (path: ${memDir}/<file>) before acting.`,
    `- When the user asks you to remember something for this project or a durable project decision/preference emerges, save it in ${memDir}/ and keep ${indexPath} updated as a concise index.`,
  );

  if (!hasIndex) {
    return [headerLines.join('\n')];
  }

  try {
    if (!statSync(indexPath).isFile()) return [];
    const raw = readFileSync(indexPath, 'utf8').trim();
    const body = raw ? trimMemoryContent(raw, indexPath) : '(MEMORY.md is currently empty)';
    return [`${headerLines.join('\n')}\n\nContents of ${indexPath}:\n\n${body}`];
  } catch {
    return [];
  }
}

/**
 * Reads project CLAUDE.md files strictly inside NEO3_JAIL_ROOT (never above it).
 * Skips a CLAUDE.md only when it resolves to the same file as a GEMINI.md/AGENTS.md
 * that agy loads natively, or is a pure `@AGENTS.md` stub.
 */
function projectClaudeRules(workspacePaths) {
  const rawRoot = (process.env.NEO3_JAIL_ROOT || '').trim();
  const jailRoot = rawRoot ? resolveReal(rawRoot) : null;

  const seen = new Set();
  const blocks = [];
  const roots = Array.isArray(workspacePaths) && workspacePaths.length > 0
    ? workspacePaths
    : (jailRoot ? [jailRoot] : []);

  for (const ws of roots) {
    const realWs = resolveReal(ws);
    if (!realWs) continue;
    if (jailRoot && !isInsideRoot(realWs, jailRoot)) continue;

    const chain = [];
    let dir = realWs;
    if (jailRoot) {
      while (isInsideRoot(dir, jailRoot)) {
        chain.unshift(dir);
        if (dir === jailRoot) break;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    } else {
      // Admin resuming inside a teammate's gemini-home: stay inside the workspace
      // itself so personal parent CLAUDE.md files never leak into the teammate's transcript.
      chain.push(realWs);
    }

    for (const d of chain) {
      const nativeRealPaths = new Set();
      for (const nativeName of ['GEMINI.md', 'AGENTS.md']) {
        const rp = resolveReal(path.join(d, nativeName));
        if (rp) nativeRealPaths.add(rp);
      }
      const hasNative = nativeRealPaths.size > 0;

      for (const f of [
        path.join(d, 'CLAUDE.md'),
        path.join(d, '.claude', 'CLAUDE.md'),
        path.join(d, 'CLAUDE.local.md'),
      ]) {
        const realFile = resolveReal(f);
        if (!realFile || seen.has(realFile) || nativeRealPaths.has(realFile)) continue;
        if (jailRoot && !isInsideRoot(realFile, jailRoot)) continue;
        seen.add(realFile);
        try {
          if (!statSync(realFile).isFile()) continue;
          let text = readFileSync(realFile, 'utf8');
          if (hasNative && isPureNativeIncludeStub(text)) continue;
          if (!text.trim()) continue;
          if (Buffer.byteLength(text, 'utf8') > MAX_PROJECT_RULES_BYTES) {
            text = `${text.slice(0, MAX_PROJECT_RULES_BYTES)}\n…[truncated — read the rest of ${realFile} with read_file]`;
          }
          blocks.push(`PROJECT RULES from ${realFile}:\n\n${text}`);
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }
  return blocks;
}

function sessionStart(input) {
  const steps = [
    ...projectClaudeRules(input.workspacePaths),
    ...projectClaudeMemory(),
  ].map(systemStep);
  return steps.length ? { injectSteps: steps } : {};
}

function preInvocation(input) {
  if (Number(input.invocationNum || 0) !== 0) return {};
  const steps = [];

  const now = moscowNowLine();
  if (now) steps.push(systemStep(now));

  const senderNote = (process.env.NEO3_SENDER_NOTE || '').trim();
  if (senderNote) steps.push(systemStep(senderNote));

  const workMode = (process.env.NEO3_WORK_MODE_TEXT || '').trim();
  if (workMode) steps.push(systemStep(`NEO3 WORK MODE FOR THIS MESSAGE:\n${workMode}`));

  return steps.length ? { injectSteps: steps } : {};
}

function preTool(input) {
  // Only enforce the Keychain guard when running inside a teammate jail;
  // an admin resuming a teammate's conversation runs without NEO3_JAIL_ROOT.
  if (!process.env.NEO3_JAIL_ROOT) return { decision: 'allow' };
  const call = input.toolCall || {};
  if (call.name !== 'run_command') return { decision: 'allow' };
  const command = String(call.args?.CommandLine || '');
  if (command && BLOCKED_KEYCHAIN_CMD.test(command)) {
    return {
      decision: 'deny',
      reason: 'Доступ к системной связке ключей (security / Keychain) в командном доступе запрещён.',
    };
  }
  return { decision: 'allow' };
}

const handlers = {
  'session-start': sessionStart,
  'pre-invocation': preInvocation,
  'pre-tool': preTool,
  stop: () => ({}),
};

try {
  const handler = handlers[process.argv[2]];
  out(handler ? handler(readStdin()) : {});
} catch {
  out({ decision: 'allow' });
}

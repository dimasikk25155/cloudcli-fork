/**
 * Message normalization utilities.
 * Converts NormalizedMessage[] from the session store into ChatMessage[] for the UI.
 */

import type { NormalizedMessage } from '../../../stores/useSessionStore';
import type { ChatMessage, SubagentChildTool, SubagentState, SubagentUsage } from '../types/types';
import { decodeHtmlEntities, unescapeWithMathProtection, formatUsageLimitText, isStopHookFeedbackText, stripAttachmentDisplayTags, stripMemoryCitations } from '../utils/chatFormatting';

function formatToolResultContent(content: unknown): string {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const toolUseErrorMatch = /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/.exec(text.trim());
  return toolUseErrorMatch ? toolUseErrorMatch[1] : text;
}

type ParsedTaskNotification = {
  status: string;
  summary: string;
  result: string;
};

/**
 * Parses a background-agent `<task-notification>` block.
 *
 * The harness injects these as user-role messages when a background task stops.
 * Newer notifications carry extra fields (`<tool-use-id>`, `<note>`, `<usage>`,
 * and a `<result>` markdown payload) that the previous single-shot regex could
 * not match, so the whole raw XML block leaked through as plain user text.
 * Fields are extracted independently so the block renders as an assistant
 * notification plus, when present, the agent's markdown result.
 */
function parseTaskNotification(content: string): ParsedTaskNotification | null {
  if (!content.trimStart().startsWith('<task-notification>')) {
    return null;
  }

  const statusMatch = /<status>([\s\S]*?)<\/status>/.exec(content);
  const summaryMatch = /<summary>([\s\S]*?)<\/summary>/.exec(content);

  let result = '';
  const resultOpen = content.indexOf('<result>');
  if (resultOpen !== -1) {
    const afterOpen = content.slice(resultOpen + '<result>'.length);
    const closeIndex = afterOpen.indexOf('</result>');
    result =
      closeIndex === -1
        ? afterOpen.replace(/<\/task-notification>\s*$/, '').trim()
        : afterOpen.slice(0, closeIndex).trim();
  }

  return {
    status: statusMatch?.[1]?.trim() || 'completed',
    summary: summaryMatch?.[1]?.trim() || 'Background task finished',
    result,
  };
}

/**
 * Tools that start a subagent. Claude Code renamed `Task` to `Agent`; Grok
 * calls it `spawn_subagent`; Gemini (Antigravity CLI) calls it `invoke_subagent`.
 * All render as the subagent card / crab.
 */
export const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'Task',
  'Agent',
  'spawn_subagent',
  'spawn_agent',
  'invoke_subagent',
]);

/** Grok's helper runs in the background unless the call says `background:false`. */
const GROK_SUBAGENT_TOOL = 'spawn_subagent';

function epochMs(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const ms = new Date(value as string | number).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseInput(input: unknown): Record<string, any> {
  if (input && typeof input === 'object') return input as Record<string, any>;
  if (typeof input !== 'string') return {};
  try {
    const parsed = JSON.parse(input);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * State of one Agent/Task call: who runs it, whether it is back and with what
 * effort. An async agent's tool result only says «started» — it is back when
 * its task notification (matched by tool id) arrives.
 */
function buildSubagentState(
  msg: NormalizedMessage,
  childTools: SubagentChildTool[],
  toolResult: { toolUseResult?: unknown } | null,
  resultTimestamp: unknown,
  notification: NormalizedMessage | undefined,
): SubagentState {
  const input = parseInput(msg.toolInput);
  const outcome = (toolResult?.toolUseResult && typeof toolResult.toolUseResult === 'object'
    ? toolResult.toolUseResult
    : {}) as Record<string, any>;
  const isGrok = msg.toolName === GROK_SUBAGENT_TOOL;
  const isAsync = outcome.status === 'async_launched'
    || outcome.isAsync === true
    || input.run_in_background === true
    || (isGrok && input.background !== false);
  const isComplete = isAsync ? Boolean(notification) : Boolean(toolResult);
  const notifiedUsage: SubagentUsage = notification?.usage ?? {};
  const usage: SubagentUsage = isAsync || notification
    ? notifiedUsage
    : {
        toolUses: count(outcome.totalToolUseCount),
        durationMs: count(outcome.totalDurationMs),
        totalTokens: count(outcome.totalTokens),
      };
  // A Grok or Gemini helper runs on its engine's model if the call omits one or passes "inherit".
  const rawInputModel = [input.model, input.Model].find(
    (value): value is string => typeof value === 'string' && Boolean(value.trim()) && value.trim().toLowerCase() !== 'inherit',
  );
  const isGemini = msg.provider === 'gemini' || msg.toolName === 'invoke_subagent';
  const model = [outcome.resolvedModel, outcome.model, rawInputModel, isGrok ? 'grok' : undefined, isGemini ? 'gemini' : undefined]
    .find((value) => typeof value === 'string' && value);

  return {
    childTools,
    currentToolIndex: childTools.length > 0 ? childTools.length - 1 : -1,
    isComplete,
    isAsync,
    status: isAsync
      ? (notification ? String(notification.status || 'completed') : undefined)
      : (toolResult ? ((toolResult as { isError?: boolean }).isError ? 'failed' : 'completed') : undefined),
    model,
    startedAt: epochMs(msg.timestamp),
    finishedAt: isComplete ? epochMs(isAsync ? notification?.timestamp : resultTimestamp) : undefined,
    usage: Object.values(usage).some((value) => value !== undefined) ? usage : undefined,
  };
}

function toChildTool(tool: any): SubagentChildTool {
  return {
    toolId: tool.toolId,
    toolName: tool.toolName,
    toolInput: tool.toolInput,
    toolResult: tool.toolResult || null,
    timestamp: new Date(tool.timestamp || Date.now()),
  };
}

/**
 * Convert NormalizedMessage[] from the session store into ChatMessage[]
 * that the existing UI components expect.
 *
 * Truly internal/system content is already filtered server-side. Some Claude
 * transcript artifacts such as local slash commands and compact summaries are
 * intentionally preserved and annotated so they can render like normal chat.
 */
export function normalizedToChatMessages(messages: NormalizedMessage[]): ChatMessage[] {
  const converted: ChatMessage[] = [];
  let assistantReplyNumber = 0;

  // First pass: collect tool results for attachment
  const toolResultMap = new Map<string, NormalizedMessage>();
  const toolUseIds = new Set<string>();
  // Rows produced inside a subagent (live stream: `parentToolUseId`) belong to
  // the subagent card of their Agent/Task call, never to the main transcript.
  const liveChildTools = new Map<string, NormalizedMessage[]>();
  const childResults = new Map<string, NormalizedMessage>();
  // A background agent's return, keyed by the Agent call it closes.
  const notifications = new Map<string, NormalizedMessage>();
  for (const msg of messages) {
    if (msg.kind === 'task_notification' && msg.toolId) {
      const previous = notifications.get(msg.toolId);
      // Codex can report completion before its separate final-answer envelope.
      if (!previous || (msg.provider === 'codex' && previous.id === msg.id
        && previous.status === msg.status && !previous.summary && msg.summary)) {
        notifications.set(msg.toolId, msg);
      }
    }
    if (msg.parentToolUseId) {
      if (msg.kind === 'tool_use' && msg.toolId) {
        const list = liveChildTools.get(msg.parentToolUseId) || [];
        list.push(msg);
        liveChildTools.set(msg.parentToolUseId, list);
      } else if (msg.kind === 'tool_result' && msg.toolId) {
        childResults.set(msg.toolId, msg);
      }
      continue;
    }

    if (msg.kind === 'tool_use' && msg.toolId) {
      toolUseIds.add(msg.toolId);
    }

    if (msg.kind === 'tool_result' && msg.toolId) {
      toolResultMap.set(msg.toolId, msg);
    }
  }

  for (const msg of messages) {
    if (msg.parentToolUseId) {
      continue;
    }

    const sharedMetadata = {
      displayText: msg.displayText,
      commandName: msg.commandName,
      commandMessage: msg.commandMessage,
      commandArgs: msg.commandArgs,
      isLocalCommand: msg.isLocalCommand,
      isLocalCommandStdout: msg.isLocalCommandStdout,
      isCompactSummary: msg.isCompactSummary,
    };

    switch (msg.kind) {
      case 'text': {
        const content = msg.content || '';
        const images = Array.isArray(msg.images) && msg.images.length > 0 ? msg.images : undefined;
        if (!content.trim() && !images) continue;

        if (msg.role === 'user') {
          if (isStopHookFeedbackText(content)) {
            continue;
          }
          // Parse task notifications
          const taskNotif = parseTaskNotification(content);
          if (taskNotif) {
            converted.push({
              type: 'assistant',
              content: taskNotif.summary,
              timestamp: msg.timestamp,
              isTaskNotification: true,
              taskStatus: taskNotif.status,
              ...sharedMetadata,
            });
            // Render the agent's result as a normal assistant message so its
            // markdown displays correctly instead of leaking raw XML.
            if (taskNotif.result) {
              converted.push({
                type: 'assistant',
                content: formatUsageLimitText(unescapeWithMathProtection(decodeHtmlEntities(taskNotif.result))),
                timestamp: msg.timestamp,
                ...sharedMetadata,
              });
            }
          } else {
            converted.push({
              type: 'user',
              id: msg.id,
              content: stripAttachmentDisplayTags(unescapeWithMathProtection(decodeHtmlEntities(content))),
              timestamp: msg.timestamp,
              images,
              ...sharedMetadata,
            });
          }
        } else {
          let text = decodeHtmlEntities(content);
          text = unescapeWithMathProtection(text);
          text = formatUsageLimitText(text);
          text = stripMemoryCitations(text);
          if (!text.trim()) continue;
          const signedNumber = /🕐[^\n]*✉️?\s*#(\d+)/u.exec(text)?.[1];
          assistantReplyNumber = Math.max(assistantReplyNumber + 1, signedNumber ? Number(signedNumber) : 0);
          converted.push({
            type: 'assistant',
            content: text,
            timestamp: msg.timestamp,
            replyNumber: assistantReplyNumber,
            completionDurationMs: count(msg.completionDurationMs),
            thinkingDurationMs: count(msg.thinkingDurationMs),
            ...sharedMetadata,
          });
        }
        break;
      }

      case 'tool_use': {
        const tr = msg.toolResult || (msg.toolId ? toolResultMap.get(msg.toolId) : null);
        const isSubagentContainer = SUBAGENT_TOOL_NAMES.has(msg.toolName || '');

        // Child tools: the subagent transcript (history) plus live rows tagged
        // with this call's id; the same tool may come from both.
        const childTools: SubagentChildTool[] = [];
        if (isSubagentContainer) {
          const seenChildIds = new Set<string>();
          const pushChild = (child: SubagentChildTool) => {
            if (child.toolId && seenChildIds.has(child.toolId)) return;
            if (child.toolId) seenChildIds.add(child.toolId);
            childTools.push(child);
          };
          if (Array.isArray(msg.subagentTools)) {
            for (const tool of msg.subagentTools as any[]) {
              pushChild(toChildTool(tool));
            }
          }
          for (const child of (msg.toolId && liveChildTools.get(msg.toolId)) || []) {
            const result = child.toolId ? childResults.get(child.toolId) : undefined;
            pushChild(toChildTool({
              ...child,
              toolResult: result
                ? { content: formatToolResultContent(result.content || ''), isError: Boolean(result.isError) }
                : null,
            }));
          }
        }

        const helperResult = msg.provider === 'codex' && isSubagentContainer && msg.toolId
          ? notifications.get(msg.toolId) : undefined;
        const toolResult = helperResult?.summary
          ? { content: String(helperResult.summary), isError: helperResult.status === 'failed' }
          : tr
          ? {
              content: formatToolResultContent(tr.content),
              isError: Boolean(tr.isError),
              toolUseResult: (tr as any).toolUseResult,
            }
          : null;

        converted.push({
          type: 'assistant',
          content: '',
          timestamp: msg.timestamp,
          isToolUse: true,
          toolName: msg.toolName,
          toolInput: typeof msg.toolInput === 'string' ? msg.toolInput : JSON.stringify(msg.toolInput ?? '', null, 2),
          toolId: msg.toolId,
          toolResult,
          isSubagentContainer,
          subagentState: isSubagentContainer
            ? buildSubagentState(
                msg,
                childTools,
                toolResult,
                tr && 'timestamp' in tr ? tr.timestamp : undefined,
                msg.toolId ? notifications.get(msg.toolId) : undefined,
              )
            : undefined,
          ...sharedMetadata,
        });
        break;
      }

      case 'thinking':
        if (msg.content?.trim()) {
          converted.push({
            type: 'assistant',
            content: unescapeWithMathProtection(msg.content),
            timestamp: msg.timestamp,
            isThinking: true,
            ...sharedMetadata,
          });
        }
        break;

      case 'error':
        converted.push({
          type: 'error',
          content: msg.content || 'Unknown error',
          timestamp: msg.timestamp,
          ...sharedMetadata,
        });
        break;

      case 'interactive_prompt':
        converted.push({
          type: 'assistant',
          content: msg.content || '',
          timestamp: msg.timestamp,
          isInteractivePrompt: true,
          ...sharedMetadata,
        });
        break;

      case 'task_notification':
        // The return of a call shown in this chat folds into that call's row
        // (the subagent's crab gets its tick); a background Bash just ends.
        if (msg.toolId && toolUseIds.has(msg.toolId)) {
          break;
        }
        converted.push({
          type: 'assistant',
          content: msg.summary || 'Background task update',
          timestamp: msg.timestamp,
          isTaskNotification: true,
          taskStatus: msg.status || 'completed',
          ...sharedMetadata,
        });
        break;

      case 'stream_delta': {
        const content = stripMemoryCitations(decodeHtmlEntities(msg.content || ''));
        if (content.trim()) {
          converted.push({
            type: 'assistant',
            content,
            timestamp: msg.timestamp,
            isStreaming: true,
            ...sharedMetadata,
          });
        }
        break;
      }

      // stream_end, complete, status, permission_*, session_created
      // are control events — not rendered as messages
      case 'stream_end':
      case 'complete':
      case 'status':
      case 'permission_request':
      case 'permission_cancelled':
      case 'session_created':
        // Skip — these are handled by useChatRealtimeHandlers
        break;

      // tool_result is handled via attachment to tool_use above
      case 'tool_result': {
        if (msg.toolId && toolUseIds.has(msg.toolId)) {
          break;
        }

        // A result with a toolId but no matching tool_use in the loaded set is
        // almost always a tool_use/tool_result pair split across a pagination
        // boundary (older page not loaded yet). Rendering its raw content here
        // produces an unstyled dump that "fixes itself" once the older page
        // loads; skip it and let it attach to its tool_use when that arrives.
        if (msg.toolId) {
          break;
        }

        const content = formatToolResultContent(msg.content || '');
        if (!content.trim()) {
          break;
        }

        converted.push({
          type: msg.isError ? 'error' : 'assistant',
          content,
          timestamp: msg.timestamp,
          toolId: msg.toolId,
          ...sharedMetadata,
        });
        break;
      }

      default:
        break;
    }
  }

  return converted;
}

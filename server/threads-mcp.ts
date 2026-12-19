#!/usr/bin/env node
/**
 * Neo3 threads — stdio MCP server loaded by every engine (Claude, Codex, Grok).
 *
 * It holds no state and no rights of its own: each tool call is forwarded to
 * the Neo3 server that started the engine (`NEO3_THREADS_API_URL`) with the
 * thread token of that run (`NEO3_THREADS_TOKEN`). Both variables come from
 * the engine process environment — Neo3 puts them there per run; the global
 * registration (~/.claude.json, ~/.codex/config.toml) carries no secret.
 * No token → every tool answers «тред недоступен в этом движке»;
 * `NEO3_THREADS_OFF=1` (the user switched threads off) → spawn/message refused
 * with the registry's «мод выключен» text; status/stop still go through when
 * the run has a token (the chat already has threads).
 */

import { modOffMessage } from '../shared/mods.js';

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const MAX_WAIT_SEC = 600;
const HTTP_MARGIN_MS = 60_000;

const textResult = (text: string, isError = false) => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

const apiUrl = (process.env.NEO3_THREADS_API_URL
  || `http://127.0.0.1:${process.env.SERVER_PORT || '3001'}/api/threads`).replace(/\/$/, '');
const apiToken = (process.env.NEO3_THREADS_TOKEN || '').trim();
/** The user switched «Треды» off in Neo3: the run has no token on purpose. */
const threadsOff = (process.env.NEO3_THREADS_OFF || '').trim() === '1';

const tools: ToolDefinition[] = [
  {
    name: 'workspace_action',
    description: 'Work in this chat project only. Read handed-off mail, prepare reply drafts, create/revise documents, search opted-in knowledge and prepare assignments/tasks. Never sends, approves or publishes outside Neo3. Mail needs an explicit handoff bound to this chat. data contains action fields; id and revision identify an existing record. artifact.publish {data:{path, title?}} shows a project file (HTML infographic/slides/dashboard, Markdown, PDF, image, Jev report.html) large in the Neo3 canvas with versions and the user\'s comments, source = this chat; path is inside the project (relative to it or absolute). artifact.list lists published artifacts of the project. Sidebar order (never deletes anything): group.list; group.create {data:{name}}; group.rename {data:{id,name}}; group.add / group.remove {data:{id,itemType:\'project\'|\'session\',itemId}}; pin.set {data:{sessionId?,pinned}}. settings.propose {data:{changes:{key:value},reason}} only suggests interface/theme/mod settings: the person reviews and applies it in Settings. browser.* — your own invisible WebKit browser (nothing appears on the Mac; the user watches it live in the Neo3 canvas «Браузер» tab). Never use Safari. One page per chat: browser.open {data:{url}} opens it (again → goes there in the same page); browser.click {data:{selector} | {text} | {x,y}}; browser.type {data:{text, selector?, submit?}}; browser.press {data:{key: Enter|Tab|Backspace|Escape|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|PageDown|PageUp}}; browser.scroll {data:{dy}}; browser.read {data:{format: text|html|links, selector?, max?}} reads the page directly; browser.eval {data:{js}}; browser.wait {data:{selector?, ms?}}; browser.screenshot saves a JPEG and returns its path; browser.close. Always call browser.close as soon as you are done with the page — the browser leaves memory. safari.show {data:{url}} is an old synonym of browser.open. For page text without interaction curl/WebFetch is enough. Agents (the owner\'s named helpers with a role, memory, engine and model): agent.list returns the team (name, first line of the role, provider, model); agent.remember {data:{text}} adds a rule to the memory of the agent THIS chat belongs to (e.g. "до 4 переделок") — every next chat of that agent gets it; a chat without an agent answers "не привязан к агенту". Keys: secret.request {data:{name, why}} asks the user (Dima) for a secret you need — name like FB_PAGE_TOKEN (^[A-Z][A-Z0-9_]{2,63}$), why = what it is for, he sees it; he types the value into a hidden field in Neo3 and it goes straight into the secrets file (by default ~/Antigravity Project/.secrets.env). You never see the value: the call waits up to 10 minutes and answers "NAME сохранён в файле секретов" (read it from that file by name, never print it) or "Дима отказал"; "Дима пока не ответил — спроси позже" means ask again later with the same name. Never ask the user to paste a key into the chat. Relay (the user says «хэндофф»/«handoff»/«эстафета» or asks to move to a new chat): write the handoff note under docs/handoff/ of this project first, then relay.launch {data:{file}} (path inside the project, relative or absolute) — the note is checked now and, when your current turn ends, Neo3 itself opens a linked continuation chat on the same engine/model/effort and starts it with the note, like «Перенести»; the user\'s tab follows. After it succeeds, end your turn at once with one short line. Errors: already moved, a move in progress, relay switched off, file outside the project.',
    inputSchema: {
      type:'object',
      properties:{
        action:{type:'string',enum:['document.list','document.read','document.create','document.revise','knowledge.search','assignment.list','assignment.read','assignment.create','assignment.update','project.users','task.create','mail.read','mail.draft','artifact.publish','artifact.list','group.list','group.create','group.rename','group.add','group.remove','pin.set','settings.propose','browser.open','browser.click','browser.type','browser.press','browser.scroll','browser.read','browser.eval','browser.wait','browser.screenshot','browser.close','safari.show','agent.list','agent.remember','secret.request','relay.launch']},
        id:{type:'string'},revision:{type:'number'},data:{type:'object'},
      },
      required:['action'],
    },
  },
  {
    name: 'spawn_thread',
    description: [
      'Open a new Neo3 chat (a "thread") in the same project and start it on a task. The thread is a real chat:',
      'the user sees it in the sidebar, can open it and write to it. Use threads for parallel or routine work,',
      'or when the user asks to split a topic into a separate session.',
      'From a Gemini chat a thread defaults to Gemini (inheriting the parent model, fallback gemini-4-neon);',
      'from other engines it defaults to Grok grok-4.7-build-fast.',
      'provider: "gemini" | "grok" | "claude" | "codex" | "local" (free local model on the Claude engine).',
      'Models: gemini — gemini-4-neon and catalog Antigravity models; grok-4.7, grok-4.7-build-fast; claude opus[1m], sonnet[1m], fable, local-qwen35-9b, local-ornith-9b, local-qwen36-35b;',
      'codex — catalog models of the astra/sol families. At most 3 threads work at once; a thread cannot open threads.',
      'agent: the name of one of the owner\'s agents (see workspace_action agent.list, e.g. "Критик") — the thread gets that agent\'s role, memory and checks and, unless you pass provider/model, its engine and model; its title starts with the agent name. Unknown name → error with the names that exist.',
      'The prompt must be self-contained: the thread does not see this conversation.',
      'Returns threadId. When the user is idle and all threads are done, Neo3 sends you one «Треды готовы» message.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Complete task for the thread (it does not see this chat).' },
        title: { type: 'string', description: 'Short chat name shown in the sidebar.' },
        provider: { type: 'string', enum: ['gemini', 'grok', 'claude', 'codex', 'local'], description: 'Engine; defaults to gemini in a Gemini chat, else grok.' },
        model: { type: 'string', description: 'Model id of that engine; default per engine (with agent: the agent\'s model).' },
        agent: { type: 'string', description: 'Name of an agent (workspace_action agent.list); the thread works in its role and memory.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'thread_status',
    description: [
      'State of your threads (or one thread): working / waiting (asks a question) / done / failed, with the last reply.',
      `wait: seconds (≤ ${MAX_WAIT_SEC}) to wait until the threads stop working before answering.`,
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'One thread; omit for all threads of this chat.' },
        wait: { type: 'number', description: `Seconds to wait for completion, 0–${MAX_WAIT_SEC}.` },
      },
    },
  },
  {
    name: 'message_thread',
    description: 'Send a follow-up message to an idle thread (refused while it is working: "тред занят").',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        text: { type: 'string', description: 'Message for the thread.' },
      },
      required: ['threadId', 'text'],
    },
  },
  {
    name: 'stop_thread',
    description: 'Stop the current run of a thread (same as the user pressing Stop in it).',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
      },
      required: ['threadId'],
    },
  },
];

const TOOL_NAMES = new Set(tools.map((tool) => tool.name));
/** Tools that start new thread work — refused while «Треды» is switched off. */
const NEW_WORK_TOOLS = new Set(['spawn_thread', 'message_thread']);

function pickArguments(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(((tools.find((tool) => tool.name === name)?.inputSchema.properties) ?? {}) as Record<string, unknown>);
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (args[key] !== undefined) picked[key] = args[key];
  }
  return picked;
}

async function callTool(name: string, args: Record<string, unknown>) {
  if (!TOOL_NAMES.has(name)) {
    return textResult(`Unknown tool: ${name}`, true);
  }
  // «Треды» switched off: nothing new — no new thread, no message to one.
  // Following and stopping threads the chat already has stays possible (the
  // run then still has a token).
  if (threadsOff && (NEW_WORK_TOOLS.has(name) || !apiToken)) {
    return textResult(
      NEW_WORK_TOOLS.has(name)
        ? `${modOffMessage('modThreads')}. Новый тред открыть или написать в тред нельзя — сделай работу сам в этом чате.`
        : `${modOffMessage('modThreads')}. У этого чата нет запущенных тредов.`,
      true,
    );
  }
  if (!apiToken) {
    return textResult(
      'Тред недоступен в этом движке: Neo3 не передал токен тредов (NEO3_THREADS_TOKEN) в окружение этого прогона. '
      + 'Треды работают только в чатах Neo3.',
      true,
    );
  }

  const input = pickArguments(name, args);
  // secret.request waits on the server for the user's answer (≤ MAX_WAIT_SEC), like thread_status with wait.
  const waitSec = name === 'thread_status' && typeof input.wait === 'number'
    ? Math.min(Math.max(input.wait, 0), MAX_WAIT_SEC)
    : name === 'workspace_action' && input.action === 'secret.request' ? MAX_WAIT_SEC : 0;
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/tools/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(waitSec * 1000 + HTTP_MARGIN_MS),
    });
  } catch (error) {
    return textResult(`Neo3 не ответил (${error instanceof Error ? error.message : String(error)}).`, true);
  }

  let payload: { success?: boolean; data?: unknown; error?: string } = {};
  try {
    payload = await response.json() as typeof payload;
  } catch {
    payload = {};
  }
  if (!response.ok || payload.success === false) {
    return textResult(payload.error || `Neo3 отказал (${response.status}).`, true);
  }
  return textResult(JSON.stringify(payload.data ?? null, null, 2));
}

async function handleMessage(message: JsonRpcRequest) {
  if (message.method === 'initialize') {
    return {
      protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'neo3-threads', version: '1.0.0' },
    };
  }
  if (message.method === 'ping') {
    return {};
  }
  if (message.method === 'tools/list') {
    return { tools };
  }
  if (message.method === 'tools/call') {
    const params = message.params || {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    return callTool(name, args);
  }
  if (message.method.startsWith('notifications/')) {
    return undefined;
  }
  throw new Error(`Unsupported method: ${message.method}`);
}

// MCP stdio transport: newline-delimited JSON-RPC, one message per line.
function writeMessage(message: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let newlineIndex: number;
  while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
    const rawMessage = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!rawMessage) continue;

    void (async () => {
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(rawMessage) as JsonRpcRequest;
      } catch (error) {
        writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: error instanceof Error ? error.message : String(error) } });
        return;
      }
      try {
        const result = await handleMessage(request);
        if (request.id !== undefined) writeMessage({ jsonrpc: '2.0', id: request.id, result });
      } catch (error) {
        if (request.id !== undefined) {
          writeMessage({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: error instanceof Error ? error.message : String(error) } });
        }
      }
    })();
  }
});
process.stdin.on('end', () => process.exit(0));

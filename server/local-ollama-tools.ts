/**
 * Windows-first tool suite for the direct local Ollama agent (`local-ollama-chat.ts`).
 *
 * The local model runs on the Windows RTX 5070 box, where Dima's Obsidian vault
 * mirror (`C:\Obsidian-Vault\Dimasik`), Firefox twin (`ffx`), working folders
 * (`C:\claude-workspace`), and Downloads (`C:\Users\Администратор\Downloads`)
 * live. All Windows operations execute over the LAN SSH alias (`ssh windows`)
 * using UTF-16LE `-EncodedCommand` so Cyrillic paths, quotes, and Russian text
 * pass through cleanly without temporary files.
 *
 * `mac_exec` is reserved for Git repositories that live on the Mac
 * (`/Users/dimasik/Antigravity Project/...`) and SSH hops to VPS hosts.
 */

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_WIN_OBSIDIAN_ROOT = 'C:\\Obsidian-Vault\\Dimasik';
export const DEFAULT_WIN_WORK_DIR = 'C:\\claude-workspace';
export const DEFAULT_WIN_SSH_HOST = 'windows';

const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 120;
const MAX_OUTPUT_CHARS = 10_000;

export type OllamaToolSchema = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
};

export type LocalToolExecutionContext = {
  cwd: string;
  signal?: AbortSignal;
  winSshHost?: string;
  winObsidianRoot?: string;
  winWorkDir?: string;
  runProcess?: ProcessRunner;
};

export type LocalToolExecutionResult = {
  content: string;
  isError: boolean;
};

export type ProcessRunResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type ProcessRunner = (
  file: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number; signal?: AbortSignal; stdin?: string },
) => Promise<ProcessRunResult>;

export const LOCAL_AGENT_TOOLS: OllamaToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'obsidian_search',
      description:
        'Поиск заметок в зеркале Obsidian Димы на Windows (C:\\Obsidian-Vault\\Dimasik). Всегда вызывай первым шагом перед работой с проектами, серверами, ботами, контактами или правилами. Возвращает пути, даты обновления (сначала самые свежие) и фрагменты совпадений.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Ключевые слова для поиска через пробел (например: "hr-wa autoshop" или "firefox-twin ffx").',
          },
          folder: {
            type: 'string',
            description: 'Необязательная подпапка внутри вольта (например: "Autoshop", "wiki", "Tyres", "HR-Bot").',
          },
          limit: {
            type: 'number',
            description: 'Максимум результатов (по умолчанию 10, максимум 20).',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'obsidian_read',
      description:
        'Читает заметку из зеркала Obsidian на Windows (C:\\Obsidian-Vault\\Dimasik) по относительному пути из obsidian_search.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Относительный путь к .md файлу внутри вольта (например: "wiki/skills/firefox-twin.md" или "Autoshop/hr-wa.md").',
          },
          start_line: {
            type: 'number',
            description: 'Первая строка (1-based, по умолчанию 1).',
          },
          end_line: {
            type: 'number',
            description: 'Последняя строка (включительно, по умолчанию 200).',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'windows_exec',
      description:
        'Выполняет PowerShell-команду на Windows-машине (основная рабочая среда: RTX 5070, браузер ffx, Python, Node, C:\\claude-workspace, C:\\Users\\Администратор\\Downloads). Для браузера используй только ffx (ffx start, ffx open <url>, ffx read, ffx click, ffx type, ffx stop).',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Команда PowerShell для выполнения на Windows.',
          },
          cwd: {
            type: 'string',
            description: 'Рабочая папка на Windows (по умолчанию C:\\claude-workspace).',
          },
          timeout_sec: {
            type: 'number',
            description: 'Таймаут в секундах (по умолчанию 30, максимум 120).',
          },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'windows_read_file',
      description: 'Читает текстовый файл на Windows-машине (например скрипт, лог или конфиг в C:\\claude-workspace).',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Полный путь к файлу на Windows.',
          },
          start_line: {
            type: 'number',
            description: 'Первая строка (1-based, по умолчанию 1).',
          },
          end_line: {
            type: 'number',
            description: 'Последняя строка (включительно, по умолчанию 250).',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'windows_write_file',
      description:
        'Создаёт или перезаписывает текстовый файл на Windows (родительские папки создаются автоматически; для .ps1 пишется UTF-8 с BOM). Готовые файлы для Димы сохраняй в C:\\Users\\Администратор\\Downloads\\<папка>\\. Запись в C:\\Obsidian-Vault запрещена (это зеркало только для чтения).',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Полный путь к файлу на Windows.',
          },
          content: {
            type: 'string',
            description: 'Полное содержимое файла.',
          },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mac_read_file',
      description:
        'Читает текстовый файл проекта на Mac (например в /Users/dimasik/Antigravity Project/...). Поддерживает абсолютный путь, ~/... или относительный путь от папки текущего проекта.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Путь к файлу на Mac.',
          },
          start_line: {
            type: 'number',
            description: 'Первая строка (1-based, по умолчанию 1).',
          },
          end_line: {
            type: 'number',
            description: 'Последняя строка (включительно, по умолчанию 250).',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mac_edit_file',
      description:
        'Точечно редактирует файл проекта на Mac: заменяет ровно одно точное вхождение строки target на replacement. Основной и самый надёжный способ править код на Mac. Запись в Obsidian (Dimasik-Obsidian) и системные папки запрещена.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Путь к файлу проекта на Mac.',
          },
          target: {
            type: 'string',
            description: 'Точный существующий фрагмент файла (с пробелами и переносами), который нужно заменить. Должен встречаться в файле ровно 1 раз.',
          },
          replacement: {
            type: 'string',
            description: 'Новый текст, который встанет на место target.',
          },
        },
        required: ['path', 'target', 'replacement'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mac_write_file',
      description:
        'Создаёт новый или перезаписывает текстовый файл проекта на Mac (родительские папки создаются автоматически). Запись в Obsidian (Dimasik-Obsidian), ~/.claude, ~/.cloudcli и .secrets* строго запрещена.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Путь к файлу проекта на Mac.',
          },
          content: {
            type: 'string',
            description: 'Полное содержимое файла.',
          },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mac_exec',
      description:
        'Выполняет bash/zsh команду на Mac для проектов в /Users/dimasik/Antigravity Project/ (поиск rg, git, тесты, сборка) или SSH на серверы (ssh vps-fi, ssh mitya-vps). Для чтения и правки кода предпочитай mac_read_file / mac_edit_file / mac_write_file. Браузер и Obsidian — на Windows.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Команда shell на Mac.',
          },
          cwd: {
            type: 'string',
            description: 'Рабочая директория на Mac (по умолчанию папка текущего проекта чата).',
          },
          timeout_sec: {
            type: 'number',
            description: 'Таймаут в секундах (по умолчанию 30, максимум 120).',
          },
        },
        required: ['command'],
      },
    },
  },
];

export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function psSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function truncateToolOutput(text: string, maxChars = MAX_OUTPUT_CHARS): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const kept = normalized.slice(0, maxChars);
  const dropped = normalized.length - maxChars;
  return `${kept}\n\n[вывод обрезан: скрыто ещё ${dropped} симв. Уточни запрос или диапазон строк.]`;
}

export function isForbiddenMacCommand(command: string): string | null {
  const lower = command.toLowerCase();
  if (/\b(rm|rmdir|unlink|mv)\b/.test(lower)) {
    const protectedTargets = [
      '/.claude',
      '~/.claude',
      '/.codex',
      '~/.codex',
      '/.grok',
      '~/.grok',
      '/.cloudcli',
      '~/.cloudcli',
      'library/launchagents',
      '.secrets',
    ];
    for (const target of protectedTargets) {
      if (lower.includes(target)) {
        return `Запрещено удалять или перемещать защищённый путь (${target}).`;
      }
    }
    if (/(?:rm\s+-[a-z]*r[a-z]*|rm\s+-rf)\s+["']?(?:~|\/users\/dimasik)\/antigravity project["']?(\s|$)/.test(lower)) {
      return 'Запрещено удалять корневую папку ~/Antigravity Project.';
    }
  }

  if (/\b(google\s+chrome|chromium|microsoft\s+edge|playwright|open\s+-a\s+["']?(?:google chrome|safari|firefox|microsoft edge))\b/i.test(command)) {
    return 'На Mac браузеры для локальной модели отключены. Используй копию Firefox `ffx` на Windows через `windows_exec`.';
  }

  if (lower.includes('dimasik-obsidian')) {
    if (/(?:>>?|\b(?:tee|rm|rmdir|unlink|mv|cp|touch|mkdir|sed\s+-i|perl\s+-i|python3?|node)\b)/i.test(command)) {
      return 'Obsidian открыт для локальной модели строго только для чтения. Не изменяй и не создавай файлы в Dimasik-Obsidian.';
    }
  }

  return null;
}

export function resolveMacPath(rawPath: string, cwd: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/')) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cwd, trimmed);
}

export function isForbiddenMacWritePath(filePath: string, cwd = process.cwd()): string | null {
  const resolved = resolveMacPath(filePath, cwd);
  const lower = resolved.toLowerCase();
  const homeLower = os.homedir().toLowerCase();

  if (lower.includes('/dimasik-obsidian/') || lower.endsWith('/dimasik-obsidian')) {
    return 'Obsidian открыт для локальной модели строго только для чтения. Запись в Dimasik-Obsidian запрещена.';
  }

  const protectedPrefixes = [
    `${homeLower}/.claude`,
    `${homeLower}/.codex`,
    `${homeLower}/.grok`,
    `${homeLower}/.cloudcli`,
    `${homeLower}/library/launchagents`,
  ];
  for (const prefix of protectedPrefixes) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) {
      return `Запрещено изменять защищённую папку (${prefix}).`;
    }
  }

  const base = path.basename(lower);
  if (base.startsWith('.secrets') || lower.includes('/.secrets.d/')) {
    return 'Запрещено изменять файлы секретов (.secrets*).';
  }

  return null;
}

export function isForbiddenWindowsWritePath(filePath: string): string | null {
  const normalized = filePath.replace(/\//g, '\\').toLowerCase().trim();
  if (normalized.startsWith('c:\\obsidian-vault')) {
    return 'C:\\Obsidian-Vault — это зеркало только для чтения (Syncthing receiveonly). Не перезаписывай файлы в нём напрямую.';
  }
  return null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  const base = Number.isFinite(n) ? Math.floor(n) : fallback;
  return Math.max(min, Math.min(max, base));
}

function defaultProcessRunner(
  file: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number; signal?: AbortSignal; stdin?: string },
): Promise<ProcessRunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        signal: options.signal,
        env: process.env,
      },
      (error, stdout, stderr) => {
        if (error && (error.name === 'AbortError' || options.signal?.aborted)) {
          reject(error);
          return;
        }
        const exitCode =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? Number((error as { code?: number }).code)
            : error
              ? 1
              : 0;
        const extraError =
          error && !stderr && !stdout
            ? error.killed
              ? `Команда прервана по таймауту (${Math.round(options.timeoutMs / 1000)} с).`
              : error.message
            : '';
        resolve({
          stdout: String(stdout || ''),
          stderr: String(stderr || extraError || ''),
          exitCode,
        });
      },
    );
    if (options.stdin !== undefined) {
      child.stdin?.end(options.stdin, 'utf8');
    } else {
      child.stdin?.end();
    }
  });
}

// Tiny UTF-16LE bootstrap so SSH argv stays under 400 bytes (never hits
// OpenSSH ControlMaster `sendmsg: Message too long`) while the real script
// streams over UTF-8 stdin of arbitrary size.
const WIN_PS_STDIN_BOOTSTRAP = encodePowerShellCommand(
  '$ProgressPreference="SilentlyContinue";[Console]::InputEncoding=[System.Text.Encoding]::UTF8;[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;$__s=[Console]::In.ReadToEnd();Invoke-Expression $__s',
);

async function runWindowsPowerShell(
  script: string,
  context: LocalToolExecutionContext,
  timeoutSec: number,
): Promise<ProcessRunResult> {
  const runner = context.runProcess ?? defaultProcessRunner;
  const sshHost = context.winSshHost || process.env.LOCAL_LLM_WIN_SSH_HOST || DEFAULT_WIN_SSH_HOST;
  return runner(
    'ssh',
    [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      sshHost,
      'powershell',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      WIN_PS_STDIN_BOOTSTRAP,
    ],
    {
      timeoutMs: timeoutSec * 1000,
      signal: context.signal,
      stdin: script,
    },
  );
}

function formatProcessResult(res: ProcessRunResult): LocalToolExecutionResult {
  const parts: string[] = [];
  if (res.stdout.trim()) {
    parts.push(res.stdout.trimEnd());
  }
  if (res.stderr.trim()) {
    parts.push(`[stderr]\n${res.stderr.trimEnd()}`);
  }
  const body = parts.length > 0 ? parts.join('\n\n') : '(пустой вывод)';
  const prefix = res.exitCode === 0 ? '' : `[exit code ${res.exitCode}]\n`;
  return {
    content: truncateToolOutput(`${prefix}${body}`),
    isError: res.exitCode !== 0,
  };
}

async function runObsidianSearch(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) {
    return { content: 'Ошибка: передай непустой параметр query.', isError: true };
  }
  const folder = typeof args.folder === 'string' ? args.folder.trim().replace(/^[/\\]+/, '') : '';
  const limit = clampInt(args.limit, 10, 1, 20);
  const vaultRoot = context.winObsidianRoot || process.env.LOCAL_LLM_WIN_OBSIDIAN_ROOT || DEFAULT_WIN_OBSIDIAN_ROOT;

  const psScript = `
$vaultRoot = [System.IO.Path]::GetFullPath(${psSingleQuote(vaultRoot)})
if (-not (Test-Path -LiteralPath $vaultRoot)) {
  Write-Error "Зеркало Obsidian не найдено на Windows: $vaultRoot"
  exit 1
}
$sub = ${psSingleQuote(folder)}
$searchRoot = if ($sub) { [System.IO.Path]::GetFullPath((Join-Path $vaultRoot $sub)) } else { $vaultRoot }
if (-not $searchRoot.StartsWith($vaultRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Error "Недопустимая подпапка вне вольта: $sub"
  exit 1
}
if (-not (Test-Path -LiteralPath $searchRoot)) {
  Write-Output "Подпапка не найдена: $sub. Попробуй поиск по всему вольту без folder."
  exit 0
}
$rawQuery = ${psSingleQuote(query)}
$tokens = @($rawQuery -split '\\s+' | Where-Object { $_.Length -ge 2 } | Select-Object -Unique)
if ($tokens.Count -eq 0) { $tokens = @($rawQuery) }
$limit = ${limit}

$files = Get-ChildItem -LiteralPath $searchRoot -Recurse -File -Filter '*.md' -ErrorAction SilentlyContinue |
  Where-Object {
    $_.FullName -notmatch '\\\\(\\.obsidian|\\.stversions|\\.trash|Brand-Obsidian_ARCHIVED_2026-07-23)\\\\'
  } |
  Sort-Object LastWriteTime -Descending

$allMatches = New-Object System.Collections.Generic.List[object]
$anyMatches = New-Object System.Collections.Generic.List[object]
$wantsIdeas = $rawQuery -match 'idea|иде[яиюй]'

foreach ($file in $files) {
  $rel = $file.FullName.Substring($vaultRoot.Length).TrimStart('\\').Replace('\\', '/')
  try {
    $text = [System.IO.File]::ReadAllText($file.FullName, [System.Text.Encoding]::UTF8)
  } catch {
    continue
  }
  $haystack = "$rel\`n$text"
  $matchedCount = 0
  $pathHits = 0
  $firstSnippet = ''
  foreach ($tok in $tokens) {
    $inPath = $rel.IndexOf($tok, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    $inText = $text.IndexOf($tok, [System.StringComparison]::OrdinalIgnoreCase)
    if ($inPath -or $inText -ge 0) {
      $matchedCount++
      if ($inPath) { $pathHits++ }
      if (-not $firstSnippet -and $inText -ge 0) {
        $start = [Math]::Max(0, $inText - 60)
        $len = [Math]::Min(180, $text.Length - $start)
        $firstSnippet = ($text.Substring($start, $len) -replace '[\\r\\n\\t]+', ' ').Trim()
      }
    }
  }
  if ($matchedCount -eq 0) { continue }
  $isIdea = (-not $wantsIdeas) -and $rel.StartsWith('wiki/ideas/', [System.StringComparison]::OrdinalIgnoreCase)
  $rank = ($matchedCount * 10) + ($pathHits * 6) - $(if ($isIdea) { 12 } else { 0 })
  $item = [PSCustomObject]@{
    Path = $rel
    Updated = $file.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
    Ticks = $file.LastWriteTimeUtc.Ticks
    Rank = $rank
    Snippet = $firstSnippet
  }
  if ($matchedCount -eq $tokens.Count -and -not $isIdea) {
    $allMatches.Add($item)
  } else {
    $anyMatches.Add($item)
  }
}

$pool = if ($allMatches.Count -gt 0) { $allMatches } else { $anyMatches }
$results = $pool | Sort-Object @{Expression='Rank';Descending=$true}, @{Expression='Ticks';Descending=$true} | Select-Object -First $limit
if ($results.Count -eq 0) {
  Write-Output "Ничего не найдено по запросу: $rawQuery"
  exit 0
}
foreach ($r in $results) {
  $snip = if ($r.Snippet) { " — $($r.Snippet)" } else { '' }
  Write-Output "$($r.Updated) | $($r.Path)$snip"
}
`;

  const res = await runWindowsPowerShell(psScript, context, 25);
  return formatProcessResult(res);
}

async function runObsidianRead(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const relPath = typeof args.path === 'string' ? args.path.trim().replace(/^[/\\]+/, '') : '';
  if (!relPath) {
    return { content: 'Ошибка: передай параметр path.', isError: true };
  }
  const startLine = clampInt(args.start_line, 1, 1, 50_000);
  const endLine = clampInt(args.end_line, startLine + 199, startLine, startLine + 400);
  const vaultRoot = context.winObsidianRoot || process.env.LOCAL_LLM_WIN_OBSIDIAN_ROOT || DEFAULT_WIN_OBSIDIAN_ROOT;

  const psScript = `
$vaultRoot = [System.IO.Path]::GetFullPath(${psSingleQuote(vaultRoot)})
$target = [System.IO.Path]::GetFullPath((Join-Path $vaultRoot ${psSingleQuote(relPath)}))
if (-not $target.StartsWith($vaultRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Error "Доступ запрещён: путь выходит за пределы Obsidian-вольта."
  exit 1
}
if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
  Write-Error "Заметка не найдена: ${relPath.replace(/"/g, '')}"
  exit 1
}
$lines = [System.IO.File]::ReadAllLines($target, [System.Text.Encoding]::UTF8)
$total = $lines.Length
$s = [Math]::Min(${startLine}, [Math]::Max(1, $total))
$e = [Math]::Min(${endLine}, $total)
Write-Output ("FILE: " + ${psSingleQuote(relPath)} + " (строки $s-$e из $total)")
for ($i = $s; $i -le $e; $i++) {
  Write-Output ("\${i}: " + $lines[$i - 1])
}
`;

  const res = await runWindowsPowerShell(psScript, context, 20);
  return formatProcessResult(res);
}

async function runWindowsExec(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) {
    return { content: 'Ошибка: передай непустой параметр command.', isError: true };
  }
  const cwd = typeof args.cwd === 'string' && args.cwd.trim()
    ? args.cwd.trim()
    : (context.winWorkDir || DEFAULT_WIN_WORK_DIR);
  const timeoutSec = clampInt(args.timeout_sec, DEFAULT_TIMEOUT_SEC, 5, MAX_TIMEOUT_SEC);

  const psScript = `
$targetDir = ${psSingleQuote(cwd)}
if (Test-Path -LiteralPath $targetDir) {
  Set-Location -LiteralPath $targetDir
}
${command}
`;

  const res = await runWindowsPowerShell(psScript, context, timeoutSec);
  return formatProcessResult(res);
}

async function runWindowsReadFile(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const filePath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!filePath) {
    return { content: 'Ошибка: передай параметр path.', isError: true };
  }
  const startLine = clampInt(args.start_line, 1, 1, 100_000);
  const endLine = clampInt(args.end_line, startLine + 249, startLine, startLine + 500);

  const psScript = `
$p = ${psSingleQuote(filePath)}
if (-not (Test-Path -LiteralPath $p -PathType Leaf)) {
  Write-Error "Файл не найден на Windows: $p"
  exit 1
}
$lines = [System.IO.File]::ReadAllLines($p, [System.Text.Encoding]::UTF8)
$total = $lines.Length
$s = [Math]::Min(${startLine}, [Math]::Max(1, $total))
$e = [Math]::Min(${endLine}, $total)
Write-Output ("FILE: $p (строки $s-$e из $total)")
for ($i = $s; $i -le $e; $i++) {
  Write-Output ("\${i}: " + $lines[$i - 1])
}
`;

  const res = await runWindowsPowerShell(psScript, context, 20);
  return formatProcessResult(res);
}

async function runWindowsWriteFile(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const filePath = typeof args.path === 'string' ? args.path.trim() : '';
  const content = typeof args.content === 'string' ? args.content : null;
  if (!filePath || content === null) {
    return { content: 'Ошибка: передай параметры path и content.', isError: true };
  }
  const blocked = isForbiddenWindowsWritePath(filePath);
  if (blocked) {
    return { content: blocked, isError: true };
  }

  const contentB64 = Buffer.from(content, 'utf8').toString('base64');
  const useBom = filePath.toLowerCase().endsWith('.ps1');
  const psScript = `
$p = ${psSingleQuote(filePath)}
$dir = [System.IO.Path]::GetDirectoryName($p)
if ($dir -and -not (Test-Path -LiteralPath $dir)) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
}
$bytes = [System.Convert]::FromBase64String(${psSingleQuote(contentB64)})
${useBom ? '$bom = [byte[]](0xEF,0xBB,0xBF); $out = New-Object byte[] ($bom.Length + $bytes.Length); [Buffer]::BlockCopy($bom,0,$out,0,$bom.Length); [Buffer]::BlockCopy($bytes,0,$out,$bom.Length,$bytes.Length); [System.IO.File]::WriteAllBytes($p, $out)' : '[System.IO.File]::WriteAllBytes($p, $bytes)'}
$info = Get-Item -LiteralPath $p
Write-Output ("Записано на Windows: " + $info.FullName + " (" + $info.Length + " байт)")
`;

  const res = await runWindowsPowerShell(psScript, context, 20);
  return formatProcessResult(res);
}

async function runMacReadFile(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) {
    return { content: 'Ошибка: передай параметр path.', isError: true };
  }
  const target = resolveMacPath(rawPath, context.cwd);
  const base = path.basename(target).toLowerCase();
  if (base.startsWith('.secrets') || target.toLowerCase().includes('/.secrets.d/')) {
    return { content: 'Чтение файлов секретов (.secrets*) запрещено для локальной модели.', isError: true };
  }
  let raw: string;
  try {
    raw = await fs.readFile(target, 'utf8');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { content: `Не удалось прочитать файл на Mac (${target}): ${msg}`, isError: true };
  }
  const lines = raw.split(/\r?\n/);
  const total = lines.length;
  const startLine = clampInt(args.start_line, 1, 1, Math.max(1, total));
  const endLine = clampInt(args.end_line, startLine + 249, startLine, Math.min(total, startLine + 500));
  const out = [`FILE: ${target} (строки ${startLine}-${endLine} из ${total})`];
  for (let i = startLine; i <= endLine; i += 1) {
    out.push(`${i}: ${lines[i - 1] ?? ''}`);
  }
  return { content: truncateToolOutput(out.join('\n')), isError: false };
}

async function runMacEditFile(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  const targetStr = typeof args.target === 'string' ? args.target : '';
  const replacement = typeof args.replacement === 'string' ? args.replacement : null;
  if (!rawPath || !targetStr || replacement === null) {
    return { content: 'Ошибка: передай непустые path, target и replacement.', isError: true };
  }
  const blocked = isForbiddenMacWritePath(rawPath, context.cwd);
  if (blocked) {
    return { content: blocked, isError: true };
  }
  const resolved = resolveMacPath(rawPath, context.cwd);
  let original: string;
  try {
    original = await fs.readFile(resolved, 'utf8');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { content: `Не удалось прочитать файл на Mac (${resolved}): ${msg}`, isError: true };
  }
  const firstIdx = original.indexOf(targetStr);
  if (firstIdx === -1) {
    return {
      content: `Фрагмент target не найден в ${resolved}. Прочитай файл через mac_read_file и передай точный текст.`,
      isError: true,
    };
  }
  if (original.indexOf(targetStr, firstIdx + 1) !== -1) {
    return {
      content: `Фрагмент target встречается в ${resolved} больше одного раза. Добавь 1–2 соседние строки для уникальности.`,
      isError: true,
    };
  }
  const updated = original.slice(0, firstIdx) + replacement + original.slice(firstIdx + targetStr.length);
  await fs.writeFile(resolved, updated, 'utf8');
  return {
    content: `Отредактирован файл на Mac: ${resolved} (${Buffer.byteLength(updated, 'utf8')} байт).`,
    isError: false,
  };
}

async function runMacWriteFile(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  const content = typeof args.content === 'string' ? args.content : null;
  if (!rawPath || content === null) {
    return { content: 'Ошибка: передай параметры path и content.', isError: true };
  }
  const blocked = isForbiddenMacWritePath(rawPath, context.cwd);
  if (blocked) {
    return { content: blocked, isError: true };
  }
  const resolved = resolveMacPath(rawPath, context.cwd);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, 'utf8');
  return {
    content: `Записан файл на Mac: ${resolved} (${Buffer.byteLength(content, 'utf8')} байт).`,
    isError: false,
  };
}

async function runMacExec(
  args: Record<string, unknown>,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) {
    return { content: 'Ошибка: передай непустой параметр command.', isError: true };
  }
  const blocked = isForbiddenMacCommand(command);
  if (blocked) {
    return { content: blocked, isError: true };
  }
  const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : context.cwd;
  const timeoutSec = clampInt(args.timeout_sec, DEFAULT_TIMEOUT_SEC, 5, MAX_TIMEOUT_SEC);
  const runner = context.runProcess ?? defaultProcessRunner;

  const res = await runner('/bin/zsh', ['-lc', command], {
    cwd,
    timeoutMs: timeoutSec * 1000,
    signal: context.signal,
  });
  return formatProcessResult(res);
}

export async function executeLocalAgentTool(
  toolName: string,
  rawArgs: unknown,
  context: LocalToolExecutionContext,
): Promise<LocalToolExecutionResult> {
  const args: Record<string, unknown> =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  try {
    switch (toolName) {
      case 'obsidian_search':
        return await runObsidianSearch(args, context);
      case 'obsidian_read':
        return await runObsidianRead(args, context);
      case 'windows_exec':
        return await runWindowsExec(args, context);
      case 'windows_read_file':
        return await runWindowsReadFile(args, context);
      case 'windows_write_file':
        return await runWindowsWriteFile(args, context);
      case 'mac_read_file':
        return await runMacReadFile(args, context);
      case 'mac_edit_file':
        return await runMacEditFile(args, context);
      case 'mac_write_file':
        return await runMacWriteFile(args, context);
      case 'mac_exec':
        return await runMacExec(args, context);
      default:
        return {
          content: `Неизвестный инструмент: ${toolName}. Доступные: obsidian_search, obsidian_read, windows_exec, windows_read_file, windows_write_file, mac_read_file, mac_edit_file, mac_write_file, mac_exec.`,
          isError: true,
        };
    }
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || context.signal?.aborted)) {
      throw error;
    }
    const msg = error instanceof Error ? error.message : String(error);
    return {
      content: `Ошибка выполнения ${toolName}: ${msg}`,
      isError: true,
    };
  }
}

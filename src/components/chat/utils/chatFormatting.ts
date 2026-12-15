const CODE_SPAN_PATTERN = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;

function decodeHtmlEntitiesRaw(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function decodeHtmlEntities(text: string) {
  if (!text || !text.includes('&')) return text;
  // Preserve literal HTML entities inside fenced and inline code.
  return text
    .split(CODE_SPAN_PATTERN)
    .map((segment, index) => (index % 2 === 1 ? segment : decodeHtmlEntitiesRaw(segment)))
    .join('');
}

export function normalizeInlineCodeFences(text: string) {
  if (!text || typeof text !== 'string' || !text.includes('```')) return text;
  try {
    const lines = text.split('\n');
    let openFence: { char: string; length: number } | null = null;
    const out: string[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (openFence) {
        out.push(line);
        const closeMatch = /^(`{3,}|~{3,})[ \t]*$/.exec(trimmed);
        if (closeMatch && closeMatch[1][0] === openFence.char && closeMatch[1].length >= openFence.length) {
          openFence = null;
        }
        continue;
      }

      // Opening line of a multi-line fenced block (must not close on the same line).
      const openMatch = /^(`{3,}|~{3,})([^`~]*)$/.exec(trimmed);
      if (openMatch && !trimmed.endsWith(openMatch[1])) {
        openFence = { char: openMatch[1][0], length: openMatch[1].length };
        out.push(line);
        continue;
      }
      // Bare fence opener like ``` or ~~~
      const bareOpen = /^(`{3,}|~{3,})$/.exec(trimmed);
      if (bareOpen) {
        openFence = { char: bareOpen[1][0], length: bareOpen[1].length };
        out.push(line);
        continue;
      }

      out.push(line.replace(/```[ \t]*([^\n\r`]+?)[ \t]*```/g, '`$1`'));
    }

    return out.join('\n');
  } catch {
    return text;
  }
}

export function unescapeWithMathProtection(text: string) {
  if (!text || typeof text !== 'string') return text;
  if (!/\\[ntr]/.test(text)) return text;

  // Properly JSON-decoded multiline messages already contain real newlines.
  // Any literal `\n`, `\t`, `\r` inside them belongs to code, regexes, or
  // Windows paths (e.g. `C:\Users\...\ruslan-bot-voices`, `\tiktok_archive.py`)
  // and must never be turned into control characters.
  if (/[\r\n]/.test(text)) return text;

  const protectedBlocks: string[] = [];
  const placeholderPrefix = '__PROTECTED_BLOCK_';
  const placeholderSuffix = '__';
  const protect = (match: string) => {
    const index = protectedBlocks.length;
    protectedBlocks.push(match);
    return `${placeholderPrefix}${index}${placeholderSuffix}`;
  };

  // Protect code spans, math blocks, and Windows/UNC paths even in single-line strings.
  let processedText = text.replace(
    /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+?\$|(?:[A-Za-z]:\\|\\\\)[^\s"'`<>|]+/g,
    protect,
  );

  processedText = processedText.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r');

  processedText = processedText.replace(
    new RegExp(`${placeholderPrefix}(\\d+)${placeholderSuffix}`, 'g'),
    (_match, index) => protectedBlocks[parseInt(index, 10)],
  );

  return processedText;
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function formatUsageLimitText(text: string) {
  try {
    if (typeof text !== 'string') return text;
    return text.replace(/Claude AI usage limit reached\|(\d{10,13})/g, (match, ts) => {
      let timestampMs = parseInt(ts, 10);
      if (!Number.isFinite(timestampMs)) return match;
      if (timestampMs < 1e12) timestampMs *= 1000;
      const reset = new Date(timestampMs);

      const timeStr = new Intl.DateTimeFormat(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(reset);

      const offsetMinutesLocal = -reset.getTimezoneOffset();
      const sign = offsetMinutesLocal >= 0 ? '+' : '-';
      const abs = Math.abs(offsetMinutesLocal);
      const offH = Math.floor(abs / 60);
      const offM = abs % 60;
      const gmt = `GMT${sign}${offH}${offM ? ':' + String(offM).padStart(2, '0') : ''}`;
      const tzId = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      const cityRaw = tzId.split('/').pop() || '';
      const city = cityRaw
        .replace(/_/g, ' ')
        .toLowerCase()
        .replace(/\b\w/g, (char) => char.toUpperCase());
      const tzHuman = city ? `${gmt} (${city})` : gmt;

      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const dateReadable = `${reset.getDate()} ${months[reset.getMonth()]} ${reset.getFullYear()}`;

      return `Claude usage limit reached. Your limit will reset at **${timeStr} ${tzHuman}** - ${dateReadable}`;
    });
  } catch {
    return text;
  }
}

const DISPLAY_ATTACHMENT_TAG_PATTERN = /\s*<(images_input|attached_files)>[\s\S]*?<\/\1>\s*/gi;

/**
 * Drops the gateway's attachment-reference blocks from text shown in a user
 * bubble. The model still sees the tag in the prompt; this is display-only,
 * so a leak from any provider history parser cannot paint the machinery.
 */
export function stripAttachmentDisplayTags(text: string): string {
  if (typeof text !== 'string' || text.length === 0) {
    return text;
  }
  if (!text.includes('<images_input>') && !text.includes('<attached_files>')) {
    return text;
  }
  return text.replace(DISPLAY_ATTACHMENT_TAG_PATTERN, '\n').trim();
}

/**
 * Grok CLI 1.0.13+ (and our Stop-hook follow-up) injects a fake user turn so
 * the model keeps working. The chat must never paint it as if Dima typed it.
 */
export function isStopHookFeedbackText(text: string): boolean {
  const trimmed = (text || '').trim();
  return /^Stop hook feedback:/i.test(trimmed)
    || /^This is an automatic follow-up from a session Stop hook/i.test(trimmed);
}

/** Display-only: keep provider provenance on disk, outside the chat/copy/TTS. */
export function stripMemoryCitations(text: string): string {
  const opening = '<oai-mem-citation>';
  // Protect literal examples in fenced and inline code. An open citation hides
  // everything until its close (or stream end), so metadata never flashes.
  return text.replace(
    /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|<oai-mem-citation>[\s\S]*?(?:<\/oai-mem-citation>|$)|<oai-[a-z-]*>?$/gi,
    (match, code: string | undefined) => {
      if (code) return code;
      return match.toLowerCase().startsWith(opening) || opening.startsWith(match.toLowerCase()) ? '' : match;
    },
  ).trimEnd();
}

/** Keep the assistant's signature last; literal examples in code are untouched. */
export function normalizeAssistantSignature(text: string, timestamp?: string | number | Date, replyNumber?: number): string {
  let signature = '';
  const body = text.replace(
    /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|🕐\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+МСК\s*·\s*✉️?\s*#\d+/gu,
    (match, code: string | undefined) => {
      if (code) return code;
      signature = match;
      return '';
    },
  );
  const date = timestamp === undefined ? null : new Date(timestamp);
  if (!signature && date && Number.isFinite(date.getTime()) && Number.isInteger(replyNumber) && replyNumber! > 0) {
    signature = `🕐 2000-01-01 00:00 МСК · ✉️ #${replyNumber}`;
  }
  if (signature && date && Number.isFinite(date.getTime())) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
    signature = signature.replace(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/,
      `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`);
  }
  if (signature && Number.isInteger(replyNumber) && replyNumber! > 0) {
    signature = signature.replace(/#\d+$/, `#${replyNumber}`);
  }
  return signature ? `${body.trim()}\n\n${signature}` : text;
}

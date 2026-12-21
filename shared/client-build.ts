/**
 * Extracts the hashed Vite entry bundle name (e.g. `index-DIMbzHHW.js`) from a
 * script `src` attribute or HTML document. Used by both the server (`/health`)
 * and the browser (update detector) so both sides always compare the same ID.
 */

const ENTRY_SRC_RE = /(?:^|\/)assets\/(index-[^/?#"'\s]+\.js)(?:[?#].*)?$/i;
const SCRIPT_TAG_RE = /<script\b([^>]*)>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/i;

export function extractClientBuildIdFromSrc(src: string | null | undefined): string | null {
  if (typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed) return null;
  const match = ENTRY_SRC_RE.exec(trimmed);
  return match?.[1] ?? null;
}

export function extractClientBuildIdFromHtml(html: string | null | undefined): string | null {
  if (typeof html !== 'string' || !html) return null;
  SCRIPT_TAG_RE.lastIndex = 0;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = SCRIPT_TAG_RE.exec(html)) !== null) {
    const attrs = tagMatch[1] ?? '';
    const srcMatch = SRC_ATTR_RE.exec(attrs);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    const buildId = extractClientBuildIdFromSrc(rawSrc);
    if (buildId) return buildId;
  }
  return null;
}

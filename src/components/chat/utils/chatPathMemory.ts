// Память путей внутри одного чата.
//
// Агент сначала называет файл полностью (`/Users/…/voice-messages/ru.ogg`), а
// дальше по тексту — коротко (`ru.ogg`). Короткое имя сервер ищет перебором
// папок с лимитом по времени, и в большом дереве (домашняя папка, весь
// `Antigravity Project`) не успевает: Дима получал «Файл не найден» с путём
// внутри текущего проекта (20.11). Человек при этом имеет в виду ровно тот файл,
// который в этом же чате уже звучал полностью, — его и подставляем.
//
// Запоминаем при отрисовке ссылки, подставляем при клике. Область — чат
// (id из адреса), чтобы одноимённый файл из другого чата не подменил нужный.

import { cleanFileReference, decodeFileHref, looksLikePath } from './filePathDetection';

const SEPARATOR = /[\\/]/;
// Только пути «от корня»: относительный `docs/ru.ogg` сам по себе неоднозначен.
const ANCHORED = /^(\/|~[\\/]|[A-Za-z]:[\\/])/;

const memory = new Map<string, Map<string, string>>();

const baseName = (value: string): string => {
  const parts = value.replace(/[\\/]+$/, '').split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').toLowerCase();
};

const scopeKey = (scope: string | null | undefined): string => scope || 'global';

/** Запомнить полный путь, упомянутый в чате `scope`. Позднее упоминание побеждает. */
export function rememberChatPath(scope: string | null | undefined, filePath: string): void {
  const value = cleanFileReference(filePath);
  if (!ANCHORED.test(value) || /[\\/]$/.test(value)) return;
  const name = baseName(value);
  if (!name) return;
  const key = scopeKey(scope);
  let paths = memory.get(key);
  if (!paths) {
    paths = new Map();
    memory.set(key, paths);
  }
  paths.set(name, value);
}

/**
 * Предварительно собирает все полные пути из markdown-ответа ДО рендера:
 * блок «Ссылки и файлы» обычно идёт в конце сообщения, а короткие имена
 * (`01_preview.mp4`) — в начале.
 */
export function rememberPathsFromMarkdown(scope: string | null | undefined, markdown: string): void {
  if (!markdown || typeof markdown !== 'string') return;
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
  for (const match of withoutFences.matchAll(/(!?)\[[^\]\n]*\]\((?:<([^>\n]+)>|((?:[^()\n]|\([^()\n]*\))+))\)/g)) {
    if (match[1]) continue;
    const rawHref = (match[2] ?? match[3] ?? '').trim();
    if (!rawHref || /^(?:https?:|mailto:|tel:|data:|#)/i.test(rawHref)) continue;
    const decoded = decodeFileHref(rawHref);
    if (looksLikePath(rawHref) || looksLikePath(decoded)) rememberChatPath(scope, decoded);
  }
  for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) {
    const code = match[1]?.trim() ?? '';
    if (code && looksLikePath(code)) rememberChatPath(scope, code);
  }
}

/**
 * Полный путь для голого имени файла, если такой файл уже звучал в этом чате.
 * Путь с папками и незнакомое имя возвращаются как есть.
 */
export function expandChatPath(scope: string | null | undefined, filePath: string): string {
  const value = filePath.trim();
  if (!value || SEPARATOR.test(value)) return filePath;
  return memory.get(scopeKey(scope))?.get(value.toLowerCase()) ?? filePath;
}

/** Только для тестов. */
export function resetChatPathMemory(): void {
  memory.clear();
}

// Распознавание путей в сообщениях чата.
//
// Модель постоянно упоминает файлы прозой и в бэктиках, и это единственный способ
// добраться до файла, не переписывая его имя руками в поиск. Раньше правило было
// «путь — это строка без пробелов с расширением», и оно отсекало ровно те пути,
// которые встречаются чаще всего: `/home/agents/Antigravity Project/claude agent/…`.
// Пробелы здесь — норма, а не признак того, что перед нами команда.
//
// Отличать путь от команды приходится по другим приметам: флаги (`-f`, `--force`),
// кавычки, шелл-мусор и первое слово-команда. Всё, что похоже на shell, — не путь.

import { stripFileLineSuffix, unwrapFileUri } from '../../../../shared/file-open';

/** Первое слово этих команд означает, что дальше идут аргументы, а не путь. */
const COMMAND_WORDS = new Set([
  'cd', 'ls', 'cat', 'cp', 'mv', 'rm', 'mkdir', 'touch', 'chmod', 'chown', 'ln',
  'head', 'tail', 'grep', 'rg', 'find', 'sed', 'awk', 'echo', 'less', 'more', 'diff',
  'npm', 'npx', 'pnpm', 'yarn', 'node', 'tsx', 'python', 'python3', 'pip', 'uv', 'go',
  'git', 'docker', 'ssh', 'scp', 'rsync', 'curl', 'wget', 'tar', 'zip', 'unzip',
  'sudo', 'systemctl', 'journalctl', 'service', 'pkill', 'kill', 'ps', 'nohup', 'setsid',
  'bash', 'sh', 'zsh', 'source', 'export', 'env', 'set', 'cmd', 'powershell',
  'codex', 'vim', 'nano',
  // `claude` сюда не попадает намеренно: это имя рабочей папки («claude agent»),
  // а команда `claude …` и так отсеивается флагом или отсутствием расширения.
]);

// Шелл-пунктуация: конвейер, подстановка, маска, перенаправление, кавычки.
// Круглые скобки сюда НЕ входят: в вольте полно заметок вида
// «Возврат в море матросом — разведка (2026-07-30).md», и они тоже файлы.
// Подстановку `$(...)` ловит `$` из этого же набора.
const SHELL_NOISE = /[`|*?<>$"'{}[\]]|&&|\|\||;\s/;

/** Флаг вида `-f` или `--force` — верный признак команды, а не пути. */
const FLAG_TOKEN = /(^|\s)--?[A-Za-z]/;

const PROTOCOL = /^(https?:|ftp:|mailto:|tel:|data:|javascript:|file:(?!\/\/)|www\.)/i;

// Домен неотличим от файла по одному только «расширению»: `shina-kz.top` и
// `notes.md` устроены одинаково. Разводим по зоне: она должна быть из списка
// известных зон и при этом не совпадать с ходовым расширением файла.
// Раньше список был коротким, `.top` в него не попал — и адрес сайта открывал
// окно «Файл не найден» вместо самого сайта.
const WEB_ZONES = new Set([
  'com', 'ru', 'org', 'net', 'io', 'dev', 'app', 'ai', 'me', 'online', 'shop', 'site',
  'xyz', 'pro', 'info', 'biz', 'su', 'kz', 'by', 'ua', 'uk', 'de', 'fr', 'tv', 'co',
  'top', 'store', 'cloud', 'tech', 'space', 'website', 'live', 'life', 'world', 'today',
  'news', 'blog', 'club', 'fun', 'link', 'click', 'page', 'studio', 'agency', 'digital',
  'team', 'work', 'tools', 'host', 'press', 'media', 'group', 'center', 'email', 'network',
  'systems', 'solutions', 'services', 'software', 'design', 'art', 'one', 'vip', 'bot',
  'chat', 'games', 'market', 'moscow', 'us', 'eu', 'nl', 'fi', 'ee', 'lv', 'lt',
  'cz', 'kg', 'uz', 'ge', 'az', 'tj', 'jp', 'cn', 'ch', 'at', 'se', 'no',
  'dk', 'es', 'it', 'ca', 'au', 'br', 'tr', 'il', 'gg', 'ly', 'to', 'ws',
  // Намеренно нет `cc`, `pl`, `in`, `am`, `pt`: это ещё и расширения файлов
  // (C++, Perl, `Makefile.in`, модели PyTorch) — такие имена остаются путями.
]);

const HOST = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,24}))(:\d{2,5})?$/i;

/** Путь начинается «от корня»: `/`, `~/`, `./`, `../` или `C:\`. */
const ANCHORED = /^(\/|~$|~[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/])/;

const SEPARATOR = /[\\/]/;

/** Расширение из латиницы: отсекает версии (`2.1.218`) и сокращения. */
const EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;

const MAX_LENGTH = 240;

/**
 * Адрес сайта, если строка — ссылка в интернет, а не путь.
 *
 * Понимает и полный адрес (`https://shina-kz.top/x`), и голый домен
 * (`shina-kz.top`, `cdn.sky-flame.online/img`) — для него дописывает `https://`.
 * Возвращает `null`, если это не адрес сайта.
 */
export function webAddressFor(value: string | undefined | null): string | null {
  if (!value) return null;
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > 2048 || /\s/.test(cleaned)) return null;

  if (/^https?:\/\/\S+$/i.test(cleaned)) return cleaned;
  if (/^www\.\S+\.\S+$/i.test(cleaned)) return `https://${cleaned}`;

  const host = cleaned.split(/[/?#]/)[0];
  const match = HOST.exec(host);
  if (!match) return null;
  if (!WEB_ZONES.has(match[2].toLowerCase())) return null;
  // Папки проектов часто названы доменами (`sharmax.com/index.html`). Без
  // протокола адрес, который кончается именем файла, считаем путём: в этом чате
  // агент говорит о файлах чаще, чем о страницах сайтов.
  const rest = cleaned.slice(host.length);
  if (/^\/./.test(rest) && EXTENSION.test(rest.split(/[?#]/)[0].replace(/\/+$/, ''))) return null;
  return `https://${cleaned}`;
}

/** Decode a Markdown URL once, at the href-to-filesystem boundary only, and unwrap `file://`.
 * Raw code/text paths must never pass through `decodeURIComponent`: %20 can be a filename.
 */
export function decodeFileHref(href: string): string {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    decoded = href;
  }
  return unwrapFileUri(decoded, { decode: false });
}

/** Убирает хвост `:строка` / `:строка:колонка` или `#L10-L20` (`src/foo.ts:130`, `notes.md#L10-L20`). */
export const stripLineSuffix = (value: string): string => stripFileLineSuffix(value);

/** Приводит `file://`-ссылку или обычный путь к чистому пути без номера строки. */
export const cleanFileReference = (value: string, options?: { decode?: boolean }): string =>
  stripFileLineSuffix(unwrapFileUri(value.trim(), options));

/**
 * Похоже ли это на путь к файлу или папке.
 *
 * Осознанно пропускает пробелы: у Димы каждый второй путь — `Antigravity Project`.
 * Существует ли файл на самом деле, решает сервер при клике; здесь только вопрос
 * «это вообще путь или кусок команды».
 */
export function looksLikePath(value: string | undefined | null): value is string {
  if (!value) return false;
  const rawTrimmed = value.trim();
  const isFileUri = /^file:\/\//i.test(rawTrimmed);
  if (/^file:\/\/(?:localhost)?\/?$/i.test(rawTrimmed)) return false;

  const cleaned = cleanFileReference(rawTrimmed);
  if (!cleaned || cleaned === '#' || cleaned.length > MAX_LENGTH) return false;
  if (/[\n\r]/.test(cleaned)) return false;
  if (PROTOCOL.test(cleaned)) return false;
  if (SHELL_NOISE.test(cleaned)) return false;

  const hasSpace = /\s/.test(cleaned);
  const anchored = ANCHORED.test(cleaned);
  const hasSeparator = SEPARATOR.test(cleaned);
  // Расширение ищем в конце имени, а не после слэша папки.
  const withoutTrailingSlash = cleaned.replace(/[\\/]+$/, '');
  const hasExtension = EXTENSION.test(withoutTrailingSlash);
  const endsWithSlash = /[\\/]$/.test(cleaned);

  if (hasSpace) {
    // Команда с аргументами: `npm run build`, `cd /opt`, `tail -f x.log`.
    if (FLAG_TOKEN.test(cleaned)) return false;
    const firstWord = cleaned.split(/\s+/)[0].toLowerCase();
    if (COMMAND_WORDS.has(firstWord)) return false;
    // Со пробелами опора только одна — путь обязан кончаться именем файла или
    // слэшем папки (кроме явной `file://`-ссылки на каталог вроде
    // `file:///Volumes/Архив%20Mac/.../kazdrive`). Без этого в ссылки уезжает
    // проза: кусок текста, начатый со слэша, формально «начинается от корня»
    // и раньше проходил (проверено на реальной истории чатов).
    if (!hasExtension && !endsWithSlash && !(isFileUri && anchored && hasSeparator)) return false;
  }

  if (!anchored && webAddressFor(cleaned)) return false;

  if (anchored && hasSeparator) return true;
  if (endsWithSlash && hasSeparator) return true;
  if (hasSeparator && hasExtension) return true;
  // Голое имя файла в бэктиках (`README.md`) — тоже ссылка, но только без пробелов.
  return hasExtension && !hasSpace;
}

/** Подсказка для иконки: путь выглядит папкой (кончается слэшем или без расширения). */
export function looksLikeDirectory(value: string): boolean {
  const cleaned = cleanFileReference(value);
  if (/[\\/]$/.test(cleaned)) return true;
  return !EXTENSION.test(cleaned);
}

/**
 * Оборачивает адреса markdown-ссылок с пробелами в угловые скобки.
 *
 * По стандарту `[текст](/home/agents/Antigravity Project/f.md)` — не ссылка вовсе:
 * пробел обрывает адрес, и разметка отдаёт это простым текстом. Кликать нечего.
 * Форма `[текст](</home/… f.md>)` стандартом разрешена, поэтому достаточно
 * дописать скобки до разбора — дальше ссылка живёт как обычная.
 *
 * Код не трогаем: внутри бэктиков `<>` остались бы видны как мусор.
 */
export function bracketSpacedLinkTargets(markdown: string): string {
  if (!markdown || typeof markdown !== 'string' || !markdown.includes('](')) return markdown;

  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]*`)/g);

  return segments
    .map((segment, index) => {
      // Нечётные куски — это код (разделитель регулярки), они идут как есть.
      if (index % 2 === 1) return segment;

      return segment.replace(
        /(!?)\[([^\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g,
        (match, bang: string, text: string, target: string) => {
          if (bang) return match;
          const trimmed = target.trim();
          if (!trimmed || trimmed.startsWith('<') || !/\s/.test(trimmed)) return match;
          if (PROTOCOL.test(trimmed)) return match;
          if (!looksLikePath(trimmed)) return match;
          return `[${text}](<${trimmed}>)`;
        },
      );
    })
    .join('');
}

/**
 * Короткая подпись для пути: только имя файла с расширением.
 *
 * Дима читает чат с телефона и с проектора, а пути у него длиной в строку:
 * `/home/agents/Antigravity Project/Dimasik-Obsidian/Dimasik/wiki/concepts/x.md`.
 * Такая ссылка переносится на две строки и съедает ответ. Кликают по ней всё
 * равно, а не переписывают руками, поэтому показываем `x.md`, а полный путь
 * оставляем в подсказке при наведении (`title`) — скопировать по-прежнему можно.
 *
 * Короткие пути (`src/foo.ts`) не трогаем: прятать там нечего, а папка помогает
 * различить одноимённые файлы.
 */
const SHORTEN_THRESHOLD = 34;

export function shortenPathLabel(value: string): string {
  const cleaned = unwrapFileUri(value.trim());
  if (!cleaned || !SEPARATOR.test(cleaned)) return cleaned;
  if (cleaned.length <= SHORTEN_THRESHOLD) return cleaned;

  // Хвост `:120` или `#L10-L20` (номер строки) сохраняем: по нему видно, о каком месте речь.
  const lineSuffix = cleaned.match(/(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)$/i)?.[0] ?? '';
  const withoutSuffix = cleaned.slice(0, cleaned.length - lineSuffix.length);

  const endsWithSlash = /[\\/]$/.test(withoutSuffix);
  const segments = withoutSuffix.split(/[\\/]+/).filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return cleaned;

  return `${last}${endsWithSlash ? '/' : ''}${lineSuffix}`;
}

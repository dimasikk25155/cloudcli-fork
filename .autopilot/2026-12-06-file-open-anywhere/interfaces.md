# Границы и правила проекта

Читать первым. Разведка кода — `notes.md` (рядом). Спецификация — `spec.md`.

## Правила проекта

- Стек: Node 24, TypeScript, Express + SQLite (сервер), React + Vite (клиент); зависимости уже стоят (`node_modules` в рабочей копии), новых не ставить — нужна новая библиотека → вернуть `BLOCKED`.
- Одна проверка таска: `npm run typecheck` + выборочные тесты своих файлов (команда ниже) + `npx eslint <свои файлы>`; полный `npm test` — один раз в конце таска.

- Рабочая копия — `/Users/dimasik/Antigravity Project/claude agent/neo3-file-open` (ветка `feat/neo3-file-open`). **`cloudcli-fork/` не трогать**, сборку `npm run build`, рестарт, установку зависимостей в боевой папке — не делать.
- Тесты по одному — только с временными `HOME` и `DATABASE_PATH`: `T=$(mktemp -d); HOME=$T DATABASE_PATH=$T/auth.db node_modules/.bin/tsx --tsconfig server/tsconfig.json --test --test-timeout=30000 <файлы>`. Полный прогон — `TMPDIR="$(node -p 'require("node:fs").realpathSync(require("node:os").tmpdir())')" npm test`.
- Проверка типов — `npm run typecheck`. Клиент вхолостую — `node_modules/.bin/vite build --outDir "$(mktemp -d /tmp/neo3-client-check.XXXXXX)"`.
- Новый файл в `server/shared/` — регистрировать в `boundaries` (`eslint.config.js`), иначе pre-commit валит. Проверку ослаблять нельзя.
- Доступ — только `server/shared/project-access.ts` (`isAdminUser`, `canAccessProject`); своих проверок не писать.
- Рендер-тесты компонентов — `*.test.ts` (не `.tsx`, они не в `npm test`); в файле компонента нужен `import React`; env читать `import.meta.env?.`; `useAuth` брать из `auth/context/AuthContext`.
- Цвета — только токены темы (никаких hex в компонентах); размытие — только классы `.glass-*`; `backdrop-filter` в компонентах не писать (`DESIGN.md`).
- Ни одна сетевая операция в тестах не ходит наружу: `ssh` и файловая система подменяются фабриками.
- Агенты Neo3 ходят через прокси; локальные проверки — `curl --noproxy '*'`.

### Договорились (из прошлых сборок, дословно, касается этой)
- «Прод и рестарт — только с согласия Димы; строить в отдельном worktree, `cloudcli-fork/` не трогать.»
- «Браузер агентов — только Safari; Chrome/Playwright не использовать.» (в этой сборке браузерные проверки — только встроенный браузер Neo3 / стенд, см. CLAUDE.md штаба)
- «Второй чат справа = тот же `ChatInterface` с `embedded`… Глобальное… делает только основной чат.» — клик по пути во втором чате открывает вкладку на рабочем столе его хозяина (`embedded.hostSessionId`), не новую.
- «Стекло — только значения темы и классы `.glass-*`; ручное размытие и жёсткие цвета… запрещены — `DESIGN.md`, ADR 0036.»

## Границы, решённые в спецификации

### 1. Общий контракт — `shared/file-open.ts` (создаёт таск 01, только типы и чистые функции)

```ts
export type FileOrigin = 'mac' | 'archive' | 'windows';
export type FileViewKind = 'html' | 'image' | 'pdf' | 'video' | 'audio' | 'markdown' | 'text' | 'binary';

export type FileOpenCandidate = {
  path: string;        // как показать человеку: путь мака или Windows-путь `C:\…`
  name: string;
  dir: string;         // папка для подписи
  origin: FileOrigin;
  size: number | null;
  mtime: number | null; // ms
  inProject: boolean;   // внутри проекта чата (по realpath)
};

export type FileOpenView = {
  kind: FileViewKind;
  url: string;          // /api/file-preview/<token>/<rel> — без авторизации, токен = доступ
  downloadUrl: string;  // тот же url + '?download=1'
  expiresAt: number;
  editable: boolean;    // можно открыть в прежнем редакторе (мак/архив + текстовый вид)
};

export type FileOpenResult =
  | { status: 'found'; requested: string; exact: boolean; file: FileOpenCandidate; view: FileOpenView; others: FileOpenCandidate[] }
  | { status: 'choose'; requested: string; candidates: FileOpenCandidate[] }
  | { status: 'not_found'; requested: string }
  | { status: 'archive_offline'; requested: string; volume: string }      // volume: «Архив Mac»
  | { status: 'windows_offline'; requested: string }
  | { status: 'too_large'; requested: string; file: FileOpenCandidate; limitBytes: number }
  | { status: 'forbidden'; requested: string; message: string };

export const FILE_OPEN_WINDOWS_LIMIT_BYTES = 100 * 1024 * 1024;
export const FILE_OPEN_TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
export function fileViewKindForPath(filePath: string): FileViewKind;   // по расширению; неизвестное → 'binary' (клиент ещё может понизить до текста по содержимому не обязан)
export function isWindowsPath(value: string): boolean;                 // /^[A-Za-z]:[\\/]/ или /^\\\\[^\\]/
export function fileTabRef(projectId: string, requestedPath: string): string;      // encodeURIComponent(projectId) + '|' + encodeURIComponent(path)
export function parseFileTabRef(ref: string): { projectId: string; path: string } | null;
```
Таблица расширений `fileViewKindForPath`: html,htm → html; png,jpg,jpeg,gif,webp,avif,svg,ico,bmp → image; pdf → pdf; mp4,webm,mov,m4v → video; mp3,wav,ogg,oga,m4a,flac,aac,opus → audio; md,markdown → markdown; txt,log,csv,tsv,json,jsonl,yaml,yml,toml,ini,xml,ts,tsx,js,jsx,mjs,cjs,py,rb,go,rs,java,kt,swift,c,h,cpp,hpp,cs,php,sh,zsh,bash,ps1,sql,css,scss,less,vue,svelte,env.example,conf,cfg,gitignore,dockerfile,makefile → text; прочее → binary.

### 2. Гранты просмотра — `server/modules/file-preview/` (таск 01)

```ts
// file-preview.service.ts, внутри createFilePreviewService
issueFile(args: { file: string /* realpath, уже проверенный вызывающим */; userId: number; projectId: string; kind: FileViewKind }): { url: string; expiresAt: number };
```
- kind `html` → грант на папку файла (ресурсы рядом работают, как у `issue`); иначе → грант ровно на один файл (`only: <basename>`), `resource` отдаёт только его, любое расширение.
- Секретные пути (`safeRelative` для папки и имени) — 403 для всех.
- Роут `GET /api/file-preview/:token/*`: CSP `sandbox …` ставится для html/svg (как сейчас) и **не ставится** для остальных видов; `?download=1` → `Content-Disposition: attachment` (ascii + `filename*=UTF-8''`); `sendFile` (Range).
- Существующие `issue`, `createDocumentGrant`, `document` и их поведение не меняются.

### 3. Источник Windows — `server/modules/file-open/windows-source.ts` (таск 01)

```ts
export type WindowsFetch =
  | { ok: true; localPath: string; size: number; mtime: number }
  | { ok: false; reason: 'offline' | 'not_found' | 'too_large' | 'error'; size?: number; message?: string };
export function createWindowsFileSource(deps: {
  exec: (file: string, args: string[], opts: { timeoutMs: number; maxBuffer: number }) => Promise<{ stdout: Buffer; stderr: string; code: number }>;
  cacheDir: string;            // боевое: ~/.cloudcli/file-open-cache
  host?: string;               // 'windows'
  limitBytes?: number;         // FILE_OPEN_WINDOWS_LIMIT_BYTES
  now?: () => number;
}): { fetch(winPath: string): Promise<WindowsFetch> };
export function windowsMirrorOnMac(winPath: string, home: string): string | null; // C:\Neo3 Файлы\a\b → <home>/Neo3 Файлы/a/b (без учёта регистра буквы диска и разделителей)
```
- `ssh -o BatchMode=yes -o ConnectTimeout=5 windows powershell -NoProfile -EncodedCommand <UTF-16LE base64>`: сначала stat (`exists,size,mtime` JSON), потом, если ≤ лимита, байты base64. Код ssh 255 / таймаут → `offline`.
- Кэш: `<cacheDir>/<sha1(path+mtime)>/<имя>`; совпал mtime → без повторной загрузки; запись чистит папки старше 24 ч.

### 4. Поиск и выдача — `server/modules/file-open/` (таск 01)

```ts
// file-open.service.ts
export function createFileOpenService(deps: {
  fs?: Pick<typeof import('node:fs/promises'), 'stat' | 'realpath' | 'readdir' | 'lstat'>;
  searchRoots: (user: { id: number; role?: string }, projectRoot: string) => Promise<string[]> | string[]; // = getSearchRoots
  isMounted: (volume: string) => boolean;      // /Volumes/<имя> существует
  windows: { fetch(winPath: string): Promise<WindowsFetch> } | null;
  previews: { issueFile(...): { url: string; expiresAt: number } };
  home: string;
  limits?: { depth?: number; dirs?: number; budgetMs?: number };
}): { open(args: { requested: string; projectRoot: string; projectId: string; user: { id: number; role?: string }; admin: boolean }): Promise<FileOpenResult> };

// file-open.rank.ts — чистая функция, тестируется отдельно
export function rankCandidates(requested: string, candidates: Array<Omit<FileOpenCandidate,'inProject'> & { realPath: string }>, projectRealRoot: string): { ranked: FileOpenCandidate[]; confident: boolean };
```
- Порядок `open`: Windows-путь → (админ? иначе forbidden) зеркало на маке → `windows.fetch` → грант; `~` раскрыть; прямой путь существует и разрешён → found exact; путь на `/Volumes/<том>` или проект — ссылка в несмонтированный том → `archive_offline`; иначе поиск по имени файла (без учёта регистра, NFC): ближайшая существующая папка из названного пути → корень проекта чата (realpath, заход в симлинки на папки, защита от циклов) → прочие `searchRoots`; затем `rankCandidates`.
- `rankCandidates`: inProject → длина совпавшего хвоста сегментов → mtime новее; `confident` = первый кандидат inProject или его хвост длиннее одного имени и строго лучше второго, или кандидат один.
- confident → `found` (exact:false, others = остальные ≤ 9); не confident и кандидаты есть → `choose` (≤ 10); нет → `not_found`.
- Папка по пути → `not_found` не возвращается: роут отвечает `{status:'found'…}` только для файлов; для папки — `forbidden`-подобного нет, клиент папки сюда не шлёт (см. §6).
- Права: тиммейт — только `searchRoots` его проектов, прямой путь вне их → `forbidden`; Windows → `forbidden` «Нет доступа»; секретные пути → `forbidden`.
- Роут: `POST /api/projects/:projectId/file-open` `{path: string}` под `authenticateToken`; `canAccessProject` → 403; проект не найден → 404; ответ — `FileOpenResult` JSON (200 для всех статусов, кроме 400/403/404 по запросу). Монтируется в `server/index.js` рядом с `files/preview`. Боевые зависимости — `file-open.runtime.ts`.

### 5. Вкладка `file` — `src/components/workbench/file-view/` (таск 02)

- Вид `file` добавляется в `WorkbenchTabKind` (`workbenchTabs.ts`) и `TAB_KINDS` (`workbenchStore.ts`); регистрация `registerWorkbenchTabKind('file', {...})` в `file-view/registerFileTab.tsx`, импорт из `workbench/index.ts`; `inMenu: false`.
- `fileTabFor(projectId: string, requestedPath: string): WorkbenchTabInput` = `{ kind: 'file', ref: fileTabRef(projectId, path), title: <имя файла> }` — экспорт из `file-view/fileTabModel.ts`.
- API-клиент `file-view/fileOpenApi.ts`: `openFile(projectId, path): Promise<FileOpenResult>` через `authenticatedFetch` на `POST /api/projects/:projectId/file-open`.
- Компонент `FileTabView` (состояния `found` / `choose` / `not_found` / `archive_offline` / `windows_offline` / `too_large` / `forbidden` / загрузка / сеть упала) и просмотрщики по `FileViewKind`; модель состояний — чистая `fileTabModel.ts` (тестируется без DOM).
- Кнопка «Редактор» → `context.onFileOpen?.(file.path)` (прежний редактор); «Папка» → прежний `FolderModal` через тот же путь, что `openPathFromChat` для папки (событие/колбэк из контекста — таск 02 решает, но не трогает `Markdown.tsx`); «Спросить агента» → `sendToComposer` как в `MissingFileModal`.
- Просроченный токен (ответ 403 у просмотра / `expiresAt` прошёл) → один перезапрос `openFile`.

### 6. Клик в чате — `MainContent.tsx` (таск 02)

- `openFileInEditor(filePath)` при `modWorkbench` вкл: сначала `api.pathInfo` только чтобы отличить папку (папка → `FolderModal`, как сейчас); всё остальное (в т.ч. сбой `pathInfo`, Windows-путь) → `openWorkbenchTab(<sessionId чата или hostSessionId второго чата>, fileTabFor(projectId, filePath))`; на компьютере рабочий стол включается (`setEnabled(true)`), если был скрыт. Мод выкл → прежняя ветка без изменений.
- Windows-путь при выключенном рабочем столе — прежнее поведение.

## Что построено (дописывается после каждого таска)

### Таск 01 (сервер) — построено
- `POST /api/projects/:projectId/file-open {path}` → 401/400/403/404 по запросу, иначе 200 с `FileOpenResult` (§1). Имена §1–§4 — дословно.
- `createFilePreviewService().issueFile({file, userId, projectId, kind, root?})` — `root?` необязательная доверенная папка вокруг файла; `serve(token, rel): Promise<{file, sandbox, kind}>`; бочка `file-preview` экспортирует `isPreviewSafePath`.
- `createFileOpenRoutes({service, projectRoot?, access?, admin?})`; боевая сборка — `createFileOpenRouter({searchRoots})` в `file-open.runtime.ts`; `getSearchRoots` экспортирован из `server/utils/file-reference-resolver.js` и передаётся из `server/index.js`.
- Файл через зеркало `C:\Neo3 Файлы` приходит как `origin:'mac'`, `exact:false`, путь мака (чтобы «Редактор» мог открыть). Любая ошибка Windows-источника → `windows_offline`.
- Отдача по одиночному гранту: `.mp4` → `video/mp4`; text/markdown → `text/plain; charset=utf-8`; без `sandbox` для не-html/svg; `?download=1` → attachment; Range → 206.

### Таск 02 (клиент) — построено
- `fileTabFor(projectId, path): WorkbenchTabInput`; `fileTabScreen(load, {requested, target, alternatives?})`; `createFileTabController({projectId, requested, open, now?})` → `start/show/refresh/pick(path)/viewFailed/ensureFresh/subscribe/getState`; `openFile(projectId, path, fetchImpl?)`.
- `planChatFileOpen({workbenchOn, filePath, projectId, canvasSessionId, info}) → legacy | folder | tab`; `needsFolderProbe(path)`.
- Событие `FILE_TAB_FOLDER_EVENT = 'neo3:file-tab-folder'` `{path}` — кнопка «Папка» → `MainContent` открывает прежний `FolderModal`.

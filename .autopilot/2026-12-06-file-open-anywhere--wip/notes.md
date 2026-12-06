# Разведка: открыть файл из чата в рабочем столе, где бы он ни лежал (06.12.2026)

Записано по отчёту субагента-разведчика (только чтение). Пути от `cloudcli-fork/`; строки с `~` приблизительные.

## 1. Клик по пути в чате (сейчас)

**Определение пути, клиент** — `src/components/chat/utils/filePathDetection.ts`:
- `looksLikePath(value): value is string` (115); якорь `ANCHORED = /^(\/|~$|~[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/])/` (58) — `C:\…` распознаётся; `EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,7}$/`; `webAddressFor` (74) отсекает домены; `stripLineSuffix` (106), `decodeFileHref` (97), `looksLikeDirectory` (154), `bracketSpacedLinkTargets` (170), `shortenPathLabel` (209).
- `src/components/chat/utils/chatPathMemory.ts`: `rememberChatPath(scope, filePath)` (27), `expandChatPath(scope, filePath): string` (45); `scope` = `sessionId`. Запоминаются только якорные пути; голое имя подменяется последним полным путём с тем же именем в этом чате. Относительные `docs/x.md` не подменяются.

**Рендер ссылок** — `src/components/chat/view/subcomponents/Markdown.tsx`:
- инлайн-`code` (~72–110) и ссылка `a` (~250–285): `looksLikePath` → `rememberChatPath` → `expandChatPath(sessionId, fileRef)` → `openFileInEditor(target)`; рядом `<OpenInCanvasButton filePath/>` и для аудио `<ChatAudioPlayer/>`. Хуки: `usePaletteOps()` → `{openFileInEditor, currentProjectId}`, `useParams<{sessionId?}>()`. Многострочные блоки кода не кликабельны.
- `src/components/workbench/artifacts/OpenInCanvasButton.tsx`: видна при `modWorkbench` и `isCanvasFile(filePath)` (`shared/artifacts.ts:113`: html/htm/md/markdown/pdf/png/jpg/jpeg/gif/webp/svg); жмёт `openWorkbenchTab(sessionId ?? null, artifactTabForPath(filePath))`, `artifactTabForPath` → `{kind:'artifact', ref:'path:<путь>', title}` (`artifacts/artifactModel.ts:~38`). **Сегодня в рабочий стол ведёт только эта маленькая кнопка.**

**Мост клик → действие**: `src/contexts/PaletteOpsContext.tsx` — `PaletteOps = {openFile, openFileInEditor, openSettings, refreshProjects, currentProjectId}`, `usePaletteOps()`, `usePaletteOpsRegister(partial)` (ref-реестр, регистрирует `MainContent`). В `src/components/main-content/view/MainContent.tsx` (~300): `openFileInEditor: (filePath) => { void openPathFromChat(filePath); }`.

**`openPathFromChat(filePath)`** (`MainContent.tsx` ~226–266):
1. `api.pathInfo(projectId, filePath)` (`src/utils/api.js:155` → `GET /api/projects/${projectId}/path-info?path=`).
2. не ok → `setOpenAsModal(true); resolvedFileOpen(filePath)`;
3. `info.isDirectory` → `setFolderPath(info.path)` (`FolderModal`);
4. `info.exists` → `openResolvedFile(info.path)`;
5. `info.matches.length === 1` → `openResolvedFile(matches[0].path)`;
6. иначе `setMissingFile({reference: info.path || filePath, matches})` → `MissingFileModal` (`MainContent.tsx:513–527`, состояние строка 205, импорт строка 29 `MissingFileModal, { type PathMatch }`).

`src/components/file-browser/MissingFileModal.tsx`: `export type PathMatch = { path; name; size?; mtime? }`; пропсы `{projectId, reference, matches, onOpenFile, onOpenFolder, onClose}`; кнопки «Скачать» (`fileDownloadUrl`), «Открыть папку», «Спросить агента» (`sendToComposer`).

**Найденный файл**: `openResolvedFile(filePath)` (~214): `shouldDownload(filePath)` (строка 58: pdf, doc/docx, xls/xlsx, ppt/pptx, odt/ods, rtf, архивы, apk/dmg/exe/msi…) → `downloadFile`; иначе `setOpenAsModal(true); handleFileOpen(filePath)` (`useEditorSidebar` → `setEditingFile({name, path, projectId, diffInfo})`, `CodeEditorFile` в `src/components/code-editor/types/types.ts`). `EditorSidebar` → `CodeEditor` модалкой. В `CodeEditor`: `getPreviewKind(name)` (`code-editor/utils/previewableFile.ts:55`: `'image'|'pdf'|'video'|'audio'`) → `CodeEditorMediaPreview` (`GET files/content`, проверка байтов PDF); `defaultDocumentPreview(file)` (`utils/documentPreview.ts`: `'html'|'markdown'|'code'`); HTML — `useHtmlPreview(projectId, resolvedPath, enabled)` → `CodeEditorHtmlPreview` (iframe); бинарный → `CodeEditorBinaryFile`. Запасной клиентский разбор — `src/hooks/useFileOpenResolver.ts`.

**Серверные роуты (`server/index.js`)**:
| Роут | Строка | Что |
|---|---|---|
| `GET /api/projects/:projectId/path-info?path=` | 830 | `resolveProjectFilePath` (поиск вкл.) → `fs.stat`; файл есть `{exists:true,isDirectory,path,name,size,modified,matches:[]}`, нет — `{exists:false,isDirectory:false,path,name,matches: findByBasename(...)}` |
| `GET /api/projects/:projectId/file?filePath=` | ~712 | текст; бинарный → 415 |
| `GET /api/projects/:projectId/files/content?path=&download=1` | 756 | сырые байты, `mime.lookup`, без Range |
| `PUT /api/projects/:projectId/file` | ~915 | сохранение, `allowSearch:false` |
| `GET /api/projects/:projectId/files` | ~965 | дерево |
Все под `authenticateToken`; токен может идти в `?token=` (так делает `fileDownloadUrl`).

**Резолв** — `server/utils/file-reference-resolver.js` (импорт `server/index.js:26`):
- `resolveProjectFilePath({ filePath, projectRoot, user, allowSearch = true })` (338): корни `getSearchRoots(user, path.resolve(projectRoot))`, `isAdmin: user?.role === 'admin'`.
- `resolveAgainstRoots({ filePath, projectRoot, fallbackRoots, isAdmin, allowSearch })` (209) → `{ok:true, resolved}` | `{ok:false, status:403, error}`. Порядок: `expandHome`; прямой путь если `(insideProject || isAdmin) && pathExists`; `findInAncestors` (≤8 вверх, относительный, админ); относительно других корней, `findNearProject(dropNestedRoots(roots), expanded, projectRoot)`; иначе `direct` (админ/внутри проекта) или 403.
- лимиты (21–23): `MAX_SEARCH_DEPTH = 8`, `MAX_SEARCH_DIRS = 4000`, `SEARCH_TIME_BUDGET_MS = 1500`; `SEARCH_IGNORED_DIRS` (node_modules, dist, build, .next, .cache, .git, venv, target, vendor, coverage, Library, Applications, Pictures, Music, Movies…), точечные папки пропускаются.
- `findByBasename({ name, projectRoot, user, limit = 10 })` (281): по `basename.toLowerCase()`, обход в ширину по `[projectRoot, ...getSearchRoots]`; возвращает `[{path,name,size,mtime}]`. Папки через `Dirent.isDirectory()` — **симлинк на папку не проходит**, внутрь симлинков не заходит (корень-симлинк `readdir` открывает). Хвост пути (`out/report.html`) не используется.
- `getSearchRoots(user, currentRoot)` (52): `projectsDb.getProjectPaths()`, не админ — фильтр `userProjectAccessDb.getAccessibleProjectIds(user.id)`; сортировка от длинных к коротким.
- Windows-путь `C:\…` на маке: `path.isAbsolute` ложно → считается относительным → не находится.

**Права** — `server/shared/project-access.ts`: `isAdminUser(user)` (38), `projectAccessFor` (46), `canAccessProject(user, projectId)` (59), `canAccessSession`. `path-info`/`files/content` сами `canAccessProject` не зовут — защита через корни резолвера.

## 2. `server/modules/file-preview/`
- `POST /api/projects/:projectId/files/preview` (`server/index.js:347`, `authenticateToken`), тело `{path}` → `canAccessProject` → `deps.resolve(...)` (= `resolveProjectFilePath`, `index.js:336`) → `service.issue(...)` → `{url:'/api/file-preview/<token>/<relPath>', expiresAt}`.
- `GET /api/file-preview/:token/*` (`index.js:337`, без auth: токен = доступ), CSP `sandbox allow-scripts; connect-src 'none'…`, CORS `*`, `no-store`.
- `createFilePreviewService({now, ttlMs = 30*60_000, canAccess})`: `issue` — только `.html/.htm`; админу файл вне проекта (корень гранта — папка файла); `safeRelative` режет точечные/`secret*`/`credential*`; `resource` — только `ASSET_EXTENSIONS`. `createDocumentGrant`/`document` — для редактора артефактов.
- Клиент: `src/components/code-editor/hooks/useHtmlPreview.ts` `useHtmlPreview(projectId, path, enabled)` → `{url, error, retry}` (проверка `/^\/api\/file-preview\/[a-f0-9]+\//`, `HEAD`).
- Тест: `server/modules/file-preview/tests/file-preview.test.ts`.

## 3. Рабочий стол (`src/components/workbench/`)
- `workbenchTabs.ts`: `WorkbenchTabKind = 'inspector'|'limits'|'artifacts'|'artifact'|'btw'|'chat'|'advisor'|'report'|'terminal'|'files'|'stats'|'autopilot'|'plugin'|'safari'|'newtab'`; `WorkbenchTab {id; kind; title; ref?}`; `WorkbenchTabInput = Omit<WorkbenchTab,'id'> & {id?}`; `workbenchTabId(tab)` = `id` или `kind:ref` (один kind+ref = одна вкладка); `WorkbenchRenderContext = {sessionId, project, session, openTab, closeTab, replaceTab, isActive, onFileOpen?, chatRuntime?}`; `WorkbenchTabKindDef = {render(tab, ctx), icon, defaultTitle, inMenu?, keepMounted?, available?(menuCtx)}`; `registerWorkbenchTabKind(kind, def)`, `getWorkbenchTabKind`, `listWorkbenchTabKinds`.
- Регистрация: `builtinTabs.tsx`, `artifacts/artifactTabs.tsx`, `projectTabs.tsx`, `sidechat/registerSideChatTabs`, `advisor/registerAdvisorTab`, `../safari-live/safariTab`; всё импортируется из `index.ts`.
- **Вида «файл» нет.** Ближайший — `artifact` с `ref='path:…'` (`pendingArtifactPath` → `<PendingArtifact/>` публикует файл → `<ArtifactView/>`).
- `workbenchStore.ts` `createWorkbenchStore({storage, saveLayout})`: `openTab(sessionId, input)` (открывает холст, активирует, `openSeq += 1`), `openNewTab`, `replaceTab(..., {keepActive?})`, `closeTab`, `setActive`, `getOpenSeq`. Состояние в `localStorage` `neo3.workbench.tabs.<sessionId>` (`draft` для нового чата). **`TAB_KINDS` (~36) — белый список в `parseTab`: новый вид добавить туда и в `WorkbenchTabKind`, иначе теряется при перезагрузке.** `ref` — только строка.
- `useWorkbench.ts`: синглтон `workbenchStore`, `openWorkbenchTab(sessionId|null, tab)`, `openNewWorkbenchTab`, `replaceWorkbenchTab`, `closeWorkbenchTab`; `useWorkbench(sessionId)`. Шины событий нет — просто вызвать `openWorkbenchTab`.
- Мод `modWorkbench` (`shared/mods.ts:179`), клиент `useModEnabled('modWorkbench')`.
- Десктоп (`MainContent.tsx:336`): `showDesktopCanvas = workbenchOn && workbench.enabled && !isMobile && activeTab==='chat' && !editorExpanded`; `WorkbenchLayout` режет экран по `ratio`.
- Телефон (`MainContent.tsx:127–143, 484–500`): холст — оверлей `fixed inset-0 z-40` (`data-workbench-mobile`) с «Назад»; `useEffect` на `workbench.openSeq` ставит `setMobileCanvasOpen(true)` — `openWorkbenchTab` на телефоне сам открывает холст.

## 4. Артефакты
- `/api/projects/:projectId/artifacts` (`server/index.js:349`); `shared/artifacts.ts`: `ArtifactKind`, `artifactKindForPath`, лимиты 2 MB текст / 20 MB бинарь.
- `artifacts.service.ts` `resolvePath` (204): файл вне проекта → `ARTIFACT_PATH_OUTSIDE_PROJECT` 400 (по realpath); пишет версии и записи в БД — **для «просто открыть файл» не годится**.
- Рендер `ArtifactView.tsx`: html — `useHtmlPreview` → `CodeEditorHtmlPreview` + `RegionLayer`; image — `<img src=blobUrl>`; pdf — `<iframe src=blobUrl>` (`looksLikePdf`); markdown — `<Markdown>`; остальное `<pre>`. `artifactsApi.fileBlob(projectId, filePath)` = `GET files/content?path=` (`artifactsApi.ts` ~101).
- Переиспользуемо: `useHtmlPreview`, `CodeEditorHtmlPreview`, `CodeEditorMediaPreview`, `getPreviewKind`, `Markdown`, `CodeEditor`. PDF в iframe на iOS ненадёжен (комментарий `MainContent.tsx:50–54`).

## 5. Windows и T7
- **Доступа к файлам Windows на сервере нет** (`ssh windows`/`scp` в `server/` отсутствуют, кроме подсказки в промпте `duet-brain.ts:217`). Все файловые роуты — только локальная ФС мака.
- T7 — `server/shared/project-tier.ts`: `findProjectLink(projectPath)` (63, NFC), `isProjectLink`, `ensureProjectLocal(projectPath, notify, deps?)` (100) → `t7-tier.py restore --json`, код 4 → `T7_NOT_MOUNTED_MESSAGE`. Env `NEO3_T7_TIER*`. Вызывается только перед запуском движка; файловые роуты про T7 не знают — при неподключённом диске просто «нет файла». `restore` тянет весь проект на мак — для открытия одного файла не нужно.
- Пути с «Архив» бывают NFD против NFC — сравнивать нормализованно.

## 6. Скачивание
`src/utils/fileDownload.ts`: `fileDownloadUrl(projectId, filePath)` (11) → `/api/projects/<id>/files/content?path=…&download=1[&token=…]`; `downloadFile(projectId, filePath, fileName?)` (21).

## 7. Тесты
- Рядом: `src/components/chat/utils/{filePathDetection,chatPathMemory}.test.ts`, `Markdown.test.tsx`, `src/components/workbench/{workbenchStore,workbenchCanvasModel,newTabModel,WorkbenchLauncher}.test.ts`, `artifacts/{OpenInCanvasButton,artifactModel}.test.ts`, `code-editor/utils/documentPreview.test.ts`, `server/utils/tests/file-reference-resolver.test.js` (9 тестов `resolveAgainstRoots`), `server/modules/file-preview/tests/file-preview.test.ts`, `server/shared/tests/project-tier.test.ts`. Тестов `findByBasename`, `path-info`, `MissingFileModal` нет.
- Один файл: `T=$(mktemp -d); HOME=$T DATABASE_PATH=$T/auth.db node_modules/.bin/tsx --tsconfig server/tsconfig.json --test --test-timeout=30000 <file>`.
- `npm test` = `scripts/run-tests.mjs` (сам ставит временные HOME/DATABASE_PATH; `.tsx`-тесты в glob не входят).

## 8. После прошлой сборки
`f98cc7e6` (вставка в терминал) и `778f6bbf` (jail тиммейтов, `server/shared/user-jail.ts`) этих мест не касаются. В `cloudcli-fork/` чужие незакоммиченные правки есть, но не в этих файлах.

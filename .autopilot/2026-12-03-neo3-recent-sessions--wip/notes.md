# Разведка кода (03.12.2026, рабочая копия `neo3-recent`, база `9aab332f`)

Номера строк — на базе `9aab332f`, после чужого таска могут сместиться: ищи по имени.

## 1. Режим сайдбара `searchMode`

- `useState<SidebarSearchMode>('projects')` — `src/components/sidebar/hooks/useSidebarController.ts:117`; не сохраняется, каждая загрузка начинается с `'projects'`.
- Тип `SidebarSearchMode = 'projects'|'running'|'recent'|'archived'` — `src/components/sidebar/types/types.ts:8`.
- Поток: контроллер → `Sidebar.tsx:331-332` (`searchMode`, `onSearchModeChange={setSearchMode}`) → `SidebarContent` (пропсы ~106-107, 145-146, 199-200) → `SidebarHeader` (пропсы 41-42).
- В `'recent'` сейчас не попасть: `SidebarHeader.tsx` зовёт `onSearchModeChange` только с `'projects'` (кнопка «‹ Проекты», ~112) и `'running'`/`'projects'` (⚡N, ~126). Ветки `'recent'` — мёртвый код:
  - `SidebarContent.tsx:240-257` — пустое состояние (иконка `History`, ключи `recent.emptyTitle|emptyDescription|noMatchingSessions`), иначе `<SidebarProjectList {...projectListProps}/>`.
  - `Sidebar.tsx:229-232` — `isJournalView`, `isRecentView`; `Sidebar.tsx:263` — `onDeleteSession` в recent зовёт `hideSessionFromRecent(session)`.
  - Контроллер: 483-490 (перечитать скрытые), 535 (`toggleProject` для журнала), 779-797 (`recentProjects = buildRecentProjects(...)`, `recentSessionsCount`, `filteredProjects`).
- Старый журнал: `buildRecentProjects`, `RECENT_JOURNAL_LIMIT`, `RECENT_JOURNAL_PROJECT_LIMIT`, `isSessionVisibleInRecentJournal` — `src/components/sidebar/utils/utils.ts:60-80, 455-560`; тест `utils/recentJournal.test.ts`. Скрытые карточки: `fetchHiddenRecentSessions` (~292), `mutateHiddenRecentSessions` (~320), `hideSessionFromRecent` (~348), `unhideSessionFromRecent` (~358, зовётся из `handleSessionClick`); API `api.getRecentHidden`/`api.setRecentHidden` (`src/utils/api.js:103-109`) → сервер `GET|PUT /api/providers/recent-hidden` (`server/modules/providers/provider.routes.ts:720-775`, `appConfigDb` ключ `recent_hidden_sessions`).
- Шапка: `NavTabs` — локальный компонент `SidebarHeader.tsx:~100`, `{phone?: boolean}`, рисуется при `showSearchTools`. Обёртка `<div data-sidebar-tabs={phone?'phone':'desktop'} className="flex min-w-0 items-center gap-2|3">`. Слева — `SessionSortToggle` (в `'projects'`) или «‹ Проекты» (`search.modeProjects`). Справа (`ml-auto`) — `ProjectSortToggle` (только `'projects'`) и ⚡N (при `runningSessionsCount>0`). `searchPlaceholder` (~86) уже имеет ветку `recent`.
- Эффект контроллера 178-184: `setOpenSidebarProject(open)` только в `'projects'`, в другом режиме — `null` (оранжевая «новый чат» нижней панели берёт тогда `selectedProject`) — это правильно.

## 2. Как открывается чат

- Строка: `SidebarSessionItem.tsx` проп `onSessionSelect: (session: SessionWithProvider, projectName: string) => void` (на деле `project.projectId`).
- Контроллер `handleSessionClick(session, projectId)` (~560): `unhideSessionFromRecent(id)`, `expandJournalProject(projectId)`, `onSessionSelect({...session, __projectId: projectId})`.
- Приложение: `handleSessionSelect(session)` — `src/hooks/useProjectsState.ts:780`: `setSelectedSession`, вкладка `chat`, на телефоне закрывает шторку **только если** `session.__projectId !== selectedProject?.projectId`, затем `navigate('/session/<id>')`. `handleProjectSelect(project)` (722) — выбирает проект, `navigate('/')`, на телефоне закрывает шторку.
- **Готовый рецепт открытия по id** — `openAttentionSession(item: AttentionItem)` в `Sidebar.tsx:191-203`: ищет проект `projects.find(p => p.projectId === item.projectId)` → `handleProjectSelect(project)`; `base = {id: item.sessionId, summary: item.title ?? undefined, __projectId: item.projectId || undefined}`; `knownProvider(item.provider)` → `handleSessionClick({...base, __provider}, item.projectId)`, иначе `onSessionSelect(base)`. Чат не обязан быть загружен в список проекта.
- Архив открывается так же: `openArchivedSession` (контроллер ~986).

## 3. ✕ и архив

- ✕ строки → `onDeleteSession(session, sessionName)` → `Sidebar.tsx:262-271` → `showDeleteSessionConfirmation(null, session.id, sessionName, session.__provider)` (контроллер ~882) → окно `SidebarModals.tsx:177-190` «Архивировать / Удалить навсегда» → `confirmDeleteSession(hardDelete=false)` (~905): `api.deleteSession(sessionId, hardDelete)` = `DELETE /api/providers/sessions/:id[?force=true]` (простой DELETE = архив, `isArchived=1`), при `ok` — `onSessionDelete?.(sessionId)` и `await fetchArchivedSessions()`, ошибка — `alert(t('messages.deleteSessionFailed'))`.
- Возврат из архива: `POST /api/providers/sessions/:id/restore` = `api.restoreSession` (`src/utils/api.js`).
- Клиент убирает чат локально: `handleSessionDelete(sessionId)` (`useProjectsState.ts:830`) — снимает выбор и `navigate('/')`, если это открытый чат; `setProjects(prev => prev.map(p => removeSessionFromProject(p, sessionId)))`.
- Список «Ждут тебя» на сервере без архивных (`session-attention.db.ts:~115` `COALESCE(s.isArchived,0)=0`), но клиентский стор перечитывает только по `attention_changed` или раз в 20 с → новому виду нужно скрывать закрытое локально и/или звать `refresh()`.

## 4. Данные чата на клиенте

- `ProjectSession` (`src/types/app.ts:142`): `id; title?; summary?; name?; createdAt?; created_at?; updated_at?; lastActivity?; lastPromptAt?: string|null; messageCount?; provider?; __provider?; model?; effort?; links?: SessionLinks; agentName?; __projectId?`. Поля `isArchived` нет.
- `SessionWithProvider = ProjectSession & {__provider: LLMProvider}` (`sidebar/types/types.ts:11`). `Project` (`app.ts:183`): `projectId; displayName; fullPath; path?; isStarred?; sessions?; sessionMeta?: {total?, hasMore?}`.
- Сервер (`server/modules/projects/services/projects-with-sessions-fetch.service.ts:~176`): `lastActivity = sessions.updated_at` (БД, пишет синхронизатор файлов — «шумит»: живой процесс CLI трогает файл), `lastPromptAt = last_prompt_at` (старт хода Димы в Neo3), `summary = custom_name`.
- Список проектов грузит **до 20 чатов на проект** (`sessionMeta.hasMore/total`, «ещё» — `loadMoreSessionsForProject`). Чат, который есть в «Ждут тебя», может быть не загружен в `projects[].sessions`.
- `SessionLinks` (`shared/session-links.ts`): `{parent?: SessionLinkRef; children: SessionLinkRef[]}`, `SessionLinkRef {sessionId, relation: 'relay'|'thread'|'btw', name, provider, createdAt, isArchived}`. `hideRelayedChats(sessions, keepIds)` — `sidebar/utils/sessionTree.ts:76` (прячет чат с непереархивированным relay-ребёнком).
- `displayChatTitle` (`shared/relay-rules.ts`) — «Продолжение: X» → «Upd: X»; `getSessionName(session, t)` — `sidebar/utils/utils.ts:165`.

## 5. «Ждут тебя» (статусы)

- `session_attention.updated_at` меняется только в `transition()` при смене состояния: старт хода → `working`, конец → `done|waiting|failed`. `markSeen` его не трогает (только `seen_at` → `unread`).
- `GET /api/attention` → `{items, counts, promptCacheTtlMin}`, **без лимита и страниц**: все неархивные чаты с записью статуса, доступные пользователю.
- Клиент: `useAttentionSync(viewedSessionId)` смонтирован один раз в оболочке: `refresh()` при монтировании, по WS `attention_changed`/`websocket_reconnected`, раз в `ATTENTION_POLL_MS = 20_000`, при `visibilitychange`. Грузит, только если `attentionStatusesNeeded({attention, threads, cacheTimer})` (`attention/utils/attentionMods.ts`) — хоть один из модов вкл.
- Чтение (`src/components/attention/index.ts`): `useAttention()` → `{items, byId, counts, total, loaded, markSeen, refresh}`; `useAttentionItem(sessionId)`; `attentionStore.getSnapshot()/subscribe`; `knownProvider`, `attentionGroupOf`, `AttentionStatusDot` (default из `view/AttentionStatusDot`). `SidebarSessionItem` рисует точку через `useAttentionItem` + `attentionGroupOf` — повторить его правило видимости точки.
- `AttentionItem {sessionId, projectId, projectName, provider: string, title: string|null, state: 'working'|'waiting'|'done'|'failed', reason, detail, updatedAt: string, unread, model?, lastModelAt?}`.

## 6. Тесты

- Рендер-тесты рядом: `view/subcomponents/SidebarHeader.render.test.ts` (вырезает ряд по `data-sidebar-tabs="phone|desktop"`; пропсы `searchMode`, `runningSessionsCount`, `recentSessionsCount`, `sessionSortOrder`, `projectSortOrder`…), `SidebarFooter.render.test.ts`, `SidebarPhoneRows.render.test.ts`, `phoneShellSources.test.ts` (по тексту исходника), `ProjectSortToggle.test.ts`.
- Шаблон: `import assert from 'node:assert/strict'; import test from 'node:test'; import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; (globalThis as {React?: typeof React}).React = React;` импорт компонентов с `.js`; `t` — `((key, fallback) => typeof fallback === 'string' ? fallback : key) as never`.
- Чистые модели — `src/components/sidebar/utils/*.test.ts`.
- Один файл: `node_modules/.bin/tsx --tsconfig server/tsconfig.json --test <файл>`.

## 7. Строки (`src/i18n/locales/{ru,en}/sidebar.json`)

- `search.modeRecent` = «Недавние», `search.recentTooltip`, `search.recentPlaceholder` = «Поиск недавних сессий...», `search.modeProjects` = «Проекты».
- Блок `recent` (RU ~134, EN ~176): `title`, `emptyTitle` («Журнал пуст»), `emptyDescription` (про скрытие ✕ — устарело), `noMatchingSessions`.
- Блок `sessionSort` (RU ~192, EN ~182): `label` «Порядок чатов», `created` «Новые», `prompt` «Недавние», `createdHint`, `promptHint`. **Конфликт слов**: `sessionSort.prompt` = «Недавние» — то же слово, что новая вкладка.
- Окно архива — `deleteConfirmation.*`.

## 8. Телефон

- Шторка — `AppContent.tsx:357-385` (`fixed inset-0 z-50`, `<Sidebar/>` на 385), `sidebarOpen`/`setSidebarOpen` из `useProjectsState`.
- `BottomBar` (~440): `onOpenProjects={handleBarProjects}` = `setSidebarOpen(o => !o)`; `handleBarNewChat` (137-149) берёт проект из `getOpenSidebarProject()`.
- `openProjectSessions.ts`: `requestProjectSessions(projectId)` (шлёт `HomeLauncher`), `onProjectSessionsRequest(handler)` слушают `AppContent.tsx:133` (открыть шторку) и `useSidebarController.ts:188` (`setExpandedProjects(new Set([projectId]))` + прокрутка к `.app-sidebar [data-sidebar-project="<id>"]`). Если открыт другой вид — раскрытый проект не виден: в этом обработчике переключать на `'projects'`.
- Ряды списка: `max-md:pb-[calc(max(var(--safe-bottom),var(--bottom-bar-space))+0.5rem)]` (`SidebarContent` ~215) — чтобы не уходить под нижнюю панель.

## 9. ESLint

- `boundaries` — только для `server/**`; новые файлы в `src/components/sidebar/**` регистрировать не нужно.
- `src/**`: `import-x/order`, `unused-imports`, `react-refresh/only-export-components` (в файле компонента — только компоненты; помощники и константы — в `utils/`), `tailwindcss/*`, `react-hooks/*`.
- В коде — импорты без расширения (`'../../utils/agentLabel'`), в тестах — с `.js`.

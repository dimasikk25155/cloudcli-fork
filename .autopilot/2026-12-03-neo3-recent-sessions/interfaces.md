# Границы и правила сборки neo3-recent

Читается первым. Код как он есть — в `notes.md` (точные имена, строки). Здесь — что решено.

## Правила проекта

- **Рабочая копия** — `/Users/dimasik/Antigravity Project/claude agent/neo3-recent`, ветка `feat/neo3-recent-sessions`.
  Работать только в ней. Папку `../cloudcli-fork/` не трогать: из неё работает боевой Neo3.
- **Боевое не трогать никогда:** `~/.cloudcli/` (база, `local-server.json`, `maintenance/`), LaunchAgent
  `com.dimasik.neo3-local`, порты 3001 и 3005. Ничего не рестартить.
- `node_modules` — ссылка на основную копию. **Никаких `npm install`, `npm ci`, новых пакетов.**
  Не запускать `npm run build`, `npm run dev`; клиент собирать только `node_modules/.bin/vite build --outDir "$(mktemp -d /tmp/neo3-client-check.XXXXXX)"`.
- Браузер не нужен; Chrome, Chromium, Edge, Firefox, Safari, Playwright — запрещены.
- Язык интерфейса — русский. Новые строки через `t('ключ', 'русский текст по умолчанию')`; ключи — в
  `src/i18n/locales/ru/sidebar.json` и `en/sidebar.json`.
- Новые компоненты — с явным `import React`. Тесты — `*.test.ts` рядом с кодом, `node:test`, импорты с `.js`;
  рендер-тесты — `renderToStaticMarkup` и `globalThis.React = React`, как `SidebarHeader.render.test.ts`.
- В файле компонента — только компоненты (`react-refresh/only-export-components`); помощники — в `utils/`.
- Цвета — только токены темы (`text-muted-foreground`, `bg-accent`…), без hex; размытие руками не писать (`DESIGN.md`).
- Коммит — только свои файлы таска, пути перечислены явно. Не пушить.

### Команды

```sh
cd "/Users/dimasik/Antigravity Project/claude agent/neo3-recent"
npm run typecheck
TMPDIR="$(node -p 'require("node:fs").realpathSync(require("node:os").tmpdir())')" npm test
node_modules/.bin/tsx --tsconfig server/tsconfig.json --test <файл.test.ts> [ещё…]
node_modules/.bin/vite build --outDir "$(mktemp -d /tmp/neo3-client-check.XXXXXX)"
```

**Одна проверка таска** = `npm run typecheck` + весь `npm test` + сборка клиента вхолостую.
Известно: `src/components/home/HomeLauncher.render.test.ts` может падать под node (css `@xterm/xterm`) и так было на базе; под нагрузкой по таймауту падают `threads-mcp`, `pipelines.service`, `safari-live.browser` — по отдельности зелёные. Это не твои падения, но назови их в отчёте.

### Договорились — не пересматривать (из прошлых сборок)

- Прод и рестарт — только с согласия Димы; строить в отдельном worktree, `cloudcli-fork/` не трогать.
- Чипы-подсказки ответов удалены 23.11 — не возвращать.
- Правило доступа одно — `server/shared/project-access.ts`; своих проверок не писать.
- Новый WS-кадр в `CHAT_ROW_KINDS` не добавлять.
- Шторка на телефоне — во весь экран; «Проекты» нижней панели открывает и закрывает шторку.
- Старый чат с продолжением («Upd: …») в сайдбаре прячется, виден только пока открыт.
- В развёрнутом проекте видно 8 чатов, дальше «Показать ещё».

## Границы, решённые в спецификации

### 1. Модель «Недавних» — `src/components/sidebar/utils/recentChats.ts` (владелец: таск 01)

Чистые функции, без React и без `window` вне двух функций хранилища.

```ts
import type { AttentionItem, AttentionState } from '../../attention/types';
import type { Project, ProjectSession, LLMProvider } from '../../../types/app';

export type SidebarView = 'projects' | 'recent';
export const SIDEBAR_VIEW_STORAGE_KEY = 'neo3-sidebar-view';
export const RECENT_CHATS_PAGE_SIZE = 50;

export type RecentChatRow = {
  sessionId: string;
  projectId: string;              // '' если неизвестен
  projectName: string;            // displayName проекта из projects, иначе item.projectName
  title: string;                  // displayChatTitle(session.summary || session.name || item.title) ; '' = без названия
  provider: LLMProvider | null;   // knownProvider(item.provider)
  state: AttentionState;
  unread: boolean;
  activityAt: number;             // мс, ключ порядка
  project: Project | null;        // найденный проект или null
};

/** max(Date.parse(item.updatedAt), Date.parse(session?.lastPromptAt)); нечисловое → 0. */
export function recentActivityAt(item: AttentionItem, session?: ProjectSession | null): number;

/**
 * Строки «Недавних»: по одной на item, свежие сверху (ничья — по sessionId).
 * Убирает: closedIds; чат, у которого (по любым загруженным связям) есть неархивный relay-ребёнок;
 * чат-тред (links.parent.relation === 'thread' у загруженного чата) — кроме keepId (открытый чат).
 * query (без регистра, обрезанный) — подстрока в projectName или title.
 */
export function buildRecentChats(input: {
  items: readonly AttentionItem[];
  projects: readonly Project[];
  closedIds?: ReadonlySet<string>;
  keepId?: string | null;
  query?: string;
}): RecentChatRow[];

export function isSidebarView(value: unknown): value is SidebarView;
export function readSidebarView(): SidebarView;          // нет/битое/нет localStorage → 'projects'
export function writeSidebarView(view: SidebarView): void; // ошибки хранилища глотает
```

### 2. Вкладки шапки — `src/components/sidebar/view/subcomponents/SidebarViewTabs.tsx` + `SidebarHeader.tsx` (владелец: таск 02)

```ts
export default function SidebarViewTabs(props: {
  view: SidebarView; onChange: (view: SidebarView) => void; t: TFunction;
}): JSX.Element
```
- Сегмент того же вида, что `SessionSortToggle` сейчас (24 px пилюля, на телефоне палец 44 px), `role="group"`, `aria-pressed`, `data-sidebar-view={view}`. Подписи: `t('search.modeProjects','Проекты')`, `t('search.modeRecent','Недавние')`.
- `NavTabs`: при `searchMode` ∈ {`'projects'`,`'recent'`} слева — `SidebarViewTabs` (`onChange` → `onSearchModeChange`); при `'running'`/`'archived'` — прежняя «‹ Проекты». Справа: в `'projects'` — `SessionSortToggle` (теперь кнопка-значок) и `ProjectSortToggle`; ⚡N как было.
- `SessionSortToggle` — одна круглая кнопка-значок 24 px (палец 44 px на телефоне), по нажатию переключает `created`↔`prompt`; значок разный для двух порядков (lucide), `title`/`aria-label` — `sessionSort.createdHint`/`sessionSort.promptHint`; `data-session-sort={order}` сохраняется. Слова «Новые»/«Недавние» на ней не пишутся.
- Контроллер (`useSidebarController.ts`): начальный `searchMode` = `readSidebarView()`; при переходе в `'projects'`/`'recent'` — `writeSidebarView(...)`; обработчик `onProjectSessionsRequest` ставит `'projects'`.

### 3. Вид «Недавних» — `src/components/sidebar/view/subcomponents/RecentChatsList.tsx` + `src/components/sidebar/hooks/useRecentChats.ts` (владелец: таск 03)

```ts
// hooks/useRecentChats.ts
export function useRecentChats(input: {
  enabled: boolean;                       // searchMode === 'recent'
  projects: Project[];
  query: string;                          // debouncedSearchQuery
  selectedSessionId: string | null;
  onArchived: (sessionId: string) => void;   // = onSessionDelete из useProjectsState
  onRestored: () => void;                    // перечитать проекты
}): {
  rows: RecentChatRow[];
  total: number;                          // до поиска, для пустого состояния
  closeChat: (row: RecentChatRow) => void;   // оптимистично в closedIds → api.deleteSession(id,false); не ok → вернуть + ошибка
  undo: { sessionId: string; title: string } | null;   // 6 с после closeChat
  restoreLast: () => void;                // api.restoreSession(id) → убрать из closedIds, onRestored(), attention refresh
  error: string | null;
};

// view/subcomponents/RecentChatsList.tsx (только отрисовка, без хуков данных)
export default function RecentChatsList(props: {
  rows: RecentChatRow[]; total: number; query: string;
  selectedSessionId: string | null;
  isMobile: boolean;
  showStatus: boolean;                    // то же правило, что у точки в SidebarSessionItem
  undo: { sessionId: string; title: string } | null;
  error: string | null;
  onOpen: (row: RecentChatRow) => void;
  onClose: (row: RecentChatRow) => void;
  onUndo: () => void;
  t: TFunction;
}): JSX.Element
```
- Строка: `data-recent-chat={sessionId}`, значок проекта (`ProjectIcon`, как в списке проектов), название проекта (мелко, `text-muted-foreground`), название чата (жирное при `unread`), `AttentionStatusDot` при `showStatus`, ✕ с `aria-label`. Открытый чат подсвечен (`aria-current`). Без возраста. Высота строки на телефоне ≥ 44 px.
- Страница: первые `RECENT_CHATS_PAGE_SIZE`, «Показать ещё» (+50) — состояние страницы внутри компонента.
- Открытие: из `Sidebar.tsx` выносится общий `openChatById({sessionId, projectId, provider, title})` по рецепту `openAttentionSession`, плюс на телефоне шторка закрывается всегда.
- `confirmDeleteSession` после успешной архивации зовёт `attentionStore.refresh()` (R10.1).
- Старый журнал на клиенте удаляется: `buildRecentProjects`, `RECENT_JOURNAL_*`, `isSessionVisibleInRecentJournal`, `recentJournal.test.ts`, список скрытых (`fetchHiddenRecentSessions`, `mutateHiddenRecentSessions`, `hideSessionFromRecent`, `unhideSessionFromRecent`, `api.getRecentHidden/setRecentHidden` в клиенте), `isRecentView`; `recentSessionsCount` → число строк «Недавних» (или убрать, если не нужен). Серверный роут не трогать.

### Швы для тестов

- Модель `buildRecentChats` / `recentActivityAt` / `readSidebarView` — чистые, тестируются напрямую.
- `SidebarViewTabs`, `SessionSortToggle`, `SidebarHeader`, `RecentChatsList` — `renderToStaticMarkup`.
- `useRecentChats` — логику закрытия/возврата держать в чистой функции-редьюсере в `utils/recentChats.ts` или рядом (`recentCloseReducer`), хук — тонкая обёртка; тестируется редьюсер.

## Что построили таски

- **01**: `utils/recentChats.ts` — сигнатуры §1 + `recentCloseReducer`, `RECENT_CLOSE_INITIAL`, `RecentCloseState`, `RecentCloseAction`; `RecentChatRow.item: AttentionItem`. `useRecentChats().error` = `'archive' | null` (текст рисует список). Контроллер отдаёт `debouncedSearchQuery`; `SidebarContent` принимает `recentListProps` вместо `recentSessionsCount`. Подпись чата без названия — ключ `recent.untitled`.
- **F1**: `RecentCloseState.restoring: string|null`, `error: 'archive'|'restore'|null`; действия `restoreStarted|restoreFailed|sync{presentIds}`; `canRestore(state)`; `RECENT_ERROR_MS=6000`; `recentStoreSource(store, enabled)` → `{getSnapshot, subscribe}`; `useRecentChats()` + `restoring: boolean`; `RecentChatsList` проп `restoring?`; ключ `recent.restoreFailed`. `restoreArchivedSession` зовёт `attentionStore.refresh()`.

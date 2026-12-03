# Предложение для `claude agent/CLAUDE.md`

Файл Димин — сборка его не трогала. Готовый к вставке раздел (в конец файла); строка в разделе «Голос через мост, порядок чатов…» про убранные вкладки после выкатки станет неверной — её заменить на ссылку сюда.

```markdown
## «Проекты | Недавние» в шапке сайдбара (03.12, ветка `feat/neo3-recent-sessions`)

- Вкладки — `SidebarViewTabs.tsx`; выбор на устройстве — `neo3-sidebar-view` (`readSidebarView`/`writeSidebarView` в `sidebar/utils/recentChats.ts`); «Домой» → тап по проекту всегда переключает на «Проекты».
- «Недавние» = плоский список «проект + чат» из стора «Ждут тебя» (`useAttention().items`, без лимита), порядок — max(`updatedAt` статуса, `lastPromptAt`). Модель — `buildRecentChats` (`sidebar/utils/recentChats.ts`), хук — `hooks/useRecentChats.ts`, вид — `RecentChatsList.tsx`. Чатов без записи статуса (терминал, давно не тронутые) там нет — только в «Проектах».
- Время файла (`lastActivity`) для порядка не брать: живой процесс CLI трогает файл и перемешивает список.
- ✕ в «Недавних» = архив сразу (`api.deleteSession(id,false)`), 6 с «Вернуть» (`api.restoreSession`); состояние — редьюсер `recentCloseReducer` (`closedIds` чистится `sync`, когда сервер перестал отдавать чат). Архив из окна и возврат из «Архива» зовут `attentionStore.refresh()`.
- Подписка на весь стор статусов — только во вкладке «Недавние» (`recentStoreSource`), иначе каждый статус перерисовывает весь сайдбар.
- Порядок чатов внутри проекта (`neo3-session-sort`) — кнопка-значок `SessionSortToggle` во вкладке «Проекты»; слово «Недавние» в шапке одно.
- Старый журнал (`buildRecentProjects`, скрытые карточки) на клиенте удалён; серверный `GET|PUT /api/providers/recent-hidden` остался без клиента.
- Тесты: `sidebar/utils/recentChats.test.ts`, `RecentChatsList.render.test.ts`, `SidebarHeader.render.test.ts` — в `npm test`.
```

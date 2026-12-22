/**
 * UI preferences repository.
 *
 * Stores per-user appearance/behavior toggles (theme, shader background,
 * composer/sidebar toggles) as a single JSON blob, so a choice made on one
 * device shows up on every other device instead of being stuck in that one
 * browser's localStorage. Only a fixed allow-list of keys is persisted —
 * this endpoint is not a generic key/value store for arbitrary client state.
 */

import { getConnection } from '@/modules/database/connection.js';

import { MOD_KEYS } from '../../../../shared/mods.js';

export type UiPreferenceValue = string | number | boolean;
export type UiPreferences = Record<string, UiPreferenceValue>;

const ALLOWED_KEYS = new Set([
  'theme',
  'shaderEnabled',
  // JSON-строка вида {"kineticType":"kinetic"} — какая картинка выбрана внутри
  // темы. Хранится строкой, т.к. здесь только плоские значения.
  'themeBackgrounds',
  // Загружена ли своя картинка фона. Сам файл лежит на диске
  // (`~/.cloudcli/theme-bg/<userId>.webp`), здесь только флаг — чтобы клиент
  // знал, рисовать ли её, не дёргая картинку ради проверки существования.
  'customBackground',
  // JSON-строка вида {"glass":{"radius":16,"fontUi":"outfit"}} — ручная
  // подстройка темы из панели твиков, по темам. Строкой по той же причине,
  // что и themeBackgrounds: здесь хранятся только плоские значения.
  'themeTweaks',
  'uiScale',
  'showRawParameters',
  'showThinking',
  'sendByCtrlEnter',
  'sendByDoubleEnter',
  'sidebarVisible',
  // Two-column sidebar layout: Projects rail + Sessions inbox list.
  'sidebarInboxLayout',
  // Desktop Command Board («Домой» grid of active projects + pinnable Pulse panel).
  'homeBoardLayout',
  // JSON string with density, preview toggle, pinned/ordered IDs and Pulse state/width.
  'homeBoardConfig',
  // JSON-строка настроек вкладки «Все сессии»: sinceAt, excludedProjectIds, dismissed.
  'recentFeedConfig',
  'voiceEnabled',
  // «Авто-перенос» включается сам в каждом новом чате (auto-relay module).
  'autoRelayNewChats',
  // «Рабочий стол»: JSON-строка {"enabled":true,"ratio":0.5} — включён ли
  // холст рядом с чатом и какую долю ширины он занимает.
  'workbenchLayout',
  // Выключатели встроенных модов («Настройки → Плагины → Встроенные моды»),
  // включая прежний `subagentCrabs`. Список — в реестре `shared/mods.ts`.
  ...MOD_KEYS,
]);

/** Whether a key may be stored at all (the allow-list stays private to this file). */
export function isUiPreferenceKey(key: string): boolean {
  return ALLOWED_KEYS.has(key);
}

function isPreferenceValue(value: unknown): value is UiPreferenceValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function normalize(value: unknown): UiPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key, entryValue]) => ALLOWED_KEYS.has(key) && isPreferenceValue(entryValue));

  return Object.fromEntries(entries) as UiPreferences;
}

function parseJson(json: string): UiPreferences {
  try {
    return normalize(JSON.parse(json));
  } catch {
    return {};
  }
}

function readJsonUpdatedAt(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
    const value = (parsed as Record<string, unknown>).updatedAt;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  } catch {
    return 0;
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function hasSavedBoardRects(parsed: Record<string, unknown> | null): boolean {
  if (!parsed) return false;
  const rects = parsed.cardRects;
  return Boolean(rects && typeof rects === 'object' && !Array.isArray(rects) && Object.keys(rects as Record<string, unknown>).length > 0);
}

/**
 * Prevents a stale tab or out-of-order PUT from overwriting a newer desktop
 * board layout. Clients that save a newer config stamp a strictly increasing
 * `updatedAt` (ms); an explicit reset also carries a newer `updatedAt`.
 */
export function mergeHomeBoardConfigPreference(
  currentRaw: UiPreferenceValue | undefined,
  incomingRaw: UiPreferenceValue,
): UiPreferenceValue {
  const incomingObj = parseJsonObject(incomingRaw);
  const currentObj = parseJsonObject(currentRaw);
  if (!incomingObj) {
    return currentObj && currentRaw !== undefined ? currentRaw : incomingRaw;
  }
  if (!currentObj || currentRaw === undefined) {
    return incomingRaw;
  }

  const currentTs = readJsonUpdatedAt(currentRaw);
  const incomingTs = readJsonUpdatedAt(incomingRaw);

  if (currentTs > 0 && incomingTs < currentTs) {
    return currentRaw;
  }
  // Protect an existing custom layout from an unversioned (legacy/stale) empty write.
  if (incomingTs === 0 && hasSavedBoardRects(currentObj) && !hasSavedBoardRects(incomingObj)) {
    return currentRaw;
  }

  return incomingRaw;
}

/**
 * Prevents an out-of-order PUT from rolling back a newer recentFeedConfig.
 */
export function mergeTimestampedJsonPreference(
  currentRaw: UiPreferenceValue | undefined,
  incomingRaw: UiPreferenceValue,
): UiPreferenceValue {
  const incomingObj = parseJsonObject(incomingRaw);
  const currentObj = parseJsonObject(currentRaw);
  if (!incomingObj) {
    return currentObj && currentRaw !== undefined ? currentRaw : incomingRaw;
  }
  if (!currentObj || currentRaw === undefined) {
    return incomingRaw;
  }

  const currentTs = readJsonUpdatedAt(currentRaw);
  const incomingTs = readJsonUpdatedAt(incomingRaw);
  if (currentTs > 0 && incomingTs < currentTs) {
    return currentRaw;
  }
  return incomingRaw;
}

export const uiPreferencesDb = {
  /** Returns the stored preferences for a user, or an empty object if unset. */
  getUiPreferences(userId: number): UiPreferences {
    const db = getConnection();
    const row = db
      .prepare('SELECT preferences_json FROM user_ui_preferences WHERE user_id = ?')
      .get(userId) as { preferences_json: string } | undefined;

    return row ? parseJson(row.preferences_json) : {};
  },

  /** Merges the given partial preferences into the stored set and returns the full result. */
  updateUiPreferences(userId: number, partial: unknown): UiPreferences {
    const current = uiPreferencesDb.getUiPreferences(userId);
    const normalizedIncoming = normalize(partial);
    if ('homeBoardConfig' in normalizedIncoming) {
      normalizedIncoming.homeBoardConfig = mergeHomeBoardConfigPreference(
        current.homeBoardConfig,
        normalizedIncoming.homeBoardConfig,
      );
    }
    if ('recentFeedConfig' in normalizedIncoming) {
      normalizedIncoming.recentFeedConfig = mergeTimestampedJsonPreference(
        current.recentFeedConfig,
        normalizedIncoming.recentFeedConfig,
      );
    }
    const next: UiPreferences = { ...current, ...normalizedIncoming };

    const db = getConnection();
    db.prepare(
      `INSERT INTO user_ui_preferences (user_id, preferences_json, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET
         preferences_json = excluded.preferences_json,
         updated_at = CURRENT_TIMESTAMP`
    ).run(userId, JSON.stringify(next));

    return next;
  },

  /** Drops the given keys (back to "never set"); keys outside the allow-list are ignored. */
  removeUiPreferenceKeys(userId: number, keys: string[]): UiPreferences {
    const current = uiPreferencesDb.getUiPreferences(userId);
    const next: UiPreferences = { ...current };
    for (const key of keys) delete next[key];

    getConnection()
      .prepare(
        `INSERT INTO user_ui_preferences (user_id, preferences_json, updated_at)
         VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET
           preferences_json = excluded.preferences_json,
           updated_at = CURRENT_TIMESTAMP`
      )
      .run(userId, JSON.stringify(next));

    return next;
  },
};

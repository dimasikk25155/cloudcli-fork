import React, { createContext, useContext, useState, useEffect, useRef } from 'react';

import { useAuth } from '../components/auth/context/AuthContext';
import { authenticatedFetch } from '../utils/api';
import { applyTweaks, hslTripletToHex, parseTweakMap } from '../utils/themeTweaks';

import {
  claimDeviceTheme,
  migrateLegacyDefaultTheme,
  readDeviceTheme,
  takeAccountTheme,
  writeDeviceTheme,
} from './deviceTheme';
import { deviceOwnsWallpaper, takeAccountWallpaper } from './deviceWallpaper';
import {
  DEFAULT_NEON_VARIANT,
  NEON_VARIANTS,
  migrateThemeId,
  resolveNeonVariant,
} from './themeMigration';

export { DEFAULT_NEON_VARIANT, NEON_VARIANTS };

const ThemeContext = createContext();

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};

// Full app themes ("skins"): each one restyles the whole UI — colours, fonts,
// shape, shadows, density, material and glass — via a `data-theme` attribute on
// <html>. Шесть тем, у каждой свой характер; порядок = порядок в выборе темы.
// Убранные id (gt, editorial, claude и восемь фото-тем) подменяет
// `migrateThemeId` из themeMigration.js — см. начальное состояние `theme`.
export const THEMES = ['ember', 'codex', 'bio', 'neon', 'glass', 'claudeLight', 'newyear', 'firstmail'];

// Тема по умолчанию для новых установок и для всего неизвестного.
export const DEFAULT_THEME = 'codex';

// Подписи в выборе темы. Ключи менять нельзя — они лежат на устройствах,
// в аккаунтах и в именах CSS-блоков.
export const THEME_LABELS = {
  ember: 'Оранжевая',
  codex: 'Графит',
  bio: 'Био',
  neon: 'Неон',
  glass: 'Бирюзовая',
  claudeLight: 'Светлая Claude',
  newyear: 'Новогодняя',
  firstmail: 'Firstmail',
};

// Themes that are light (bright) rather than dark. Each theme decides whether
// the global `dark` class is applied — there is no separate user dark/light
// toggle. Anything not listed here is treated as dark.
// Копия списка живёт в inline-скрипте index.html (тема до первой отрисовки);
// их совпадение сторожит theme-registry.test.ts.
export const LIGHT_THEMES = ['glass', 'claudeLight'];

// Цвет хрома браузера и окна, пока тема не прочиталась из CSS.
const FALLBACK_CHROME_COLOR = { dark: '#141414', light: '#eef2f9' };

/**
 * Фон темы в hex — из её же токена `--background`, чтобы `meta theme-color`,
 * фон до первой отрисовки и окно Electron совпадали с тем, что нарисует CSS.
 */
const readThemeChromeColor = (dark) => {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--background');
    return hslTripletToHex(raw) || (dark ? FALLBACK_CHROME_COLOR.dark : FALLBACK_CHROME_COLOR.light);
  } catch {
    return dark ? FALLBACK_CHROME_COLOR.dark : FALLBACK_CHROME_COLOR.light;
  }
};

// Несколько фонов на одну тему: тема задаёт цвета/шрифты/панели, а фон
// внутри неё выбирается отдельно. Первый вариант в списке — дефолтный.
// Файл варианта — `<тема>-<id>.<ext>`; тема без записи здесь = один фон
// `<тема>.<ext>`, и селектор фона для неё не показывается.
// Фото «Неона» сюда не входят: там фон выбирается вместе с цветом акцента —
// это вариант темы (NEON_VARIANTS в themeMigration.js), а не отдельный список.
export const THEME_BACKGROUNDS = {
  // Живые обои оранжевой темы. С 27.11 только «Биткоин-шоу» в двух версиях
  // (Дима: «оставь тут только откл и 2 версии биткойн шоу, старую и новую»).
  // Прежние клипы (угольки, город, …) и «Автосмена» из списка убраны; сохранённый
  // на устройстве убранный id откатывается на первый пункт (activeBackground).
  // `tall: true` — есть отдельный вертикальный файл `<тема>-<id>-tall.mp4`.
  ember: [
    // ~2 минуты: неподвижный знак ₿ без круга, вокруг сменяются 10 эффектов, склейка без шва.
    // Генератор — scripts/theme-bg/btc_show.py. `rev` — метка версии в адресе:
    // сервер отдаёт /theme-bg с max-age 4 ч, без новой метки браузер крутит старый ролик.
    { id: 'show', label: 'Биткоин-шоу', tall: true, rev: '20261127b' },
    // Первая версия 25.11 (`01aaa71a`): монета в круге. 30.11 сцены с лучами вокруг
    // монеты заменены пятью новыми, всего 10 эффектов — scripts/theme-bg/btc_show_old.py.
    { id: 'show-old', label: 'Биткоин-шоу (старое)', tall: true, rev: '20261130' },
  ],
};

/** Темы, у которых фон — зацикленный ролик, а не фото. */
export const VIDEO_THEMES = ['ember'];
export const isVideoTheme = (themeKey) => VIDEO_THEMES.includes(themeKey);

/** Варианты фона для темы (пустой массив = выбирать не из чего). */
export const backgroundsForTheme = (themeKey) => THEME_BACKGROUNDS[themeKey] || [];

/** Активный вариант фона: неизвестный id откатывается на первый в списке. */
export const activeBackground = (themeKey, variantId) => {
  const variants = backgroundsForTheme(themeKey);
  const fallback = variants[0]?.id;
  if (!fallback) return null;
  return variants.some((variant) => variant.id === variantId) ? variantId : fallback;
};

/** Файл фона: дефолтный вариант живёт под именем самой темы. */
export const backgroundFile = (themeKey, variantId) => {
  const active = activeBackground(themeKey, variantId);
  return !active
    ? `/theme-bg/${themeKey}.jpg`
    : `/theme-bg/${themeKey}-${active}.jpg`;
};

const themedMediaPath = (themeKey, variantId, ext, suffix = '') => {
  const variants = backgroundsForTheme(themeKey);
  const active = activeBackground(themeKey, variantId);
  const rev = variants.find((variant) => variant.id === active)?.rev;
  const tail = `${suffix}.${ext}${rev ? `?v=${rev}` : ''}`;
  return !active
    ? `/theme-bg/${themeKey}${tail}`
    : `/theme-bg/${themeKey}-${active}${tail}`;
};

/** Ролик живых обоев (десктоп / альбом). */
export const videoFile = (themeKey, variantId) => themedMediaPath(themeKey, variantId, 'mp4');

/** Постер того же ролика. */
export const videoPosterFile = (themeKey, variantId) => themedMediaPath(themeKey, variantId, 'jpg');

/** Вертикальный ролик, если у варианта есть `tall`. Иначе null — телефон берёт широкий. */
export const videoTallFile = (themeKey, variantId) => {
  const active = activeBackground(themeKey, variantId);
  const meta = backgroundsForTheme(themeKey).find((variant) => variant.id === active);
  if (!meta?.tall) return null;
  return themedMediaPath(themeKey, variantId, 'mp4', '-tall');
};

export const videoTallPosterFile = (themeKey, variantId) => {
  const active = activeBackground(themeKey, variantId);
  const meta = backgroundsForTheme(themeKey).find((variant) => variant.id === active);
  if (!meta?.tall) return null;
  return themedMediaPath(themeKey, variantId, 'jpg', '-tall');
};

/** Значение выпадашки «Фон»: выкл + живые обои текущей темы. */
export const LIVE_WALLPAPER_OFF = 'off';
/** Отдельный пункт: ролики сами идут по кругу. Выбранный клип при этом не трогаем. */
export const LIVE_WALLPAPER_AUTO = 'auto';

export const isAutoWallpaper = (variantId) => variantId === LIVE_WALLPAPER_AUTO;

/** Клипы, которые реально крутятся. «Автосмена» и «Отключить» сюда не входят. */
export const wallpaperClipIds = (themeKey) =>
  backgroundsForTheme(themeKey).map((variant) => variant.id);

export const liveWallpaperSelectValue = (shaderEnabled, variantId, themeKey) => {
  if (!shaderEnabled) return LIVE_WALLPAPER_OFF;
  if (isAutoWallpaper(variantId)) return LIVE_WALLPAPER_AUTO;
  return activeBackground(themeKey, variantId) || LIVE_WALLPAPER_OFF;
};

/**
 * Следующий ролик в круге автосмены.
 * «Отключить» и «Автосмена» в круг не входят — это не картинки.
 * Неизвестный id откатывается на первый, с последнего прыгает на первый.
 */
export const nextLiveWallpaperId = (themeKey, variantId) => {
  const ids = wallpaperClipIds(themeKey);
  if (ids.length === 0) return null;
  const current = ids.includes(variantId) ? variantId : ids[0];
  const idx = Math.max(0, ids.indexOf(current));
  return ids[(idx + 1) % ids.length];
};

// Масштаб интерфейса в процентах. Всё приложение свёрстано в rem, поэтому
// корневой font-size тянет за собой и текст, и отступы, и иконки — в отличие от
// зума браузера, который на скриншотах даёт замыленные границы и рвёт фиксы.
// Нужен на проекторе (зал читает с задних рядов) и на больших мониторах.
export const UI_SCALES = [100, 125, 150, 175];
export const DEFAULT_UI_SCALE = 100;
const BASE_ROOT_FONT_SIZE_PX = 16;

// Backwards-compatible aliases (older code referred to these as shader variants).
export const SHADER_VARIANTS = THEMES;
export const SHADER_VARIANT_LABELS = THEME_LABELS;

/** Разбор сохранённой карты «тема → выбранный фон» (localStorage или сервер). */
const parseBackgroundMap = (raw) => {
  if (typeof raw !== 'string' || !raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(([themeKey, variantId]) =>
        typeof variantId === 'string'
        // «Автосмены» в списке больше нет: сохранённый `auto` отбрасываем,
        // и устройство встаёт на первый ролик.
        && backgroundsForTheme(themeKey).some((variant) => variant.id === variantId)
      )
    );
  } catch {
    return {};
  }
};

export const ThemeProvider = ({ children }) => {
  // Фон (вкл/выкл и ролик) свой на каждом устройстве — deviceWallpaper.js.
  // Решается по localStorage ДО первого рендера: потом провайдер сам пишет `shaderBg`.
  const wallpaperOwned = useRef(null);
  if (wallpaperOwned.current === null) {
    wallpaperOwned.current = deviceOwnsWallpaper(localStorage);
  }
  // Показывать ли фон вообще (opt-out). Историческое имя ключа `shaderBg`
  // осталось с тех пор, когда фон был только WebGL-шейдером — не переименовано,
  // чтобы у существующих пользователей не сбросился их выбор.
  const [shaderEnabled, setShaderEnabledRaw] = useState(() => {
    const saved = localStorage.getItem('shaderBg');
    return saved === null ? true : saved === 'on';
  });
  // Какая картинка выбрана внутри темы: { [themeKey]: variantId }. Хранится
  // по темам, чтобы выбор не слетал при переключении туда-обратно.
  const [themeBackgrounds, setThemeBackgroundsRaw] = useState(
    () => parseBackgroundMap(localStorage.getItem('themeBackgrounds'))
  );
  // Какой клип сейчас на экране в режиме «Автосмена». В аккаунт не пишем —
  // там лежит сам флаг `auto`, а курсор живёт только в этой вкладке.
  const [cycleCursor, setCycleCursor] = useState(
    () => wallpaperClipIds(DEFAULT_THEME)[0] || 'current'
  );
  // Ручная подстройка тем: { [themeKey]: { radius, fontUi, blur, … } }. Живёт
  // рядом с themeBackgrounds и по тем же правилам — localStorage для мгновенной
  // отрисовки, аккаунт для переноса между устройствами.
  // Записи убранных тем отбрасываются при чтении: у новых тем другие исходные
  // значения, старые поправки к ним не подходят.
  const [themeTweaks, setThemeTweaksRaw] = useState(
    () => parseTweakMap(localStorage.getItem('themeTweaks'), THEMES)
  );
  const [uiScale, setUiScaleRaw] = useState(() => {
    const saved = Number(localStorage.getItem('uiScale'));
    return UI_SCALES.includes(saved) ? saved : DEFAULT_UI_SCALE;
  });
  // Тема и вариант «Неона» читаются одним куском: убранная фото-тема приносит
  // с собой и тему (`neon`), и вариант. Обычно подмену уже сделал inline-скрипт
  // index.html; здесь — та же таблица на случай, если он не отработал.
  const [initialTheme] = useState(() => {
    // Тема по умолчанию, которую в прошлый запуск записал сам код, своей не
    // считается (deviceTheme.js): с ней устройство стартует так же, как пустое.
    const saved = readDeviceTheme(localStorage);
    const migrated = migrateThemeId(saved || DEFAULT_THEME);
    return {
      theme: migrated.theme,
      neonVariant: migrated.neonVariant || resolveNeonVariant(localStorage.getItem('neonVariant')),
    };
  });
  const [theme, setThemeRaw] = useState(initialTheme.theme);
  // Вариант «Неона» (цвет акцента + фото). Свой на каждом устройстве: живёт
  // только в localStorage, в аккаунт не уходит.
  const [neonVariant, setNeonVariantRaw] = useState(initialTheme.neonVariant);
  // Своя картинка фона: флаг «загружена» синкается через настройки аккаунта,
  // сам файл лежит на сервере. `customBackgroundVersion` растёт при каждой
  // перезаписи — иначе браузер показал бы старую картинку из кэша.
  const [customBackground, setCustomBackgroundRaw] = useState(
    () => localStorage.getItem('customBackground') === 'on'
  );
  const [customBackgroundVersion, setCustomBackgroundVersion] = useState(0);
  const [customBackgroundUrl, setCustomBackgroundUrl] = useState(null);
  // Токен входа: его смена (вход через форму) — повод перечитать настройки аккаунта.
  const { token } = useAuth();

  // The active theme decides whether the app is dark or light.
  const isDarkMode = !LIGHT_THEMES.includes(theme);

  // Account-wide defaults, applied on top of whatever localStorage had.
  // Исключение — тема: она своя на каждом устройстве, аккаунт даёт её только
  // новому устройству (takeAccountTheme). Uses the raw setters so this doesn't
  // itself trigger a sync-back PUT.
  // Читаются при монтировании и ещё раз при смене токена: провайдер стоит выше
  // экрана входа, на новом устройстве первый запрос уходит без токена и не
  // проходит — настройки аккаунта (и его тема) приходят после входа через форму.
  useEffect(() => {
    let cancelled = false;
    authenticatedFetch('/api/settings/ui-preferences')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data?.preferences) {
          return;
        }
        const {
          theme: savedTheme,
          shaderEnabled: savedShaderEnabled,
          uiScale: savedUiScale,
          themeBackgrounds: savedBackgrounds,
        } = data.preferences;
        // Тема своя на каждом устройстве: аккаунт даёт её один раз — устройству,
        // где тему ещё не выбирал человек. Записанная кодом тема по умолчанию
        // своей не считается.
        const fromAccount = takeAccountTheme(localStorage, savedTheme);
        if (fromAccount.apply) {
          setThemeRaw(fromAccount.theme);
          // Вариант диктует только убранная фото-тема.
          if (fromAccount.neonVariant) {
            setNeonVariantRaw(fromAccount.neonVariant);
          }
        } else {
          const migratedDefault = migrateLegacyDefaultTheme(localStorage, savedTheme);
          if (migratedDefault.apply) {
            setThemeRaw(migratedDefault.theme);
          }
        }
        // Фон аккаунта — только новому устройству: выключатель на айфоне
        // не гасит фон на Windows и наоборот.
        const backgrounds = parseBackgroundMap(savedBackgrounds);
        const wallpaper = takeAccountWallpaper({
          deviceOwned: wallpaperOwned.current,
          accountEnabled: savedShaderEnabled,
          accountBackgrounds: backgrounds,
        });
        if (wallpaper.applyEnabled) {
          setShaderEnabledRaw(savedShaderEnabled);
        }
        if (wallpaper.applyBackgrounds) {
          setThemeBackgroundsRaw(backgrounds);
        }
        if (wallpaper.applyEnabled || wallpaper.applyBackgrounds) {
          wallpaperOwned.current = true;
        }
        if (UI_SCALES.includes(Number(savedUiScale))) {
          setUiScaleRaw(Number(savedUiScale));
        }
        const tweaks = parseTweakMap(data.preferences.themeTweaks, THEMES);
        if (Object.keys(tweaks).length > 0) {
          setThemeTweaksRaw(tweaks);
        }
        if (typeof data.preferences.customBackground === 'boolean') {
          setCustomBackgroundRaw(data.preferences.customBackground);
        }
      })
      .catch((error) => {
        console.warn('Failed to load account theme preferences:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    localStorage.setItem('shaderBg', shaderEnabled ? 'on' : 'off');
  }, [shaderEnabled]);

  useEffect(() => {
    localStorage.setItem('themeBackgrounds', JSON.stringify(themeBackgrounds));
  }, [themeBackgrounds]);

  // Картинка фона отдаётся с авторизацией, поэтому в CSS `url()` её не
  // подставить: тянем блобом и живём на object-URL, как чат делает с
  // вложениями. Старый URL обязательно отзываем, иначе утечёт память.
  useEffect(() => {
    localStorage.setItem('customBackground', customBackground ? 'on' : 'off');
    if (!customBackground) {
      setCustomBackgroundUrl(null);
      return undefined;
    }

    let cancelled = false;
    let objectUrl = null;
    authenticatedFetch('/api/settings/ui-preferences/background')
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) {
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setCustomBackgroundUrl(objectUrl);
      })
      .catch((error) => {
        console.warn('Failed to load custom background:', error);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [customBackground, customBackgroundVersion]);

  // Масштаб задаём корневым font-size: вся вёрстка в rem подхватывает его сама.
  useEffect(() => {
    document.documentElement.style.fontSize = `${(BASE_ROOT_FONT_SIZE_PX * uiScale) / 100}px`;
    localStorage.setItem('uiScale', String(uiScale));
  }, [uiScale]);

  // The active theme drives both its `data-theme` attribute and the global
  // `dark` class + browser chrome, so light themes flip everything at once.
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    // Первая запись на пустое устройство помечается как сделанная кодом:
    // тему по умолчанию человек не выбирал, аккаунт ещё может дать свою.
    writeDeviceTheme(localStorage, theme);
    // Атрибут варианта есть только у «Неона»: его читают блоки
    // `[data-theme='neon'][data-theme-variant='…']` в index.css.
    // Вариант записывается на устройство, только пока «Неон» активен: иначе
    // значение по умолчанию легло бы в localStorage при первом же запуске, и
    // новое устройство уже не взяло бы вариант убранной фото-темы из аккаунта.
    if (theme === 'neon') {
      root.setAttribute('data-theme-variant', neonVariant);
      localStorage.setItem('neonVariant', neonVariant);
    } else {
      root.removeAttribute('data-theme-variant');
    }
    // Ручная подстройка хранится по темам — снимаем чужую, накладываем свою.
    applyTweaks(theme, themeTweaks);

    const dark = !LIGHT_THEMES.includes(theme);
    root.classList.toggle('dark', dark);
    localStorage.setItem('theme', dark ? 'dark' : 'light');

    const statusBarMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (statusBarMeta) {
      statusBarMeta.setAttribute('content', dark ? 'black-translucent' : 'default');
    }

    // Цвет берётся из темы: inline-скрипт index.html на следующем старте
    // красит им страницу до загрузки CSS, Electron — окно до загрузки страницы.
    const chromeColor = readThemeChromeColor(dark);
    localStorage.setItem('appThemeColor', chromeColor);
    root.style.backgroundColor = chromeColor;
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', chromeColor);
    }
    try {
      window.neo3Desktop?.notifyThemeChanged?.({ isDark: dark, background: chromeColor });
    } catch {
      // Мост Electron есть только в настольном приложении; в браузере — тишина.
    }
    // themeTweaks в зависимостях: без него ползунок применялся бы только при
    // следующей смене темы, то есть «ничего не происходит». neonVariant — по той
    // же причине: вариант меняет акцент, а с ним и цвет хрома окна.
  }, [theme, themeTweaks, neonVariant]);

  // Выбор фона — этого устройства. В аккаунт он уходит только как стартовое
  // значение для нового устройства; другие устройства его не перечитывают.
  const setShaderEnabled = (next) => {
    wallpaperOwned.current = true;
    setShaderEnabledRaw(next);
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ shaderEnabled: next }),
    }).catch((error) => {
      console.warn('Failed to sync shader preference to account:', error);
    });
  };

  const setTheme = (next) => {
    // Выбор человека: с этого момента тема устройства своя, аккаунт её не тронет.
    claimDeviceTheme(localStorage);
    setThemeRaw(next);
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ theme: next }),
    }).catch((error) => {
      console.warn('Failed to sync theme preference to account:', error);
    });
  };

  // Вариант «Неона» меняет атрибут, акцент и фото сразу, без перезагрузки.
  // В аккаунт не пишется: тема и её вариант — свои на каждом устройстве.
  const setNeonVariant = (next) => {
    const variant = resolveNeonVariant(next);
    setNeonVariantRaw(variant);
    // Явный выбор запоминается сразу, даже если «Неон» сейчас не активен.
    localStorage.setItem('neonVariant', variant);
  };

  // Подстройка одной темы. Пустой объект убирает тему из карты целиком, иначе
  // «сброс» оставлял бы за собой мусор вида {"glass":{}} и синкал его.
  const tweakSyncTimer = useRef(null);
  const setThemeTweaks = (themeKey, tweaks) => {
    const next = { ...themeTweaks };
    if (!tweaks || Object.keys(tweaks).length === 0) {
      delete next[themeKey];
    } else {
      next[themeKey] = tweaks;
    }
    setThemeTweaksRaw(next);
    const serialized = JSON.stringify(next);
    localStorage.setItem('themeTweaks', serialized);
    // Ползунок отдаёт значение на КАЖДЫЙ кадр перетаскивания, а пресет —
    // ещё и на каждый кадр анимации. Без задержки это десятки PUT в секунду;
    // аккаунту нужно только то значение, на котором палец остановился.
    // Локальное состояние и localStorage при этом обновляются сразу, поэтому
    // картинка не ждёт сеть.
    if (tweakSyncTimer.current) {
      clearTimeout(tweakSyncTimer.current);
    }
    tweakSyncTimer.current = setTimeout(() => {
      authenticatedFetch('/api/settings/ui-preferences', {
        method: 'PUT',
        // Карта уезжает строкой: сервер хранит только плоские значения.
        body: JSON.stringify({ themeTweaks: serialized }),
      }).catch((error) => {
        console.warn('Failed to sync theme tweaks to account:', error);
      });
    }, 400);
  };

  // Ролики меняются каждые ~14 с. Писать это в аккаунт на каждый стык —
  // десятки PUT в час. Локально (экран + localStorage) меняем сразу,
  // на сервер откладываем: явный выбор в настройках — сразу, круг — пауза.
  const backgroundSyncTimer = useRef(null);
  const persistBackgrounds = (next, { debounce = false } = {}) => {
    const send = () => {
      authenticatedFetch('/api/settings/ui-preferences', {
        method: 'PUT',
        body: JSON.stringify({ themeBackgrounds: JSON.stringify(next) }),
      }).catch((error) => {
        console.warn('Failed to sync theme background preference to account:', error);
      });
    };
    if (backgroundSyncTimer.current) {
      clearTimeout(backgroundSyncTimer.current);
      backgroundSyncTimer.current = null;
    }
    if (!debounce) {
      send();
      return;
    }
    backgroundSyncTimer.current = setTimeout(send, 8000);
  };

  const setThemeBackground = (themeKey, variantId) => {
    wallpaperOwned.current = true;
    const next = { ...themeBackgrounds, [themeKey]: variantId };
    setThemeBackgroundsRaw(next);
    persistBackgrounds(next);
  };

  /**
   * Один селектор «Фон»: выкл / автосмена / текущий / угольки / … .
   * `off` гасит картинку. `auto` крутит клипы по кругу. Любой другой id
   * включает фон и оставляет выбранный ролик на месте.
   * Свой загруженный снимок при выборе штатного не трогаем — его снимает
   * отдельная кнопка «Вернуть штатный».
   */
  const setLiveWallpaper = (value) => {
    if (value === LIVE_WALLPAPER_OFF) {
      setShaderEnabled(false);
      return;
    }
    if (!shaderEnabled) {
      setShaderEnabled(true);
    }
    if (value === LIVE_WALLPAPER_AUTO) {
      const clips = wallpaperClipIds(theme);
      const current = themeBackgrounds[theme];
      setCycleCursor(clips.includes(current) ? current : (clips[0] || 'current'));
    }
    setThemeBackground(theme, value);
  };

  const cycleLiveWallpaper = () => {
    if (!shaderEnabled) {
      setShaderEnabled(true);
      return;
    }
    if (!isAutoWallpaper(themeBackgrounds[theme])) return;
    const nextId = nextLiveWallpaperId(theme, cycleCursor);
    if (!nextId) return;
    setCycleCursor(nextId);
  };

  /**
   * Заливает картинку с устройства и включает свой фон. Возвращает промис,
   * чтобы кнопка в настройках могла показать ошибку словами, а не молча
   * ничего не сделать.
   */
  const uploadCustomBackground = async (file) => {
    const form = new FormData();
    form.append('background', file);
    const response = await authenticatedFetch('/api/settings/ui-preferences/background', {
      method: 'POST',
      body: form,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Не удалось загрузить фон');
    }
    setCustomBackgroundRaw(true);
    setCustomBackgroundVersion((version) => version + 1);
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ customBackground: true }),
    }).catch((error) => {
      console.warn('Failed to sync custom background flag to account:', error);
    });
  };

  /** Возвращает штатный фон темы: файл на сервере удаляется, флаг гаснет. */
  const clearCustomBackground = async () => {
    await authenticatedFetch('/api/settings/ui-preferences/background', { method: 'DELETE' })
      .catch((error) => {
        console.warn('Failed to delete custom background:', error);
      });
    setCustomBackgroundRaw(false);
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ customBackground: false }),
    }).catch((error) => {
      console.warn('Failed to sync custom background flag to account:', error);
    });
  };

  const setUiScale = (next) => {
    const normalized = UI_SCALES.includes(Number(next)) ? Number(next) : DEFAULT_UI_SCALE;
    setUiScaleRaw(normalized);
    authenticatedFetch('/api/settings/ui-preferences', {
      method: 'PUT',
      body: JSON.stringify({ uiScale: normalized }),
    }).catch((error) => {
      console.warn('Failed to sync UI scale preference to account:', error);
    });
  };

  const value = {
    isDarkMode,
    // No-op kept for backward compatibility with any lingering callers.
    toggleDarkMode: () => {},
    shaderEnabled,
    setShaderEnabled,
    toggleShader: () => setShaderEnabled(!shaderEnabled),
    // Full app theme.
    theme,
    setTheme,
    // Вариант «Неона»: цвет акцента + фото (id из NEON_VARIANTS).
    neonVariant,
    setNeonVariant,
    // Выбор картинки внутри темы.
    themeBackgrounds,
    setThemeBackground,
    setLiveWallpaper,
    cycleLiveWallpaper,
    backgroundVariant: themeBackgrounds[theme] || backgroundsForTheme(theme)[0]?.id,
    playingVariant: isAutoWallpaper(themeBackgrounds[theme])
      ? (wallpaperClipIds(theme).includes(cycleCursor)
        ? cycleCursor
        : wallpaperClipIds(theme)[0])
      : (activeBackground(theme, themeBackgrounds[theme]) || wallpaperClipIds(theme)[0]),
    liveWallpaperAuto: shaderEnabled && isAutoWallpaper(themeBackgrounds[theme]),
    // Ручная подстройка темы (панель твиков).
    themeTweaks,
    setThemeTweaks,
    activeTweaks: themeTweaks[theme] || {},
    // Свой фон с устройства.
    customBackground,
    customBackgroundUrl,
    uploadCustomBackground,
    clearCustomBackground,
    // Масштаб интерфейса (проектор, большие экраны).
    uiScale,
    setUiScale,
    // Backwards-compatible aliases.
    shaderVariant: theme,
    setShaderVariant: setTheme,
  };

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};

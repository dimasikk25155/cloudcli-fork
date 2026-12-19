import { ArrowRightLeft, Columns2, Image as ImageIcon, LayoutGrid, Palette, Sparkles, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUiPreferences } from '../../../hooks/useUiPreferences';
import { useSidebarFontScale } from '../../sidebar/hooks/useSidebarFontScale';
import {
  SIDEBAR_FONT_SCALE_DEFAULT,
  SIDEBAR_FONT_SCALE_MAX,
  SIDEBAR_FONT_SCALE_MIN,
  SIDEBAR_FONT_SCALE_STEP,
} from '../../sidebar/utils/sidebarFontScale';

import {
  useTheme,
  backgroundsForTheme,
  isVideoTheme,
  LIVE_WALLPAPER_OFF,
  liveWallpaperSelectValue,
} from '../../../contexts/ThemeContext';
import ThemePicker from '../../settings/view/tabs/ThemePicker';
import LanguageSelector from '../../../shared/view/ui/LanguageSelector';
import {
  INPUT_SETTING_TOGGLES,
  SETTING_ROW_CLASS,
  TOOL_DISPLAY_TOGGLES,
} from '../constants';
import type {
  PreferenceToggleItem,
  PreferenceToggleKey,
  QuickSettingsPreferences,
} from '../types';

import type { AutoRelayControl } from '../../relay/useAutoRelay';

import QuickSettingsSection from './QuickSettingsSection';
import QuickSettingsToggleRow from './QuickSettingsToggleRow';

type QuickSettingsContentProps = {
  isDarkMode: boolean;
  isMobile?: boolean;
  preferences: QuickSettingsPreferences;
  onPreferenceChange: (key: PreferenceToggleKey, value: boolean) => void;
  /** «Авто-перенос» of the open chat; null when no chat is open. */
  autoRelay?: AutoRelayControl | null;
  autoRelayNewChats?: boolean;
  onAutoRelayNewChatsChange?: (value: boolean) => void;
  /** «Перенести» in «Встроенные моды»; false → no «Авто-перенос» section. */
  showAutoRelay?: boolean;
};

export default function QuickSettingsContent({
  isDarkMode,
  isMobile = false,
  preferences,
  onPreferenceChange,
  autoRelay = null,
  autoRelayNewChats = false,
  onAutoRelayNewChatsChange,
  showAutoRelay = true,
}: QuickSettingsContentProps) {
  const { t } = useTranslation('settings');
  const {
    shaderEnabled,
    setShaderEnabled,
    theme,
    setTheme,
    neonVariant,
    setNeonVariant,
    backgroundVariant,
    setThemeBackground,
    setLiveWallpaper,
  } = useTheme();
  const { preferences: uiPreferences, setPreference: setUiPreference } = useUiPreferences();
  const { fontScale, setFontScale, resetFontScale } = useSidebarFontScale();
  // Селектор картинки показываем только там, где есть из чего выбирать.
  const backgroundVariants = shaderEnabled ? backgroundsForTheme(theme) : [];
  const liveWallpaperTheme = isVideoTheme(theme);
  const liveWallpaperValue = liveWallpaperSelectValue(shaderEnabled, backgroundVariant, theme);
  const inputSettingToggles = INPUT_SETTING_TOGGLES
    .filter(({ key }) => preferences.voiceEnabled || key !== 'voiceEnabled')
    // Двойной Enter имеет смысл только там, где есть настоящая клавиатура.
    .filter(({ desktopOnly }) => !desktopOnly || !isMobile);

  const renderToggleRows = (items: PreferenceToggleItem[]) => (
    items.map(({ key, labelKey, icon }) => (
      <QuickSettingsToggleRow
        key={key}
        label={t(labelKey)}
        icon={icon}
        checked={preferences[key]}
        onCheckedChange={(value) => onPreferenceChange(key, value)}
      />
    ))
  );

  return (
    <div className="flex-1 space-y-6 overflow-y-auto overflow-x-hidden bg-background p-4">
      <QuickSettingsSection title={t('quickSettings.sections.appearance')}>
        <div className="space-y-2">
          <span className="flex items-center gap-2 px-1 text-sm text-foreground">
            <Palette className="h-4 w-4 text-muted-foreground" />
            {t('quickSettings.theme')}
          </span>
          <ThemePicker
            compact
            theme={theme}
            neonVariant={neonVariant}
            onThemeChange={setTheme}
            onNeonVariantChange={setNeonVariant}
          />
        </div>
        {liveWallpaperTheme ? (
          <div className={SETTING_ROW_CLASS}>
            <span className="flex items-center gap-2 text-sm text-foreground">
              <ImageIcon className="h-4 w-4 text-muted-foreground" />
              {t('appearanceSettings.liveWallpaper.label', { defaultValue: 'Background' })}
            </span>
            <select
              value={liveWallpaperValue}
              onChange={(event) => setLiveWallpaper(event.target.value)}
              className="rounded-md border border-border bg-card px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value={LIVE_WALLPAPER_OFF}>
                {t('appearanceSettings.liveWallpaper.off', { defaultValue: 'Off' })}
              </option>
              {backgroundsForTheme(theme).map((variant: { id: string; label: string }) => (
                <option key={variant.id} value={variant.id}>
                  {variant.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <>
            {backgroundVariants.length > 1 && (
              <div className={SETTING_ROW_CLASS}>
                <span className="flex items-center gap-2 text-sm text-foreground">
                  <ImageIcon className="h-4 w-4 text-muted-foreground" />
                  {t('quickSettings.themeBackground')}
                </span>
                <select
                  value={backgroundVariant}
                  onChange={(event) => setThemeBackground(theme, event.target.value)}
                  className="rounded-md border border-border bg-card px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {backgroundVariants.map((variant: { id: string; label: string }) => (
                    <option key={variant.id} value={variant.id}>
                      {variant.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <QuickSettingsToggleRow
              label={t('quickSettings.showBackground')}
              icon={ImageIcon}
              checked={shaderEnabled}
              onCheckedChange={setShaderEnabled}
            />
          </>
        )}
        <LanguageSelector compact />
        <QuickSettingsToggleRow
          label={t('appearanceSettings.sidebarInboxLayout.label', {
            defaultValue: 'Две колонки (Проекты → Сессии)',
          })}
          icon={Columns2}
          checked={uiPreferences.sidebarInboxLayout}
          onCheckedChange={(checked) => setUiPreference('sidebarInboxLayout', checked)}
        />
        <QuickSettingsToggleRow
          label={t('appearanceSettings.homeBoardLayout.label', {
            defaultValue: 'Командная доска и Пульс',
          })}
          icon={LayoutGrid}
          checked={uiPreferences.homeBoardLayout}
          onCheckedChange={(checked) => setUiPreference('homeBoardLayout', checked)}
        />
        <div className="space-y-2 rounded-lg border border-transparent bg-muted/60 p-3">
          <div className="flex items-center justify-between gap-2 text-sm text-foreground">
            <span className="flex items-center gap-2">
              <Type className="h-4 w-4 text-muted-foreground" />
              Размер текста сайдбара
            </span>
            <div className="flex items-center gap-2">
              {fontScale !== SIDEBAR_FONT_SCALE_DEFAULT && (
                <button
                  type="button"
                  onClick={resetFontScale}
                  className="text-xs text-primary hover:underline"
                >
                  Сброс
                </button>
              )}
              <span className="text-xs font-medium tabular-nums text-muted-foreground">
                {fontScale}%
              </span>
            </div>
          </div>
          <input
            type="range"
            min={SIDEBAR_FONT_SCALE_MIN}
            max={SIDEBAR_FONT_SCALE_MAX}
            step={SIDEBAR_FONT_SCALE_STEP}
            value={fontScale}
            onChange={(event) => setFontScale(Number(event.target.value))}
            aria-label="Размер текста сайдбара"
            className="w-full cursor-pointer accent-primary"
          />
        </div>
      </QuickSettingsSection>

      <QuickSettingsSection title={t('quickSettings.sections.toolDisplay')}>
        {renderToggleRows(TOOL_DISPLAY_TOGGLES)}
      </QuickSettingsSection>

      {showAutoRelay && (
        <QuickSettingsSection title="Авто-перенос">
          {autoRelay && (
            <QuickSettingsToggleRow
              label="Этот чат"
              icon={ArrowRightLeft}
              checked={Boolean(autoRelay.status?.enabled)}
              onCheckedChange={autoRelay.setEnabled}
            />
          )}
          {onAutoRelayNewChatsChange && (
            <QuickSettingsToggleRow
              label="Включать в новых чатах"
              icon={Sparkles}
              checked={autoRelayNewChats}
              onCheckedChange={onAutoRelayNewChatsChange}
            />
          )}
          <p className="ml-3 text-xs text-muted-foreground">
            Чат разросся — агент сам соберёт записку и продолжит в новом чате
          </p>
        </QuickSettingsSection>
      )}

      <QuickSettingsSection title={t('quickSettings.sections.inputSettings')}>
        {renderToggleRows(inputSettingToggles)}
        <p className="ml-3 text-xs text-muted-foreground">
          {t('quickSettings.sendByCtrlEnterDescription')}
        </p>
        {!isMobile && (
          <p className="ml-3 text-xs text-muted-foreground">
            {t('quickSettings.sendByDoubleEnterDescription')}
          </p>
        )}
      </QuickSettingsSection>
    </div>
  );
}

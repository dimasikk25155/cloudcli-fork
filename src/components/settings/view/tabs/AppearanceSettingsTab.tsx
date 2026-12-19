import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { CodeEditorSettingsState, ProjectSortOrder } from '../../types/types';
import LanguageSelector from '../../../../shared/view/ui/LanguageSelector';
import {
  useTheme,
  UI_SCALES,
  backgroundsForTheme,
  isVideoTheme,
  LIVE_WALLPAPER_OFF,
  liveWallpaperSelectValue,
} from '../../../../contexts/ThemeContext';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';
import { useUiPreferences } from '../../../../hooks/useUiPreferences';

import SettingsProfileSection from './profile/SettingsProfileSection';
import ThemePicker from './ThemePicker';
import ThemeTweakPanel from './ThemeTweakPanel';

type AppearanceSettingsTabProps = {
  projectSortOrder: ProjectSortOrder;
  onProjectSortOrderChange: (value: ProjectSortOrder) => void;
  codeEditorSettings: CodeEditorSettingsState;
  onCodeEditorWordWrapChange: (value: boolean) => void;
  onCodeEditorShowMinimapChange: (value: boolean) => void;
  onCodeEditorLineNumbersChange: (value: boolean) => void;
  onCodeEditorFontSizeChange: (value: string) => void;
};

export default function AppearanceSettingsTab({
  projectSortOrder,
  onProjectSortOrderChange,
  codeEditorSettings,
  onCodeEditorWordWrapChange,
  onCodeEditorShowMinimapChange,
  onCodeEditorLineNumbersChange,
  onCodeEditorFontSizeChange,
}: AppearanceSettingsTabProps) {
  const { t } = useTranslation('settings');
  const {
    shaderEnabled,
    setShaderEnabled,
    theme,
    setTheme,
    neonVariant,
    setNeonVariant,
    uiScale,
    setUiScale,
    backgroundVariant,
    setThemeBackground,
    setLiveWallpaper,
    customBackground,
    uploadCustomBackground,
    clearCustomBackground,
  } = useTheme();
  const { preferences, setPreference } = useUiPreferences();
  const backgroundVariants = shaderEnabled ? backgroundsForTheme(theme) : [];
  const liveWallpaperTheme = isVideoTheme(theme);
  const liveWallpaperValue = liveWallpaperSelectValue(shaderEnabled, backgroundVariant, theme);
  const backgroundInputRef = useRef<HTMLInputElement>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [backgroundError, setBackgroundError] = useState<string | null>(null);

  const handleBackgroundFile = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    setBackgroundBusy(true);
    setBackgroundError(null);
    try {
      await uploadCustomBackground(file);
    } catch (error) {
      setBackgroundError(error instanceof Error ? error.message : 'Не удалось загрузить фон');
    } finally {
      setBackgroundBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <SettingsSection title={t('appearanceSettings.theme.title')}>
        <SettingsCard divided>
          <div className="space-y-3 px-4 py-3.5 md:py-4">
            <div className="min-w-0">
              <div className="text-sm font-medium text-foreground">
                {t('appearanceSettings.theme.label')}
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">
                {t('appearanceSettings.theme.description')}
              </div>
            </div>
            <ThemePicker
              theme={theme}
              neonVariant={neonVariant}
              onThemeChange={setTheme}
              onNeonVariantChange={setNeonVariant}
            />
          </div>

          {liveWallpaperTheme ? (
            <SettingsRow
              label={t('appearanceSettings.liveWallpaper.label', { defaultValue: 'Background' })}
              description={t('appearanceSettings.liveWallpaper.description', {
                defaultValue: 'Off removes the picture. Any other item stays as picked.',
              })}
            >
              <select
                value={liveWallpaperValue}
                onChange={(event) => setLiveWallpaper(event.target.value)}
                className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground touch-manipulation focus:border-primary focus:ring-1 focus:ring-primary md:w-44"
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
            </SettingsRow>
          ) : (
            <>
              {backgroundVariants.length > 1 && (
                <SettingsRow
                  label={t('appearanceSettings.themeBackground.label')}
                  description={t('appearanceSettings.themeBackground.description')}
                >
                  <select
                    value={backgroundVariant}
                    onChange={(event) => setThemeBackground(theme, event.target.value)}
                    className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground touch-manipulation focus:border-primary focus:ring-1 focus:ring-primary md:w-44"
                  >
                    {backgroundVariants.map((variant: { id: string; label: string }) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.label}
                      </option>
                    ))}
                  </select>
                </SettingsRow>
              )}

              <SettingsRow
                label={t('appearanceSettings.showBackground.enable.label')}
                description={t('appearanceSettings.showBackground.enable.description')}
              >
                <SettingsToggle
                  checked={shaderEnabled}
                  onChange={setShaderEnabled}
                  ariaLabel={t('appearanceSettings.showBackground.enable.label')}
                />
              </SettingsRow>
            </>
          )}

          <SettingsRow
            label={t('appearanceSettings.customBackground.label', { defaultValue: 'Your own background' })}
            description={t('appearanceSettings.customBackground.description', {
              defaultValue: 'A picture from your device, shared across all your devices. Replaces the theme backdrop.',
            })}
          >
            <div className="flex w-full flex-col items-stretch gap-2 md:w-auto md:items-end">
              <input
                ref={backgroundInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => {
                  void handleBackgroundFile(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={backgroundBusy}
                  onClick={() => backgroundInputRef.current?.click()}
                  className="rounded-ui-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors duration-fast ease-ui hover:bg-muted disabled:opacity-50"
                >
                  {backgroundBusy
                    ? t('appearanceSettings.customBackground.uploading', { defaultValue: 'Uploading…' })
                    : t('appearanceSettings.customBackground.choose', { defaultValue: 'Choose picture' })}
                </button>
                {customBackground && (
                  <button
                    type="button"
                    disabled={backgroundBusy}
                    onClick={() => void clearCustomBackground()}
                    className="rounded-ui-lg border border-input px-3 py-2 text-sm text-muted-foreground transition-colors duration-fast ease-ui hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    {t('appearanceSettings.customBackground.reset', { defaultValue: 'Restore default' })}
                  </button>
                )}
              </div>
              {backgroundError && (
                <span className="text-xs text-destructive md:text-right">{backgroundError}</span>
              )}
            </div>
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.sidebarInboxLayout.label', {
              defaultValue: 'Две колонки сайдбара (Проекты → Сессии)',
            })}
            description={t('appearanceSettings.sidebarInboxLayout.description', {
              defaultValue: 'Слева проекты со счётчиками, рядом список сессий с превью как в почте',
            })}
          >
            <SettingsToggle
              checked={preferences.sidebarInboxLayout}
              onChange={(checked) => setPreference('sidebarInboxLayout', checked)}
              ariaLabel={t('appearanceSettings.sidebarInboxLayout.label', {
                defaultValue: 'Две колонки сайдбара (Проекты → Сессии)',
              })}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.homeBoardLayout.label', {
              defaultValue: 'Командная доска и Пульс',
            })}
            description={t('appearanceSettings.homeBoardLayout.description', {
              defaultValue: 'На «Домой» — блоки активных проектов (на ПК со свободным столом, на телефоне — лентой), а «Пульс» с быстрым стартом всегда под рукой',
            })}
          >
            <SettingsToggle
              checked={preferences.homeBoardLayout}
              onChange={(checked) => setPreference('homeBoardLayout', checked)}
              ariaLabel={t('appearanceSettings.homeBoardLayout.label', {
                defaultValue: 'Командная доска и Пульс',
              })}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <ThemeTweakPanel />

      <SettingsSection title={t('appearanceSettings.uiScale.title')}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.uiScale.label')}
            description={t('appearanceSettings.uiScale.description')}
          >
            <select
              value={uiScale}
              onChange={(event) => setUiScale(Number(event.target.value))}
              className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground touch-manipulation focus:border-primary focus:ring-1 focus:ring-primary md:w-28"
            >
              {UI_SCALES.map((scale) => (
                <option key={scale} value={scale}>
                  {scale}%
                </option>
              ))}
            </select>
          </SettingsRow>

          <LanguageSelector />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.projectSorting.label')}>
        <SettingsCard>
          <SettingsRow
            label={t('appearanceSettings.projectSorting.label')}
            description={t('appearanceSettings.projectSorting.description')}
          >
            <select
              value={projectSortOrder}
              onChange={(event) => onProjectSortOrderChange(event.target.value as ProjectSortOrder)}
              className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground touch-manipulation focus:border-primary focus:ring-1 focus:ring-primary md:w-36"
            >
              <option value="recent">{t('appearanceSettings.projectSorting.recentActivity')}</option>
              <option value="name">{t('appearanceSettings.projectSorting.alphabetical')}</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.codeEditor.title')}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.codeEditor.wordWrap.label')}
            description={t('appearanceSettings.codeEditor.wordWrap.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.wordWrap}
              onChange={onCodeEditorWordWrapChange}
              ariaLabel={t('appearanceSettings.codeEditor.wordWrap.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.showMinimap.label')}
            description={t('appearanceSettings.codeEditor.showMinimap.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.showMinimap}
              onChange={onCodeEditorShowMinimapChange}
              ariaLabel={t('appearanceSettings.codeEditor.showMinimap.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.lineNumbers.label')}
            description={t('appearanceSettings.codeEditor.lineNumbers.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.lineNumbers}
              onChange={onCodeEditorLineNumbersChange}
              ariaLabel={t('appearanceSettings.codeEditor.lineNumbers.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.fontSize.label')}
            description={t('appearanceSettings.codeEditor.fontSize.description')}
          >
            <select
              value={codeEditorSettings.fontSize}
              onChange={(event) => onCodeEditorFontSizeChange(event.target.value)}
              className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground touch-manipulation focus:border-primary focus:ring-1 focus:ring-primary md:w-28"
            >
              <option value="10">10px</option>
              <option value="11">11px</option>
              <option value="12">12px</option>
              <option value="13">13px</option>
              <option value="14">14px</option>
              <option value="15">15px</option>
              <option value="16">16px</option>
              <option value="18">18px</option>
              <option value="20">20px</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsProfileSection />
    </div>
  );
}

import React from 'react';
import { LogIn } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge, Button } from '../../../../../../../shared/view/ui';
import SessionProviderLogo from '../../../../../../llm-logo-provider/SessionProviderLogo';
import type { AgentProvider, AuthStatus } from '../../../../../types/types';
import SettingsRow from '../../../../SettingsRow';

import ClaudeApiAccessSection from './ClaudeApiAccessSection';

type AccountContentProps = {
  agent: AgentProvider;
  authStatus: AuthStatus;
  onLogin: () => void;
  onRefresh?: () => void;
};

type AgentVisualConfig = {
  name: string;
  bgClass: string;
  borderClass: string;
  textClass: string;
  subtextClass: string;
  buttonClass: string;
  description?: string;
};

/**
 * Панель аккаунта одинакова для всех движков и покрашена ТОЛЬКО токенами темы.
 *
 * Было: у каждого движка свой хардкод-набор (blue / purple / sky / indigo /
 * zinc / gray). В тёмных темах это давало ярко-синюю карточку с синей кнопкой
 * посреди, например, кислотно-лаймового интерфейса — самый заметный чужеродный
 * элемент на экране. Какой движок открыт, и так видно по логотипу и вкладке
 * сверху, цветом это дублировать незачем.
 */
const sharedVisualConfig = {
  bgClass: 'bg-card',
  borderClass: 'border-border',
  textClass: 'text-foreground',
  subtextClass: 'text-muted-foreground',
  buttonClass: 'bg-primary text-primary-foreground hover:brightness-110 active:brightness-95',
};

const agentConfig: Record<AgentProvider, AgentVisualConfig> = {
  claude: { name: 'Claude', ...sharedVisualConfig },
  cursor: { name: 'Cursor', ...sharedVisualConfig },
  codex: { name: 'Codex', ...sharedVisualConfig },
  opencode: {
    name: 'OpenCode',
    description: 'OpenCode CLI assistant',
    ...sharedVisualConfig,
  },
  kimi: {
    name: 'Kimi',
    description: 'Kimi Code CLI assistant (Moonshot AI)',
    ...sharedVisualConfig,
  },
  gemini: {
    name: 'Antigravity',
    description: 'Google Antigravity, модель Gemini 4',
    ...sharedVisualConfig,
  },
  grok: {
    name: 'Grok',
    description: 'xAI Grok Build coding agent',
    ...sharedVisualConfig,
  },
};

export default function AccountContent({ agent, authStatus, onLogin, onRefresh }: AccountContentProps) {
  const { t } = useTranslation('settings');
  const config = agentConfig[agent];

  return (
    <div className="space-y-6">
      <div className="mb-4 flex items-center gap-3">
        <SessionProviderLogo provider={agent} className="h-6 w-6" />
        <div>
          <h3 className="text-lg font-medium text-foreground">{config.name}</h3>
          <p className="text-sm text-muted-foreground">
            {t(`agents.account.${agent}.description`, {
              defaultValue: config.description || `${config.name} CLI assistant`,
            })}
          </p>
        </div>
      </div>

      <div className={`${config.bgClass} border ${config.borderClass} rounded-lg p-4`}>
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex-1">
              <div className={`font-medium ${config.textClass}`}>
                {t('agents.connectionStatus')}
              </div>
              <div className={`text-sm ${config.subtextClass}`}>
                {authStatus.loading ? (
                  t('agents.authStatus.checkingAuth')
                ) : authStatus.authenticated ? (
                  t('agents.authStatus.loggedInAs', {
                    email: authStatus.email || t('agents.authStatus.authenticatedUser'),
                  })
                ) : (
                  t('agents.authStatus.notConnected')
                )}
              </div>
            </div>
            <div>
              {authStatus.loading ? (
                <Badge variant="secondary" className="bg-muted">
                  {t('agents.authStatus.checking')}
                </Badge>
              ) : authStatus.authenticated ? (
                <Badge variant="secondary" className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300">
                  {t('agents.authStatus.connected')}
                </Badge>
              ) : (
                <Badge variant="secondary" className="bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300">
                  {t('agents.authStatus.disconnected')}
                </Badge>
              )}
            </div>
          </div>

          {authStatus.method !== 'api_key' && (
            <div className="border-t border-border/50 pt-4">
              {/* Кнопка под текстом на телефоне: сбоку она сжимала описание в столбик. */}
              <SettingsRow
                className="px-0 py-0 md:py-0"
                label={authStatus.authenticated ? t('agents.login.reAuthenticate') : t('agents.login.title')}
                description={authStatus.authenticated
                  ? t('agents.login.reAuthDescription')
                  : t('agents.login.description', { agent: config.name })}
              >
                <Button
                  onClick={onLogin}
                  className={config.buttonClass}
                  size="sm"
                >
                  <LogIn className="mr-2 h-4 w-4" />
                  {authStatus.authenticated ? t('agents.login.reLoginButton') : t('agents.login.button')}
                </Button>
              </SettingsRow>
            </div>
          )}

          {authStatus.error && (
            <div className="border-t border-border/50 pt-4">
              <div className="text-sm text-red-600 dark:text-red-400">
                {t('agents.error', { error: authStatus.error })}
              </div>
            </div>
          )}
        </div>
      </div>

      {agent === 'claude' && <ClaudeApiAccessSection onChanged={onRefresh} />}
    </div>
  );
}

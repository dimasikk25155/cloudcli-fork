import { useCallback, useRef, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Home } from 'lucide-react';
import type { MainContentHeaderProps } from '../../types/types';
import MobileMenuButton from './MobileMenuButton';
import CodeStatusChip from '../../../code-status/CodeStatusChip';
import GoalsBoardChip from '../../../goals-board/GoalsBoardChip';
import { displayChatTitle } from '../../../../../shared/relay-rules';
import { useModEnabled } from '../../../../hooks/useModEnabled';
import MainContentTabSwitcher from './MainContentTabSwitcher';
import MainContentTitle from './MainContentTitle';
import NewYearHeaderGarland from '../../../branding/NewYearHeaderGarland';

export default function MainContentHeader({
  activeTab,
  setActiveTab,
  selectedProject,
  selectedSession,
  shouldShowBrowserTab,
  shouldShowAutopilotTab,
  isMobile,
  onMenuClick,
  onGoHome,
  workbenchToggle,
  workbenchOn = false,
}: MainContentHeaderProps) {
  const { t } = useTranslation('sidebar');
  // «Где мой код» off in «Встроенные моды»: no chip, so no code-status request.
  const codeStatusOn = useModEnabled('modCodeStatus');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 2);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScrollState();
    const observer = new ResizeObserver(updateScrollState);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateScrollState]);

  const tabsFade = canScrollLeft || canScrollRight
    ? `linear-gradient(to right, ${canScrollLeft ? 'transparent' : '#000'} 0, #000 24px, #000 calc(100% - 24px), ${canScrollRight ? 'transparent' : '#000'} 100%)`
    : null;

  const homeButton = onGoHome ? (
    <button
      type="button"
      onClick={onGoHome}
      title={t('tooltips.goHome', 'Рабочий стол')}
      aria-label={t('tooltips.goHome', 'Рабочий стол')}
      className="glass-button pointer-events-auto h-9 w-9 flex-shrink-0 touch-manipulation text-foreground"
    >
      <Home className="h-4 w-4" />
    </button>
  ) : null;

  return (
    // Лист стекла вместо сплошной полосы: материал темы виден сквозь шапку,
    // кромка только снизу. z-10 — чтобы тень листа легла на ленту под ним.
    <div className="pwa-header-safe pwa-header-air glass-sheet relative z-10 flex-shrink-0 border-x-0 border-t-0 px-3 py-1.5 sm:px-4 sm:py-2">
      <div className="relative flex items-center justify-between gap-3">
        {/* Mobile left + title */}
        <div className={`flex min-w-0 flex-1 items-center gap-2 md:hidden ${onGoHome ? 'min-w-[5rem]' : 'min-w-9'}`}>
          {isMobile && <MobileMenuButton onMenuClick={onMenuClick} />}
          {isMobile && homeButton}
          <div className="min-w-0 flex-1">
            <MainContentTitle
              activeTab={activeTab}
              selectedProject={selectedProject}
              selectedSession={selectedSession}
            />
          </div>
        </div>

        {/* Desktop: home button + bold centered title in remaining flex space (never overlaps right actions) */}
        <div className="main-content-title hidden min-w-0 flex-1 items-center justify-center gap-2 md:flex">
          {homeButton}
          <div className="min-w-0 max-w-full">
            <MainContentTitle
              activeTab={activeTab}
              selectedProject={selectedProject}
              selectedSession={selectedSession}
              centered
            />
          </div>
        </div>

        {/* RIGHT: canvas toggle + code status + goals + tabs */}
        <div className={`relative z-10 flex items-center gap-1.5 ${workbenchOn ? 'flex-shrink-0' : 'min-w-0 flex-shrink sm:flex-shrink-0'}`}>
          {(workbenchOn || activeTab === 'chat') && workbenchToggle}
          {codeStatusOn && activeTab === 'chat' && <CodeStatusChip projectId={selectedProject.projectId} />}
          <GoalsBoardChip
            currentProject={selectedProject.projectId ? { projectId: selectedProject.projectId, name: selectedProject.displayName } : null}
            currentSession={selectedSession?.id ? { id: selectedSession.id, title: displayChatTitle(String(selectedSession.summary ?? selectedSession.name ?? '')) } : null}
          />
          {!workbenchOn && (
          <div className="relative min-w-0 overflow-hidden">
            {/* Края ряда вкладок гаснут маской, а не градиентом цвета фона:
                под шапкой теперь стекло, и цветной градиент лёг бы пятном. */}
            <div
              ref={scrollRef}
              onScroll={updateScrollState}
              className="scrollbar-hide overflow-x-auto"
              style={tabsFade ? { maskImage: tabsFade, WebkitMaskImage: tabsFade } : undefined}
            >
              <MainContentTabSwitcher
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                shouldShowBrowserTab={shouldShowBrowserTab}
                shouldShowAutopilotTab={shouldShowAutopilotTab}
              />
            </div>
          </div>
          )}
        </div>
      </div>
      <NewYearHeaderGarland />
    </div>
  );
}

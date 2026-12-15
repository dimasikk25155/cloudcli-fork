import { ExternalLink, Flame } from 'lucide-react';
import { useMemo } from 'react';

/**
 * Экран «Фарм» внутри Neo3 (только владелец): показывает живой конвейер прогрева
 * FB-аккаунтов (warmup_panel.py на Windows) через админский прокси `/api/farm/`.
 */
export default function FarmPanel() {
  const iframeSrc = useMemo(() => {
    const token = typeof window !== 'undefined' ? window.localStorage.getItem('auth-token') : null;
    return token ? `/api/farm/?token=${encodeURIComponent(token)}` : '/api/farm/';
  }, []);

  return (
    <div className="flex h-[82vh] min-h-[560px] flex-col bg-[#0b0d12]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-4 py-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <Flame className="h-3.5 w-3.5 text-emerald-400" />
          <span>Живой конвейер Dolphin + прогрев + 2FA + BIN/БМ (Windows :8789)</span>
        </div>
        <a
          href="https://farm.neo3.ru"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
        >
          Открыть farm.neo3.ru
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
      <iframe
        src={iframeSrc}
        title="Фарм-конвейер Facebook"
        className="w-full flex-1 border-0 bg-[#0b0d12]"
      />
    </div>
  );
}

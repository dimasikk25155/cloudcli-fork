import type { ReactNode } from 'react';
import { ArrowRightLeft, Loader2 } from 'lucide-react';

import { Button } from '../../shared/view/ui/Button';

import { autoRelayBandMode } from './autoRelayModel';
import type { AutoRelayControl } from './useAutoRelay';
import type { RelaySuggestion } from './useRelaySuggestion';

type RelayBandProps = {
  relay: RelaySuggestion;
  /** «Авто-перенос» of the open chat (server-side move). */
  autoRelay?: AutoRelayControl;
  /** Opens a chat (the continuation of an already moved chat). */
  onOpenChat?: (sessionId: string) => void;
};

function headline(relay: RelaySuggestion): string {
  return relay.contextPercent !== null
    ? `Контекст занят на ${relay.contextPercent}% — чат начнёт тупить`
    : 'Контекст сильно разросся — чат начнёт тупить';
}

function AutoRelaySwitch({ checked, onChange }: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="Авто-перенос"
      onClick={() => onChange(!checked)}
      className="flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="auto-relay-switch"
    >
      <span>Авто-перенос</span>
      <span
        aria-hidden
        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${checked ? 'bg-primary' : 'bg-muted-foreground/30'}`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-background shadow-sm transition-transform ${checked ? 'translate-x-[18px]' : 'translate-x-0.5'}`}
        />
      </span>
    </button>
  );
}

function Shell({ busy, children, actions }: { busy: boolean; children: ReactNode; actions?: ReactNode }) {
  return (
    <div
      className="glass-surface settings-content-enter mx-auto mb-2 max-w-[54.25rem] rounded-2xl border-primary/30 px-3 py-2.5"
      data-testid="relay-band"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-2.5">
        {busy ? (
          <Loader2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary/70" />
        ) : (
          <ArrowRightLeft aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
        )}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {actions && <div className="mt-2 flex flex-wrap items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/**
 * One band over the composer. Every move runs on the server, whoever starts
 * it: «Перенести в новый чат» / «Не сейчас» (or a refusal of the start), then
 * «Переношу…» while the server moves the chat, «Перенёс → Открыть» on an
 * already moved chat, or the failure told once. With the switch on and the
 * chat not grown yet: nothing — the switch lives in the quick settings
 * («Этот чат»), a standing line over the composer only got in the way (30.11).
 */
export default function RelayBand({ relay, autoRelay, onOpenChat }: RelayBandProps) {
  const auto = autoRelay?.status ?? null;
  const autoMode = autoRelayBandMode(auto);
  const { phase, error } = relay.state;
  const switchRow = autoRelay && auto
    ? <AutoRelaySwitch checked={auto.enabled} onChange={autoRelay.setEnabled} />
    : null;

  // The server is moving the chat: nothing else applies meanwhile.
  if (autoMode === 'moving') {
    return (
      <Shell busy>
        <p className="text-xs font-medium text-primary/80">{auto?.manual ? 'Перенос' : 'Авто-перенос'}</p>
        <p className="mt-0.5 text-sm text-foreground" data-testid="auto-relay-moving">
          Переношу в новый чат…
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">Агент пишет записку, новый чат откроется сам</p>
      </Shell>
    );
  }

  if (autoMode === 'moved' && auto?.childSessionId && phase === 'idle') {
    const childId = auto.childSessionId;
    return (
      <Shell
        busy={false}
        actions={onOpenChat ? (
          <Button size="sm" className="h-9 px-3" onClick={() => onOpenChat(childId)}>
            Открыть
          </Button>
        ) : undefined}
      >
        <p className="text-xs font-medium text-primary/80">Чат перенесён</p>
        <p className="mt-0.5 break-words text-sm text-foreground">
          Перенёс в новый чат{auto.childTitle ? `: ${auto.childTitle}` : ''}
        </p>
      </Shell>
    );
  }

  if (autoMode === 'failed' && phase === 'idle') {
    return (
      <Shell
        busy={false}
        actions={(
          <>
            <Button size="sm" className="h-9 px-3" onClick={relay.start}>
              {auto?.manual ? 'Повторить' : 'Перенести вручную'}
            </Button>
            {/* Clears the failure; the switch stays as it is after a «Перенести». */}
            <Button size="sm" variant="ghost" className="h-9 px-3 text-muted-foreground" onClick={() => autoRelay?.setEnabled(auto?.manual ? auto.enabled : false)}>
              Закрыть
            </Button>
          </>
        )}
      >
        <p className="text-xs font-medium text-destructive">{auto?.manual ? 'Перенос не удался' : 'Авто-перенос не получился'}</p>
        <p className="mt-0.5 break-words text-sm text-foreground">{auto?.error ?? 'Записку не нашёл — новый чат не создан'}</p>
      </Shell>
    );
  }

  if (!relay.show) {
    return null;
  }

  if (phase === 'error') {
    return (
      <Shell
        busy={false}
        actions={(
          <>
            <Button size="sm" className="h-9 px-3" onClick={relay.start}>
              Повторить
            </Button>
            <Button size="sm" variant="ghost" className="h-9 px-3 text-muted-foreground" onClick={() => { relay.reset(); relay.dismiss(); }}>
              Закрыть
            </Button>
          </>
        )}
      >
        <p className="text-xs font-medium text-destructive">Перенос не удался</p>
        <p className="mt-0.5 break-words text-sm text-foreground">{error}</p>
      </Shell>
    );
  }

  return (
    <Shell
      busy={false}
      actions={(
        <>
          <Button size="sm" className="h-9 px-3" onClick={relay.start}>
            Перенести
          </Button>
          {autoMode !== 'armed' && (
            <Button size="sm" variant="ghost" className="h-9 px-3 text-muted-foreground" onClick={relay.dismiss}>
              Не сейчас
            </Button>
          )}
          {switchRow && <span className="ml-auto">{switchRow}</span>}
        </>
      )}
    >
      <p className="text-xs font-medium text-primary/80">{headline(relay)}</p>
      <p className="mt-0.5 text-sm text-foreground">
        {autoMode === 'armed'
          ? 'Авто-перенос включён — перенесу сам, как закончится следующий ход. Или перенеси сейчас'
          : 'Перенести в новый чат? Агент соберёт записку, новый чат её прочитает'}
      </p>
    </Shell>
  );
}

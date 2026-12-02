import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';

import { cn } from '../../lib/utils';
import type { ChatMessage } from '../chat/types/types';
import { useBackgroundTasks } from '../chat/view/subcomponents/BackgroundTasksStore';
import { useUiPreferenceValue } from '../../hooks/useUiPreferences';

import PixelCrab from './PixelCrab';
import {
  CRAB_SQUAD_OPEN_KEY,
  buildCrabSquad,
  crabStatusLine,
  formatCrabDuration,
  readCrabSquadOpen,
  squadSummary,
  writeCrabSquadOpen,
  type Crab,
} from './crabModel';
import { useNow } from './useNow';

function deviceStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

type CrabSquadBandProps = {
  chatMessages: readonly ChatMessage[];
  sessionId: string | null | undefined;
  isRunActive: boolean;
};

function summaryText(crabs: readonly Crab[], now: number): string {
  const summary = squadSummary(crabs, now);
  const parts: string[] = [];
  if (summary.running > 0) parts.push(`${summary.running} в работе`);
  if (summary.done > 0) parts.push(`✅ ${summary.done} вернулись`);
  if (summary.failed > 0) parts.push(`⚠️ ${summary.failed} с ошибкой`);
  if (summary.lost > 0) parts.push(`${summary.lost} без связи`);
  const span = formatCrabDuration(summary.spanMs);
  if (span && summary.spanMs > 0) parts.push(summary.running > 0 ? `идёт ${span}` : `всё заняло ${span}`);
  return parts.join(' · ');
}

/**
 * «Стайка» over the composer: every subagent of the current turn as a crab —
 * running ones scuttle holding what they do, returned ones carry a tick. Hidden
 * when the turn launched none.
 */
function CrabSquad({ chatMessages, sessionId, isRunActive }: CrabSquadBandProps) {
  const { tasks } = useBackgroundTasks(sessionId);
  const backgroundLastTool = useMemo(() => {
    const byCall = new Map<string, string | undefined>();
    for (const task of tasks) {
      if (task.kind === 'agent' && task.toolUseId) byCall.set(task.toolUseId, task.lastTool);
    }
    return byCall;
  }, [tasks]);

  // Running crabs' timers tick while the run lasts.
  const now = useNow(isRunActive);
  const squad = useMemo(
    () => buildCrabSquad(chatMessages, { isRunActive, backgroundLastTool }, now),
    [chatMessages, isRunActive, backgroundLastTool, now],
  );

  // Folded unless the person opened it on this device; never unfolds by itself.
  const [open, setOpen] = useState(() => readCrabSquadOpen(deviceStorage()));
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === CRAB_SQUAD_OPEN_KEY) setOpen(readCrabSquadOpen(deviceStorage()));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const toggle = useCallback(() => {
    const next = !open;
    writeCrabSquadOpen(deviceStorage(), next);
    setOpen(next);
  }, [open]);
  const folded = !open;

  if (squad.length === 0) return null;

  return (
    <div className="glass-surface mx-auto mb-2 w-full min-w-0 max-w-[54.25rem] rounded-2xl px-3 py-1.5 text-xs" data-crab-squad>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!folded}
        className="flex min-h-[28px] w-full items-center gap-2 text-left text-muted-foreground hover:text-foreground"
      >
        <span className="flex-shrink-0 whitespace-nowrap font-medium text-foreground">🦀 Помощники: {squad.length}</span>
        <span className="min-w-0">{summaryText(squad, now)}</span>
        <ChevronDown className={cn('ml-auto h-3.5 w-3.5 flex-shrink-0 transition-transform', !folded && 'rotate-180')} aria-hidden />
      </button>
      {!folded && (
        <ul className="flex flex-wrap gap-x-3 gap-y-2 pb-1 pt-2">
          {squad.map((crab) => (
            <li key={crab.id} className="flex w-[84px] flex-shrink-0 flex-col items-center gap-1 text-center">
              <span className={crab.state === 'running' ? 'crab-wander inline-flex pt-2 [--crab-dash:14px]' : 'inline-flex pt-2'}>
                <PixelCrab tint={crab.tint} state={crab.state} holding={crab.activity?.icon} scale={3} />
              </span>
              <span className="line-clamp-2 w-full break-words text-[11px] font-medium leading-tight text-foreground">{crab.title}</span>
              <span className="text-[10px] leading-tight text-muted-foreground">
                {crabStatusLine(crab)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The band exists only while the «Крабики-помощники» mod is on. */
export default function CrabSquadBand(props: CrabSquadBandProps) {
  const crabs = useUiPreferenceValue('subagentCrabs');
  return crabs ? <CrabSquad {...props} /> : null;
}

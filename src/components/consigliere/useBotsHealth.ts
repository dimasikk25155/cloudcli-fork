import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../utils/api';

export type BotHealthRow = {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  version?: string;
  outdated?: boolean;
};

type BotsHealthState = {
  bots: BotHealthRow[];
  ok: boolean | null;
  loading: boolean;
};

const POLL_MS = 20_000;
const EMPTY_STATE: BotsHealthState = { bots: [], ok: null, loading: false };

let state: BotsHealthState = { bots: [], ok: null, loading: true };
const listeners = new Set<() => void>();
let timer: number | null = null;
let inFlight = false;

function emit(): void {
  for (const listener of listeners) listener();
}

export async function refreshBotsHealth(): Promise<void> {
  await refresh();
}

async function refresh(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await authenticatedFetch('/api/vps/bots-health');
    if (!response.ok) {
      state = { bots: state.bots, ok: false, loading: false };
      emit();
      return;
    }
    const json = await response.json().catch(() => ({}));
    const data = json?.data ?? json;
    const list = Array.isArray(data?.bots) ? (data.bots as BotHealthRow[]) : [];
    state = {
      bots: list,
      ok: Boolean(data?.ok) && list.every((b) => b.ok),
      loading: false,
    };
    emit();
  } catch {
    state = { bots: state.bots, ok: false, loading: false };
    emit();
  } finally {
    inFlight = false;
  }
}

function start(): void {
  if (timer != null) return;
  void refresh();
  timer = window.setInterval(() => {
    void refresh();
  }, POLL_MS);
}

function stop(): void {
  if (timer == null) return;
  window.clearInterval(timer);
  timer = null;
}

export function useBotsHealth(enabled = true): BotsHealthState {
  const [, bump] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const onChange = () => bump((n) => n + 1);
    listeners.add(onChange);
    start();
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      if (listeners.size === 0) stop();
    };
  }, [enabled]);

  return enabled ? state : EMPTY_STATE;
}

import { useCallback, useMemo, useState } from 'react';

export type PulseSpoilerKey = 'goals' | 'waiting' | 'billing' | 'deadlines' | 'bots' | 'pinned';
export type PulseSpoilersState = Record<PulseSpoilerKey, boolean>;

export const PULSE_SPOILERS_STORAGE_KEY = 'neo3-pulse-spoilers';

const SPOILER_KEYS: readonly PulseSpoilerKey[] = ['goals', 'waiting', 'billing', 'deadlines', 'bots', 'pinned'];

export const DEFAULT_PULSE_SPOILERS: PulseSpoilersState = {
  goals: true,
  waiting: true,
  billing: true,
  deadlines: false,
  bots: false,
  pinned: false,
};

export function normalizePulseSpoilers(raw: unknown): PulseSpoilersState {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return { ...DEFAULT_PULSE_SPOILERS };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_PULSE_SPOILERS };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...DEFAULT_PULSE_SPOILERS };
  }
  const obj = parsed as Record<string, unknown>;
  const out: PulseSpoilersState = { ...DEFAULT_PULSE_SPOILERS };
  for (const key of SPOILER_KEYS) {
    if (typeof obj[key] === 'boolean') {
      out[key] = obj[key] as boolean;
    }
  }
  return out;
}

export function readPulseSpoilers(): PulseSpoilersState {
  if (typeof window === 'undefined') return { ...DEFAULT_PULSE_SPOILERS };
  try {
    return normalizePulseSpoilers(window.localStorage.getItem(PULSE_SPOILERS_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_PULSE_SPOILERS };
  }
}

export function writePulseSpoilers(next: PulseSpoilersState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PULSE_SPOILERS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

export function usePulseSpoilers() {
  const [open, setOpen] = useState<PulseSpoilersState>(() => readPulseSpoilers());

  const toggle = useCallback((key: PulseSpoilerKey) => {
    setOpen((current) => {
      const next: PulseSpoilersState = { ...current, [key]: !current[key] };
      writePulseSpoilers(next);
      return next;
    });
  }, []);

  const setAll = useCallback((expanded: boolean) => {
    const next: PulseSpoilersState = {
      goals: expanded,
      waiting: expanded,
      billing: expanded,
      deadlines: expanded,
      bots: expanded,
      pinned: expanded,
    };
    writePulseSpoilers(next);
    setOpen(next);
  }, []);

  const allCollapsed = useMemo(
    () => SPOILER_KEYS.every((key) => !open[key]),
    [open],
  );

  return { open, toggle, setAll, allCollapsed };
}

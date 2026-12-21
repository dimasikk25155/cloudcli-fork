import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../utils/api';
import { ensureLiveDesktopPushStarted } from '../../utils/liveDesktopNotifications';
import {
  PLANNER_CHANGED_EVENT,
  pickAllDeadlineItems,
  pickAttentionItems,
  type AttentionItem,
} from './plannerAttention';

const POLL_MS = 60_000;

type AttentionState = {
  items: AttentionItem[];
  allItems: AttentionItem[];
  loading: boolean;
};

let state: AttentionState = { items: [], allItems: [], loading: true };
const listeners = new Set<() => void>();
let timer: number | null = null;
let inFlight = false;

function emit(): void {
  for (const listener of listeners) listener();
}

export async function refreshPlannerAttention(): Promise<void> {
  await refresh();
}

async function refresh(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await authenticatedFetch('/api/sticky-push/planner');
    if (!response.ok) {
      state = { items: [], allItems: [], loading: false };
      emit();
      return;
    }
    const json = await response.json().catch(() => ({}));
    const payload = json?.data ?? json;
    state = {
      items: pickAttentionItems(payload),
      allItems: pickAllDeadlineItems(payload),
      loading: false,
    };
    emit();
  } catch {
    state = { items: state.items, allItems: state.allItems, loading: false };
    emit();
  } finally {
    inFlight = false;
  }
}

function start(): void {
  ensureLiveDesktopPushStarted();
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

const EMPTY_STATE: AttentionState = { items: [], allItems: [], loading: false };

export function usePlannerAttention(enabled = true): AttentionState {
  const [, bump] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const onChange = () => bump((n) => n + 1);
    listeners.add(onChange);
    start();
    const onPlanner = () => {
      void refresh();
    };
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener(PLANNER_CHANGED_EVENT, onPlanner);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener(PLANNER_CHANGED_EVENT, onPlanner);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      if (listeners.size === 0) stop();
    };
  }, [enabled]);

  return enabled ? state : EMPTY_STATE;
}

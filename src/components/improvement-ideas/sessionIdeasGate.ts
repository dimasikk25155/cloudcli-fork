import { isIdeaReady, type ImprovementIdea } from '../../../shared/improvement-ideas';

import { fetchSessionIdeas } from './ideasApi';

export type SessionCloseActionKind = 'hide' | 'archive';

export type GuardCloseRequest = {
  sessionId: string;
  sessionTitle: string;
  actionKind: SessionCloseActionKind;
  proceed: () => void | Promise<void>;
};

export type SessionIdeasReviewState = GuardCloseRequest & {
  ideas: ImprovementIdea[];
};

export function createSessionIdeasGate(
  fetchIdeas: (sessionId: string) => Promise<ImprovementIdea[]> = fetchSessionIdeas,
) {
  let enabled = false;
  let active: SessionIdeasReviewState | null = null;
  const checking = new Set<string>();
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    setEnabled(value: boolean) {
      enabled = value;
      if (!value && active) {
        active = null;
        emit();
      }
    },
    isEnabled(): boolean {
      return enabled;
    },
    getSnapshot(): SessionIdeasReviewState | null {
      return active;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async guardClose(request: GuardCloseRequest): Promise<boolean> {
      if (!enabled || !request.sessionId) {
        await request.proceed();
        return false;
      }
      if (checking.has(request.sessionId)) return false;
      checking.add(request.sessionId);
      let ideas: ImprovementIdea[];
      try {
        ideas = await fetchIdeas(request.sessionId);
      } catch {
        // Never block hiding/archiving if the ideas endpoint is temporarily unreachable.
        await request.proceed();
        return false;
      } finally {
        checking.delete(request.sessionId);
      }
      const ready = ideas.filter(isIdeaReady);
      if (ready.length === 0) {
        await request.proceed();
        return false;
      }
      active = { ...request, ideas };
      emit();
      return true;
    },
    close() {
      if (!active) return;
      active = null;
      emit();
    },
    proceedAndClose() {
      const current = active;
      if (!current) return;
      active = null;
      emit();
      void current.proceed();
    },
  };
}

export const sessionIdeasGate = createSessionIdeasGate();

import type { ImprovementIdea, ImprovementIdeaDecision } from '../../../shared/improvement-ideas';
import { authenticatedFetch } from '../../utils/api';

const IDEAS_CHANGED_EVENT = 'neo3:improvement-ideas-changed';

export function notifyIdeasChanged(sessionId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ sessionId: string }>(IDEAS_CHANGED_EVENT, { detail: { sessionId } }));
}

export function subscribeIdeasChanged(listener: (sessionId: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
    if (sessionId) listener(sessionId);
  };
  window.addEventListener(IDEAS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(IDEAS_CHANGED_EVENT, handler);
}

export async function fetchSessionIdeas(sessionId: string): Promise<ImprovementIdea[]> {
  const response = await authenticatedFetch(`/api/improvement-ideas?sessionId=${encodeURIComponent(sessionId)}`);
  if (!response.ok) throw new Error('Не удалось загрузить идеи');
  const body = (await response.json()) as { ideas?: ImprovementIdea[] };
  const all = Array.isArray(body.ideas) ? body.ideas : [];
  return all.filter((idea) => idea.sessionId === sessionId);
}

export async function decideIdea(
  id: number,
  action: ImprovementIdeaDecision | 'sync',
): Promise<ImprovementIdea> {
  const response = await authenticatedFetch(
    `/api/improvement-ideas/${id}/${action === 'sync' ? 'sync' : 'decision'}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: action === 'sync' ? undefined : JSON.stringify({ action }),
    },
  );
  const body = (await response.json().catch(() => ({}))) as { idea?: ImprovementIdea; error?: string };
  if (!response.ok || !body.idea) throw new Error(body.error || 'Действие не выполнено');
  return body.idea;
}

export async function implementIdeasBatch(sessionId: string, ids: number[]): Promise<ImprovementIdea[]> {
  const response = await authenticatedFetch('/api/improvement-ideas/implement-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, ids }),
  });
  const body = (await response.json().catch(() => ({}))) as { ideas?: ImprovementIdea[]; error?: string };
  if (!response.ok || !Array.isArray(body.ideas)) throw new Error(body.error || 'Действие не выполнено');
  return body.ideas;
}

export async function skipIdeasBatch(sessionId: string, ids: number[]): Promise<ImprovementIdea[]> {
  const response = await authenticatedFetch('/api/improvement-ideas/skip-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, ids }),
  });
  const body = (await response.json().catch(() => ({}))) as { ideas?: ImprovementIdea[]; error?: string };
  if (!response.ok || !Array.isArray(body.ideas)) throw new Error(body.error || 'Действие не выполнено');
  return body.ideas;
}

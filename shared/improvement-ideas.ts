export type ImprovementIdeaStatus = 'proposed' | 'later' | 'skipped' | 'starting' | 'started';
export type ImprovementIdeaDecision = 'implement' | 'later' | 'skip' | 'restore';
export type ImprovementIdea = {
  id: number;
  sessionId: string;
  projectName: string;
  text: string;
  status: ImprovementIdeaStatus;
  createdAt: string;
  vaultPath: string | null;
  vaultError: string | null;
};

/** True when an idea has neither been started nor skipped yet. */
export function isIdeaReady(idea: Pick<ImprovementIdea, 'status'>): boolean {
  return idea.status === 'proposed' || idea.status === 'later';
}

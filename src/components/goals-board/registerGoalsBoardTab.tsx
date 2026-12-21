/**
 * Вкладка рабочего стола «Доска»: та же «Доска целей», что в шапке, но
 * высокой колонкой — чтобы держать её открытой справа на большом мониторе.
 * Импортируется один раз из `workbench/index.ts`.
 */
import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Target } from 'lucide-react';

import { displayChatTitle } from '../../../shared/relay-rules';
import { shouldReplaceForLocation } from '../../hooks/projectRouteState';
import { registerWorkbenchTabKind, type WorkbenchRenderContext } from '../workbench/workbenchTabs';

import GoalsBoardPanel from './GoalsBoardPanel';
import { goalsBoardStore, useGoalsBoard } from './useGoalsBoard';

function GoalsBoardTab({ context }: { context: WorkbenchRenderContext }) {
  const { enabled, board } = useGoalsBoard();
  const location = useLocation();
  const navigate = useNavigate();
  if (!enabled) {
    return <p className="p-4 text-sm text-muted-foreground">«Доска целей» выключена в Настройки → Моды.</p>;
  }
  const session = context.session;
  return (
    <div className="h-full min-h-0 bg-background">
      <GoalsBoardPanel
        variant="tab"
        board={board}
        actions={goalsBoardStore}
        currentProject={context.project?.projectId ? { projectId: context.project.projectId, name: context.project.displayName } : null}
        currentSession={session?.id ? { id: session.id, title: displayChatTitle(String(session.summary ?? session.name ?? '')) } : null}
        onOpenChat={(sessionId) => navigate(`/session/${encodeURIComponent(sessionId)}`, { replace: shouldReplaceForLocation(location) })}
      />
    </div>
  );
}

registerWorkbenchTabKind('goals', {
  defaultTitle: 'Доска',
  icon: <Target className="h-3.5 w-3.5" aria-hidden />,
  inMenu: true,
  render: (_tab, context) => <GoalsBoardTab context={context} />,
});

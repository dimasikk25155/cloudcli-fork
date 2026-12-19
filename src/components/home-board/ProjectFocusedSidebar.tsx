import { useMemo, useSyncExternalStore } from 'react';
import { LayoutGrid, Plus, Settings } from 'lucide-react';

import { displayChatTitle } from '../../../shared/relay-rules';
import { cn } from '../../lib/utils';
import type { Project, ProjectSession } from '../../types/app';
import ProjectIcon from '../app-icon/ProjectIcon';
import { attentionStore } from '../attention/useAttention';
import AttentionStatusDot from '../attention/view/AttentionStatusDot';

import { formatCompactAge } from './homeBoardModel';

export type ProjectFocusedSidebarProps = {
  project: Project;
  selectedSessionId: string | null;
  onSessionSelect: (session: ProjectSession) => void;
  onNewSession: (project: Project) => void;
  onLoadMoreSessions?: (projectId: string) => void;
  onGoHome: () => void;
  onShowSettings: () => void;
};

function sessionTimeMs(session: ProjectSession): number {
  const raw = session.lastPromptAt || session.lastActivity;
  if (!raw) return 0;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

export default function ProjectFocusedSidebar({
  project,
  selectedSessionId,
  onSessionSelect,
  onNewSession,
  onLoadMoreSessions,
  onGoHome,
  onShowSettings,
}: ProjectFocusedSidebarProps) {
  const snapshot = useSyncExternalStore(
    attentionStore.subscribe,
    attentionStore.getSnapshot,
    attentionStore.getSnapshot,
  );

  const itemBySessionId = useMemo(() => {
    const map = new Map(snapshot.items.map((item) => [item.sessionId, item]));
    return map;
  }, [snapshot.items]);

  const sessions = project.sessions ?? [];
  const hasMore = Boolean(project.sessionMeta?.hasMore);

  return (
    <aside
      data-project-focused-sidebar={project.projectId}
      className="flex h-full w-[244px] flex-shrink-0 flex-col border-r border-border bg-card/65 backdrop-blur"
    >
      <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-2.5">
        <ProjectIcon project={project} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-bold text-foreground">{project.displayName}</div>
          <div className="text-[10.5px] text-muted-foreground">{sessions.length} сессий</div>
        </div>
        <button
          type="button"
          onClick={() => onNewSession(project)}
          title="Новая сессия в проекте"
          aria-label="Новая сессия"
          className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded border border-border bg-background/70 text-primary hover:border-primary/50 hover:bg-accent"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {sessions.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            Открытых сессий пока нет.
          </div>
        ) : (
          sessions.map((session) => {
            const id = String(session.id);
            const active = selectedSessionId === id;
            const item = itemBySessionId.get(id);
            const title = displayChatTitle(session.summary || session.name || '') || 'Новая сессия';
            const age = formatCompactAge(sessionTimeMs(session));

            return (
              <button
                key={id}
                type="button"
                onClick={() => onSessionSelect({ ...session, __projectId: project.projectId })}
                className={cn(
                  'flex w-full items-center gap-2 border-t border-border/45 px-2.5 py-2 text-left transition-colors first:border-t-0 hover:bg-muted/45',
                  active && 'bg-accent shadow-[inset_2px_0_0_hsl(var(--primary))]',
                  !active && item?.state === 'waiting' && 'bg-warning/[0.04] shadow-[inset_2px_0_0_hsl(var(--warning))]',
                )}
              >
                {item ? (
                  <AttentionStatusDot item={item} />
                ) : (
                  <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-muted-foreground/45" />
                )}
                <span className="min-w-0 flex-1 truncate text-[12.2px] text-foreground">{title}</span>
                {age && (
                  <span
                    className={cn(
                      'flex-shrink-0 font-mono text-[10px]',
                      item?.state === 'waiting'
                        ? 'text-warning'
                        : item?.state === 'working'
                          ? 'text-primary'
                          : 'text-muted-foreground',
                    )}
                  >
                    {age}
                  </span>
                )}
              </button>
            );
          })
        )}

        {hasMore && onLoadMoreSessions && (
          <button
            type="button"
            onClick={() => onLoadMoreSessions(project.projectId)}
            className="w-full border-t border-border/50 px-3 py-2 text-left text-[11px] font-medium text-primary hover:bg-accent/50"
          >
            Загрузить ещё сессии
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 border-t border-border bg-background/55 p-2.5">
        <button
          type="button"
          onClick={onGoHome}
          data-focused-sidebar-home
          className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border border-primary/40 bg-accent px-2 text-xs font-semibold text-primary transition-colors hover:border-primary"
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>Все проекты</span>
        </button>
        <button
          type="button"
          onClick={onShowSettings}
          title="Настройки"
          aria-label="Настройки"
          className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border border-border bg-card/60 text-muted-foreground hover:text-foreground"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>
    </aside>
  );
}

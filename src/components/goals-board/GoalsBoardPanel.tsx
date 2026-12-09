import React, { useMemo, useState } from 'react';
import { ArrowUp, Check, ChevronDown, ChevronRight, MessageSquare, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';

import type { BoardGoal, GoalsBoard } from '../../../shared/goals-board';
import { GOAL_TEXT_MAX } from '../../../shared/goals-board';

import { chatLabel, doneWhen, GENERAL_TITLE, groupGoals } from './goalsBoardModel';
import type { GoalChange, GoalDraft } from './goalsBoardStore';

export type GoalsBoardActions = {
  add(draft: GoalDraft): Promise<string | null>;
  change(goalId: string, change: GoalChange): Promise<string | null>;
  remove(goalId: string): Promise<string | null>;
};

export type GoalsBoardPanelProps = {
  board: GoalsBoard;
  actions: GoalsBoardActions;
  /** Открытый проект: новая задача по умолчанию идёт в него. */
  currentProject?: { projectId: string; name: string } | null;
  /** Открытый чат: задачу можно привязать к нему. */
  currentSession?: { id: string; title: string } | null;
  /** Перейти в привязанный чат. */
  onOpenChat?(sessionId: string): void;
  /** Высокая колонка (вкладка рабочего стола) или окошко из шапки. */
  variant?: 'popover' | 'tab';
};

/**
 * «Доска целей»: поле «добавить», задачи по проектам, «Сделано» и «Стереть».
 * Только рисует и зовёт `actions`; данные — `goalsBoardStore`.
 */
export default function GoalsBoardPanel({
  board,
  actions,
  currentProject,
  currentSession,
  onOpenChat,
  variant = 'popover',
}: GoalsBoardPanelProps) {
  const [text, setText] = useState('');
  const [scope, setScope] = useState<'project' | 'general'>('project');
  const [toChat, setToChat] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDone, setShowDone] = useState(false);

  const groups = useMemo(() => groupGoals(board.open, currentProject?.projectId), [board.open, currentProject?.projectId]);
  const inProject = Boolean(currentProject) && scope === 'project';

  const run = async (action: () => Promise<string | null>): Promise<boolean> => {
    setBusy(true);
    const failure = await action();
    setBusy(false);
    setError(failure);
    return failure === null;
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    const ok = await run(() => actions.add({
      text: value,
      projectId: inProject ? currentProject!.projectId : null,
      sessionId: inProject && toChat && currentSession ? currentSession.id : null,
    }));
    if (ok) setText('');
  };

  return (
    <div className={variant === 'tab' ? 'flex h-full min-h-0 flex-col' : 'flex flex-col'} data-goals-board={variant}>
      <div className="border-b border-border/60 px-3 py-2">
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={GOAL_TEXT_MAX}
            placeholder="Новая цель или задача…"
            aria-label="Новая цель или задача"
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <button
            type="submit"
            disabled={!text.trim() || busy}
            className="flex h-8 flex-shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Добавить
          </button>
        </form>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          {currentProject && (
            <div role="group" aria-label="Куда" className="flex items-center rounded-full bg-muted/60 p-0.5">
              <ScopeButton active={scope === 'project'} onClick={() => setScope('project')}>
                {currentProject.name}
              </ScopeButton>
              <ScopeButton active={scope === 'general'} onClick={() => setScope('general')}>
                {GENERAL_TITLE}
              </ScopeButton>
            </div>
          )}
          {inProject && currentSession && (
            <label className="flex cursor-pointer items-center gap-1 text-muted-foreground">
              <input type="checkbox" checked={toChat} onChange={(event) => setToChat(event.target.checked)} className="h-3 w-3" />
              к этому чату
            </label>
          )}
        </div>
        {error && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      </div>

      <div className={variant === 'tab' ? 'min-h-0 flex-1 overflow-y-auto' : ''}>
        {groups.length === 0 && (
          <p className="px-3 py-4 text-sm text-muted-foreground">
            Пока пусто. Напишите, что хотите сделать, — задача встанет здесь и будет видна в шапке.
          </p>
        )}
        {groups.map((group) => (
          <section key={group.key} className="px-3 pt-2" data-goal-group={group.key}>
            <h3 className="flex items-center gap-1.5 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              <span className="truncate">{group.title}</span>
              {group.current && <span className="rounded bg-primary/10 px-1 text-[10px] normal-case tracking-normal text-primary">открыт</span>}
              <span className="ml-auto tabular-nums">{group.goals.length}</span>
            </h3>
            <ul className="space-y-0.5 pb-1">
              {group.goals.map((goal) => (
                <GoalRow
                  key={goal.id}
                  goal={goal}
                  currentSession={currentSession}
                  onOpenChat={onOpenChat}
                  onChange={(change) => run(() => actions.change(goal.id, change))}
                  onRemove={() => run(() => actions.remove(goal.id))}
                />
              ))}
            </ul>
          </section>
        ))}

        {board.done.length > 0 && (
          <section className="border-t border-border/60 px-3 py-2">
            <button
              type="button"
              onClick={() => setShowDone((value) => !value)}
              className="flex w-full items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
              aria-expanded={showDone}
            >
              {showDone ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              Сделано · {board.done.length}
            </button>
            {showDone && (
              <ul className="mt-1 space-y-0.5">
                {board.done.map((goal) => (
                  <li key={goal.id} className="group flex items-center gap-2 rounded-md px-1 py-0.5 text-sm">
                    <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-500" />
                    <span className="min-w-0 flex-1 truncate text-muted-foreground line-through" title={goal.text}>{goal.text}</span>
                    <span className="flex-shrink-0 text-[10px] text-muted-foreground">{doneWhen(goal.doneAt)}</span>
                    <IconButton label="Вернуть на доску" onClick={() => void run(() => actions.change(goal.id, { done: false }))}>
                      <RotateCcw className="h-3.5 w-3.5" />
                    </IconButton>
                    <IconButton label="Стереть" onClick={() => void run(() => actions.remove(goal.id))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function ScopeButton({ active, onClick, children }: { active: boolean; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`max-w-44 truncate rounded-full px-2 py-0.5 ${active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
    >
      {children}
    </button>
  );
}

function IconButton({ label, onClick, danger, children }: { label: string; onClick(): void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent ${danger ? 'text-rose-600 hover:text-rose-600 dark:text-rose-400' : 'hover:text-foreground'}`}
    >
      {children}
    </button>
  );
}

function GoalRow({
  goal,
  currentSession,
  onOpenChat,
  onChange,
  onRemove,
}: {
  goal: BoardGoal;
  currentSession?: { id: string; title: string } | null;
  onOpenChat?(sessionId: string): void;
  onChange(change: GoalChange): Promise<boolean>;
  onRemove(): Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal.text);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const knownTitle = currentSession && currentSession.id === goal.sessionId ? currentSession.title : null;
  // Привязать к открытому чату можно задачу его проекта или общую — чат сам решит проект.
  const canLinkHere = Boolean(currentSession) && goal.sessionId !== currentSession?.id;

  if (editing) {
    return (
      <li className="flex items-center gap-1.5 py-0.5">
        <form
          className="flex min-w-0 flex-1 items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            const value = draft.trim();
            if (!value) return;
            void onChange({ text: value }).then((ok) => ok && setEditing(false));
          }}
        >
          <input
            autoFocus
            value={draft}
            maxLength={GOAL_TEXT_MAX}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setEditing(false);
                setDraft(goal.text);
              }
            }}
            aria-label="Текст задачи"
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <IconButton label="Сохранить" onClick={() => void onChange({ text: draft.trim() }).then((ok) => ok && setEditing(false))}>
            <Check className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Отмена" onClick={() => { setEditing(false); setDraft(goal.text); }}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </form>
      </li>
    );
  }

  return (
    <li className="group flex items-start gap-2 rounded-md px-1 py-1 hover:bg-accent/40" data-goal-id={goal.id}>
      <button
        type="button"
        onClick={() => void onChange({ done: true })}
        title="Сделано — убрать с доски"
        aria-label={`Сделано: ${goal.text}`}
        className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full border border-muted-foreground/60 text-transparent hover:border-emerald-500 hover:bg-emerald-500/10 hover:text-emerald-500"
      >
        <Check className="h-3 w-3" strokeWidth={3} />
      </button>
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm leading-snug text-foreground">{goal.text}</p>
        {goal.sessionId && (
          <button
            type="button"
            onClick={() => onOpenChat?.(goal.sessionId!)}
            className="mt-0.5 flex max-w-full items-center gap-1 text-[11px] text-primary hover:underline"
            title="Открыть чат"
          >
            <MessageSquare className="h-3 w-3 flex-shrink-0" />
            <span className="truncate">{chatLabel(goal, knownTitle)}</span>
          </button>
        )}
      </div>
      <div className={`flex flex-shrink-0 items-center ${confirmRemove ? '' : 'opacity-40 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100'}`}>
        {canLinkHere && (
          <IconButton label="Привязать к этому чату" onClick={() => void onChange({ sessionId: currentSession!.id })}>
            <MessageSquare className="h-3.5 w-3.5" />
          </IconButton>
        )}
        <IconButton label="Наверх" onClick={() => void onChange({ top: true })}>
          <ArrowUp className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton label="Изменить" onClick={() => { setDraft(goal.text); setEditing(true); }}>
          <Pencil className="h-3.5 w-3.5" />
        </IconButton>
        {confirmRemove ? (
          <>
            <button
              type="button"
              onClick={() => void onRemove()}
              className="h-6 rounded-md bg-rose-600 px-1.5 text-[11px] font-medium text-white"
            >
              Стереть
            </button>
            <IconButton label="Не стирать" onClick={() => setConfirmRemove(false)}>
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </>
        ) : (
          <IconButton label="Стереть" danger onClick={() => setConfirmRemove(true)}>
            <Trash2 className="h-3.5 w-3.5" />
          </IconButton>
        )}
      </div>
    </li>
  );
}

import React, { useState } from 'react';
import { Check, ChevronDown, RotateCcw, X } from 'lucide-react';

import { isIdeaReady, type ImprovementIdea } from '../../../shared/improvement-ideas';

export type IdeaCardAction = 'implement' | 'skip' | 'restore' | 'sync';

export type IdeaTriageListProps = {
  ideas: ImprovementIdea[];
  isProcessing: boolean;
  /** -1 = implementing batch, -2 = skipping batch, > 0 = single idea id. */
  pending: number | null;
  error: string;
  selectedIds: ReadonlySet<number>;
  onToggleSelect: (id: number) => void;
  onClearSelection: () => void;
  onImplementBatch: (ids: number[]) => void;
  onSkipBatch: (ids: number[]) => void;
  onAction: (id: number, action: IdeaCardAction) => void;
  showStarted?: boolean;
  emptyReadyText?: string;
};

const ACTION_BTN =
  'inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

export function IdeaTriageList({
  ideas,
  isProcessing,
  pending,
  error,
  selectedIds,
  onToggleSelect,
  onClearSelection,
  onImplementBatch,
  onSkipBatch,
  onAction,
  showStarted = true,
  emptyReadyText,
}: IdeaTriageListProps) {
  const [showSkipped, setShowSkipped] = useState(false);

  const ready = ideas.filter(isIdeaReady);
  const started = showStarted ? ideas.filter((idea) => idea.status === 'started' || idea.status === 'starting') : [];
  const skipped = ideas.filter((idea) => idea.status === 'skipped');

  const selectedReady = ready.filter((idea) => selectedIds.has(idea.id));
  const hasSubsetSelection = selectedReady.length > 0 && selectedReady.length < ready.length;
  const batchIds = (hasSubsetSelection ? selectedReady : ready).map((idea) => idea.id);
  const batchLabel =
    pending === -1
      ? 'Запускаю…'
      : hasSubsetSelection
        ? `Реализовать выбранные · ${selectedReady.length}`
        : `Реализовать оставшиеся · ${ready.length}`;

  return (
    <div>
      {ready.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isProcessing || pending !== null}
              onClick={() => onImplementBatch(batchIds)}
              className={`${ACTION_BTN} border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20`}
            >
              <Check aria-hidden="true" className="h-3.5 w-3.5" />
              {batchLabel}
            </button>
            {hasSubsetSelection && (
              <button
                type="button"
                disabled={pending !== null}
                onClick={onClearSelection}
                className={`${ACTION_BTN} text-muted-foreground`}
              >
                Сбросить выбор
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => onSkipBatch(ready.map((idea) => idea.id))}
            className={`${ACTION_BTN} text-muted-foreground hover:bg-destructive/10 hover:text-destructive`}
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
            {pending === -2 ? 'Скипаю…' : 'Скипнуть все'}
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {error}
        </p>
      )}

      {ready.length === 0 && emptyReadyText && (
        <p className="py-3 text-xs leading-relaxed text-muted-foreground">{emptyReadyText}</p>
      )}

      {ready.map((idea) => {
        const isSelected = selectedIds.has(idea.id);
        return (
          <article
            key={idea.id}
            data-idea-id={idea.id}
            data-idea-selected={isSelected ? 'true' : 'false'}
            className={`border-t border-border py-3 transition-colors ${isSelected ? 'rounded-lg bg-primary/5 px-2 -mx-2' : ''}`}
          >
            <div className="flex items-start gap-2.5">
              <button
                type="button"
                role="checkbox"
                aria-checked={isSelected}
                aria-label={isSelected ? 'Снять отметку с идеи' : 'Отметить идею для реализации'}
                title={isSelected ? 'Снять отметку' : 'Отметить галочкой'}
                disabled={pending !== null}
                onClick={() => onToggleSelect(idea.id)}
                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                  isSelected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-transparent text-transparent hover:border-primary/60 hover:text-primary/50'
                }`}
              >
                <Check aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.5]" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground">{idea.text}</p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isProcessing || pending !== null}
                    onClick={() => onAction(idea.id, 'implement')}
                    className={`${ACTION_BTN} border border-border text-primary`}
                  >
                    {pending === idea.id ? 'Подожди…' : 'Реализовать'}
                  </button>
                  <button
                    type="button"
                    disabled={pending !== null}
                    onClick={() => onAction(idea.id, 'skip')}
                    title="Скипнуть идею — убрать из списка"
                    className={`${ACTION_BTN} text-muted-foreground hover:bg-destructive/10 hover:text-destructive`}
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                    Скипнуть
                  </button>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {idea.vaultError || (idea.vaultPath ? 'В Obsidian' : 'Сохраняется в Obsidian…')}
                  </span>
                  {idea.vaultError && (
                    <button
                      type="button"
                      disabled={pending !== null}
                      onClick={() => onAction(idea.id, 'sync')}
                      className={`${ACTION_BTN} underline underline-offset-4`}
                    >
                      Повторить запись
                    </button>
                  )}
                </div>
              </div>
            </div>
          </article>
        );
      })}

      {started.map((idea) => (
        <article key={idea.id} className="border-t border-border py-2.5 opacity-80">
          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{idea.text}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {idea.status === 'started'
                ? 'Запущено — результат в этом чате'
                : 'Запуск не подтверждён — проверь чат'}
            </span>
            <span className="ml-auto">{idea.vaultError || (idea.vaultPath ? 'В Obsidian' : 'Сохраняется в Obsidian…')}</span>
            {idea.vaultError && (
              <button
                type="button"
                disabled={pending !== null}
                onClick={() => onAction(idea.id, 'sync')}
                className={`${ACTION_BTN} underline underline-offset-4`}
              >
                Повторить запись
              </button>
            )}
          </div>
        </article>
      ))}

      {skipped.length > 0 && (
        <div className="border-t border-border pt-1.5">
          <button
            type="button"
            aria-expanded={showSkipped}
            onClick={() => setShowSkipped((prev) => !prev)}
            className="flex min-h-8 w-full items-center gap-1.5 rounded-md px-1 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <ChevronDown
              aria-hidden="true"
              className={`h-3.5 w-3.5 shrink-0 transition-transform ${showSkipped ? 'rotate-180' : ''}`}
            />
            <span>Пропущено · {skipped.length}</span>
          </button>
          {showSkipped && (
            <div className="pb-1">
              {skipped.map((idea) => (
                <article key={idea.id} className="border-t border-border/60 py-2">
                  <div className="flex items-start justify-between gap-2">
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground line-through">
                      {idea.text}
                    </p>
                    <button
                      type="button"
                      disabled={pending !== null}
                      onClick={() => onAction(idea.id, 'restore')}
                      className={`${ACTION_BTN} shrink-0 text-muted-foreground hover:text-foreground`}
                    >
                      <RotateCcw aria-hidden="true" className="h-3 w-3" />
                      Вернуть
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {isProcessing && ready.length > 0 && (
        <p className="py-2 text-xs text-muted-foreground">
          Реализация доступна после завершения текущего ответа.
        </p>
      )}
    </div>
  );
}

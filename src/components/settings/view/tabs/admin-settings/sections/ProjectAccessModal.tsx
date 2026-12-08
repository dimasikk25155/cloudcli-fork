import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, DialogContent, DialogTitle } from '../../../../../../shared/view/ui';
import { cn } from '../../../../../../lib/utils';
import type { AdminProjectItem, ProjectSwitchesView } from '../types';
import { SWITCH_KEYS, switchesOf, type SwitchKey } from '../projectSwitchesModel';

type ProjectAccessModalProps = {
  open: boolean;
  projects: AdminProjectItem[];
  selectedProjectIds: string[];
  onToggleProjectId: (projectId: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  onSave: () => void;
  onClose: () => void;
  /** The user is an admin: not fenced, no switches. */
  isAdmin?: boolean;
  switches?: Record<string, ProjectSwitchesView>;
  onToggleSwitch?: (projectId: string, key: SwitchKey) => void;
  onRulesChange?: (projectId: string, rules: string) => void;
  saveError?: string | null;
};

type SwitchRowProps = {
  projectId: string;
  value: ProjectSwitchesView;
  onToggleSwitch?: (projectId: string, key: SwitchKey) => void;
  onRulesChange?: (projectId: string, rules: string) => void;
};

function SwitchRow({ projectId, value, onToggleSwitch, onRulesChange }: SwitchRowProps) {
  const { t } = useTranslation('settings');
  const [rulesOpen, setRulesOpen] = useState(Boolean(value.rules));
  const hasRules = Boolean(value.rules.trim());

  return (
    <div className="ml-7 mt-1 space-y-2 pb-1">
      <div className="flex flex-wrap gap-1.5">
        {SWITCH_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={value[key]}
            title={t(`admin.switches.${key}Hint`)}
            onClick={() => onToggleSwitch?.(projectId, key)}
            className={cn(
              'rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
              value[key]
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-input bg-card text-muted-foreground hover:text-foreground',
            )}
          >
            {value[key] ? '✓ ' : ''}{t(`admin.switches.${key}`)}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={rulesOpen}
          onClick={() => setRulesOpen((open) => !open)}
          className={cn(
            'rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
            hasRules
              ? 'border-primary text-foreground'
              : 'border-dashed border-input text-muted-foreground hover:text-foreground',
          )}
        >
          {hasRules ? '✎ ' : '+ '}{t('admin.switches.rules')}
        </button>
      </div>
      {rulesOpen && (
        <div className="space-y-1">
          <textarea
            value={value.rules}
            maxLength={2000}
            rows={2}
            placeholder={t('admin.switches.rulesPlaceholder')}
            onChange={(event) => onRulesChange?.(projectId, event.target.value)}
            className="w-full resize-y rounded-md border border-input bg-card px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-primary"
          />
          {value.baseRules && (
            <p className="text-[11px] text-muted-foreground">
              {t('admin.switches.baseRules')} {value.baseRules}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function ProjectAccessModal({
  open,
  projects,
  selectedProjectIds,
  onToggleProjectId,
  onSelectAll,
  onClearAll,
  onSave,
  onClose,
  isAdmin = false,
  switches = {},
  onToggleSwitch,
  onRulesChange,
  saveError = null,
}: ProjectAccessModalProps) {
  const { t } = useTranslation('settings');

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="p-6">
        <DialogTitle>{t('admin.accessModal.title')}</DialogTitle>
        <h3 className="mb-2 text-lg font-semibold">{t('admin.accessModal.title')}</h3>
        <p className="mb-4 text-xs text-muted-foreground">
          {isAdmin ? t('admin.switches.admin') : t('admin.switches.hint')}
        </p>

        {projects.length === 0 ? (
          <p className="text-sm italic text-muted-foreground">{t('admin.accessModal.noProjects')}</p>
        ) : (
          <>
            <div className="mb-2 flex gap-2">
              <Button size="sm" variant="outline" onClick={onSelectAll}>
                {t('admin.accessModal.selectAll')}
              </Button>
              <Button size="sm" variant="outline" onClick={onClearAll}>
                {t('admin.accessModal.clearAll')}
              </Button>
            </div>
            <div className="max-h-[60vh] space-y-1 overflow-y-auto rounded-lg border p-2">
              {projects.map((project) => {
                const selected = selectedProjectIds.includes(project.projectId);
                return (
                  <div key={project.projectId} className={cn('rounded-md px-1 py-1', selected && !isAdmin && 'bg-muted/40')}>
                    <label className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => onToggleProjectId(project.projectId)}
                        className="h-4 w-4 rounded border-input bg-card text-primary focus:ring-2 focus:ring-primary"
                      />
                      <span className="text-sm">{project.customProjectName || project.path}</span>
                    </label>
                    {selected && !isAdmin && (
                      <SwitchRow
                        projectId={project.projectId}
                        value={switchesOf(switches, project.projectId)}
                        onToggleSwitch={onToggleSwitch}
                        onRulesChange={onRulesChange}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {saveError && (
          <p className="mt-3 text-sm text-destructive">{t('admin.switches.saveError', { error: saveError })}</p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>{t('admin.accessModal.cancelButton')}</Button>
          <Button onClick={onSave}>{t('admin.accessModal.saveButton')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

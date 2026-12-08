import type { ProjectSwitches, ProjectSwitchesView } from './types';

/** On/off switches of a row, in the order they are drawn. */
export const SWITCH_KEYS = ['deploy', 'grok', 'kie'] as const;
export type SwitchKey = typeof SWITCH_KEYS[number];

/** A project without stored switches: everything paid and deploy is off. */
export const DEFAULT_SWITCHES: ProjectSwitchesView = {
  deploy: false,
  grok: false,
  kie: false,
  rules: '',
  baseRules: null,
};

export function switchesOf(
  permissions: Record<string, ProjectSwitchesView>,
  projectId: string,
): ProjectSwitchesView {
  return permissions[projectId] ?? DEFAULT_SWITCHES;
}

function sameSwitches(a: ProjectSwitches, b: ProjectSwitches): boolean {
  return a.deploy === b.deploy && a.grok === b.grok && a.kie === b.kie && a.rules.trim() === b.rules.trim();
}

/**
 * Rows to send on save: only granted projects whose switches changed. A
 * project unticked in the same save keeps its stored switches (it is closed
 * by the access list anyway, and ticking it back restores them).
 */
export function changedSwitches(
  selectedProjectIds: readonly string[],
  draft: Record<string, ProjectSwitchesView>,
  original: Record<string, ProjectSwitchesView>,
): Record<string, ProjectSwitches> {
  const result: Record<string, ProjectSwitches> = {};
  for (const projectId of selectedProjectIds) {
    const next = switchesOf(draft, projectId);
    if (sameSwitches(next, switchesOf(original, projectId))) continue;
    result[projectId] = { deploy: next.deploy, grok: next.grok, kie: next.kie, rules: next.rules.trim() };
  }
  return result;
}

export function toggleSwitch(
  draft: Record<string, ProjectSwitchesView>,
  projectId: string,
  key: SwitchKey,
): Record<string, ProjectSwitchesView> {
  const current = switchesOf(draft, projectId);
  return { ...draft, [projectId]: { ...current, [key]: !current[key] } };
}

export function setRules(
  draft: Record<string, ProjectSwitchesView>,
  projectId: string,
  rules: string,
): Record<string, ProjectSwitchesView> {
  return { ...draft, [projectId]: { ...switchesOf(draft, projectId), rules } };
}

/** Switch keys that are on, for the compact summary in the user list. */
export function enabledSwitches(switches: ProjectSwitches): Array<SwitchKey | 'rules'> {
  const on: Array<SwitchKey | 'rules'> = SWITCH_KEYS.filter((key) => switches[key]);
  if (switches.rules.trim()) on.push('rules');
  return on;
}

import type { SidebarGroupsTree, SidebarItemType } from '../../../../shared/sidebar-groups';
import {
  actionKeys,
  runFetchAttempt,
  type ReliableActionQueue,
} from '../../../utils/reliableActionQueue';

import { EMPTY_GROUPS_TREE } from './groupsModel';

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;

export type GroupsStoreOptions = {
  queue?: ReliableActionQueue;
};

const BASE = '/api/sidebar-groups';

/**
 * The user's groups tree as the server holds it. Every action sends the
 * change and takes the answer (the whole tree) as the new state; the server
 * also sends `sidebar_groups_changed` to the user's other devices.
 */
export function createGroupsStore(fetcher: FetchLike, options: GroupsStoreOptions = {}) {
  let tree: SidebarGroupsTree = EMPTY_GROUPS_TREE;
  const listeners = new Set<() => void>();
  const { queue } = options;
  const set = (next: SidebarGroupsTree) => {
    tree = next;
    listeners.forEach((listener) => listener());
  };

  const applyPayload = (payload: unknown) => {
    const typed = payload as { data?: SidebarGroupsTree } | null;
    if (typed?.data && Array.isArray(typed.data.groups)) {
      set({ groups: typed.data.groups, pins: typed.data.pins ?? [] });
    }
  };

  async function call(method: string, path = '', body?: unknown): Promise<void> {
    try {
      const response = await fetcher(`${BASE}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) return; // MOD_OFF or a refusal: keep what is shown
      applyPayload(await response.json());
    } catch {
      // Offline: the next frame or refresh brings the tree back.
    }
  }

  async function queuedCall(
    key: string,
    label: string,
    doneLabel: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<void> {
    if (!queue) {
      await call(method, path, body);
      return;
    }
    const { promise } = queue.enqueue({
      key,
      label,
      doneLabel,
      run: (signal) =>
        runFetchAttempt(
          () => fetcher(`${BASE}${path}`, {
            method,
            headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
          }),
          {
            fallbackError: 'Не удалось сохранить изменение',
            parseSuccess: (response) => response.json(),
          },
        ),
      onSuccess: (payload) => {
        applyPayload(payload);
      },
    });
    await promise;
  }

  const id = encodeURIComponent;
  return {
    get: () => tree,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: () => call('GET'),
    create: (name: string) => call('POST', '', { name }),
    rename: (groupId: string, name: string) =>
      queuedCall(
        actionKeys.sidebarGroupRename(groupId),
        'Переименование группы',
        'Группа переименована',
        'PATCH',
        `/${id(groupId)}`,
        { name },
      ),
    setCollapsed: (groupId: string, collapsed: boolean) => call('PATCH', `/${id(groupId)}`, { collapsed }),
    reorder: (ids: string[]) => call('PUT', '/order', { ids }),
    remove: (groupId: string) => call('DELETE', `/${id(groupId)}`),
    /** Replaces one group's members: used to add (append) or take out an item. */
    setItems: (groupId: string, items: Array<{ type: SidebarItemType; id: string }>) => call('PUT', `/${id(groupId)}/items`, { items }),
    pin: (sessionId: string) =>
      queuedCall(
        actionKeys.sidebarPin(sessionId),
        'Закрепление сессии',
        'Сессия закреплена',
        'PUT',
        `/pins/${id(sessionId)}`,
      ),
    unpin: (sessionId: string) =>
      queuedCall(
        actionKeys.sidebarPin(sessionId),
        'Открепление сессии',
        'Сессия откреплена',
        'DELETE',
        `/pins/${id(sessionId)}`,
      ),
  };
}

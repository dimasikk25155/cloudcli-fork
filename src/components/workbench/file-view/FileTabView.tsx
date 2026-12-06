/**
 * Вкладка рабочего стола `file`: сама спрашивает сервер, где файл, и показывает
 * его; состояние держит контроллер по `ref` вкладки (холст размонтирует
 * неактивные вкладки — повторно искать при каждом переключении незачем).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { parseFileTabRef } from '../../../../shared/file-open';
import { sendToComposer } from '../../../utils/composerDraft';
import { workbenchStore } from '../useWorkbench';
import type { WorkbenchRenderContext, WorkbenchTab } from '../workbenchTabs';

import { FileTabNotice } from './FileTabParts';
import { FileTabScreenView } from './FileTabScreen';
import { openFile } from './fileOpenApi';
import { createFileTabController, fileTabControllerFor } from './fileTabController';
import { askAgentText, fileNameOf, fileTabScreen, requestFolderView, type FileTabAction } from './fileTabModel';

/** Уже этой ширины шапка оставляет только значки (холст справа бывает узким и на компьютере). */
const COMPACT_WIDTH = 560;

function useCompact(): [React.RefObject<HTMLDivElement>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width > 0 && entry.contentRect.width < COMPACT_WIDTH));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, compact];
}

const readOpenSeq = () => workbenchStore.getOpenSeq();

function FileTabBody({ tabRef, projectId, path, context }: { tabRef: string; projectId: string; path: string; context: WorkbenchRenderContext }) {
  const controller = useMemo(
    () => fileTabControllerFor(tabRef, () => createFileTabController({ projectId, requested: path, open: (id, target) => openFile(id, target) })),
    [tabRef, projectId, path],
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  // Повторный клик по тому же пути в чате открывает ту же вкладку (растёт openSeq).
  const openSeq = useSyncExternalStore(workbenchStore.subscribe, readOpenSeq, readOpenSeq);
  const [rootRef, compact] = useCompact();

  useEffect(() => {
    if (context.isActive) controller.show();
  }, [controller, context.isActive, openSeq]);

  const screen = fileTabScreen(state.load, { requested: path, target: state.target, alternatives: state.alternatives });
  const { closeTab, onFileOpen } = context;

  const onAction = useCallback((action: FileTabAction) => {
    if (action === 'retry') controller.refresh();
    else if (action === 'close') closeTab();
    else if (screen.kind === 'notice') sendToComposer(askAgentText(screen));
  }, [controller, closeTab, screen]);

  return (
    <div ref={rootRef} className="h-full min-h-0">
      <FileTabScreenView
        name={fileNameOf(state.target)}
        screen={screen}
        compact={compact}
        handlers={{
          onAction,
          onPick: controller.pick,
          onRefresh: controller.refresh,
          onViewFailed: controller.viewFailed,
          onEditor: onFileOpen ? (filePath) => onFileOpen(filePath) : undefined,
          onFolder: requestFolderView,
        }}
      />
    </div>
  );
}

export default function FileTabView({ tab, context }: { tab: WorkbenchTab; context: WorkbenchRenderContext }) {
  const parsed = tab.ref ? parseFileTabRef(tab.ref) : null;
  if (!tab.ref || !parsed) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <FileTabNotice
          screen={{ kind: 'notice', tone: 'error', title: 'Вкладка без файла', text: 'В этой вкладке не записан путь к файлу. Открой файл заново из чата.', primary: 'close', secondary: [] }}
          onAction={() => context.closeTab()}
        />
      </div>
    );
  }
  return <FileTabBody key={tab.ref} tabRef={tab.ref} projectId={parsed.projectId} path={parsed.path} context={context} />;
}

/**
 * Вкладка `file` по готовому экрану модели: шапка + содержимое, скелет, выбор
 * или экран-объяснение. Без запросов и хранилищ — рендер-тесты рисуют её как есть.
 */
import React from 'react';

import { fileViewKindForPath } from '../../../../shared/file-open';

import { FileChooseList, FileFolderList, FileTabHeader, FileTabNotice, FileTabSkeleton, OpenedFromLine } from './FileTabParts';
import { FileContent } from './FileViewers';
import { dirOf, folderOfFile, type FileTabAction, type FileTabScreen } from './fileTabModel';

export type FileTabHandlers = {
  onAction: (action: FileTabAction) => void;
  onPick: (path: string) => void;
  onRefresh: () => void;
  onViewFailed: () => void;
  /** Нет — кнопки «Редактор» нет (нет редактора в этом месте). */
  onEditor?: (path: string) => void;
  onFolder?: (dirPath: string) => void;
};

export function FileTabScreenView({
  name,
  screen,
  compact,
  handlers,
  now,
}: {
  /** Имя из пути чата: видно ещё до ответа сервера. */
  name: string;
  screen: FileTabScreen;
  compact: boolean;
  handlers: FileTabHandlers;
  now?: number;
}) {
  if (screen.kind === 'loading') return <FileTabSkeleton name={name} kind={fileViewKindForPath(name)} />;

  if (screen.kind === 'file') {
    const { file, view } = screen;
    const folderOf = folderOfFile(file);
    // Папка мака — прежнее окно папки; папка Windows — её список здесь же.
    const onFolder = !folderOf
      ? undefined
      : folderOf.where === 'windows'
        ? () => handlers.onPick(folderOf.path)
        : handlers.onFolder ? () => handlers.onFolder?.(folderOf.path) : undefined;
    return (
      <div className="flex h-full min-h-0 flex-col" data-file-tab="file" data-file-kind={screen.viewKind}>
        <FileTabHeader
          name={file.name}
          kind={view.kind}
          origin={file.origin}
          path={file.dir || dirOf(file.path) || file.path}
          alternatives={screen.alternatives}
          compact={compact}
          now={now}
          actions={{
            downloadUrl: view.downloadUrl,
            onEditor: view.editable && handlers.onEditor ? () => handlers.onEditor?.(file.path) : undefined,
            onFolder,
            onRefresh: handlers.onRefresh,
            onPick: handlers.onPick,
          }}
        />
        {screen.openedFrom && <OpenedFromLine path={screen.openedFrom} />}
        <div className="relative min-h-0 flex-1">
          <FileContent file={file} view={view} viewKind={screen.viewKind} compact={compact} onViewFailed={handlers.onViewFailed} />
        </div>
      </div>
    );
  }

  if (screen.kind === 'folder') {
    return (
      <div className="flex h-full min-h-0 flex-col" data-file-tab="folder">
        <FileFolderList screen={screen} compact={compact} onPick={handlers.onPick} onRefresh={handlers.onRefresh} now={now} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-file-tab={screen.kind}>
      {screen.kind === 'choose' ? (
        <FileChooseList screen={screen} onPick={handlers.onPick} now={now} />
      ) : (
        <FileTabNotice screen={screen} onAction={handlers.onAction} />
      )}
    </div>
  );
}

/**
 * Markdown во вкладке `file` — тем же `Markdown`, что в чате. Отдельный модуль,
 * грузится лениво: подсветка кода и формулы нужны только этому виду.
 */
import React from 'react';

import { Markdown } from '../../chat/view/subcomponents/Markdown';

import { TextSkeleton } from './FileTabParts';
import { useViewText } from './useViewText';

export default function FileMarkdownViewer({ url, onViewFailed }: { url: string; onViewFailed: () => void }) {
  const { text, error } = useViewText(url, onViewFailed);
  return (
    <div className="h-full overflow-auto" data-file-markdown>
      {error ? (
        <p role="alert" className="p-6 text-center text-sm text-destructive">Не удалось прочитать файл: {error}</p>
      ) : text === null ? (
        <TextSkeleton />
      ) : (
        <article className="mx-auto w-full max-w-3xl px-5 py-6 sm:px-8">
          <Markdown className="prose prose-sm max-w-none dark:prose-invert">{text}</Markdown>
        </article>
      )}
    </div>
  );
}

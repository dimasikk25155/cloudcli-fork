/**
 * Просмотрщики вкладки `file` по виду файла. Всё грузится по ссылке с токеном
 * (`view.url`), без заголовка авторизации: так `<img>`, `<video>`, `<iframe>`
 * работают в любом браузере и на айфоне.
 */
import React, { Suspense, lazy, useState } from 'react';
import { Download, ExternalLink, Music } from 'lucide-react';

import type { FileOpenCandidate, FileOpenView, FileViewKind } from '../../../../shared/file-open';

import { FileKindTile, OriginBadge, TextSkeleton } from './FileTabParts';
import { formatBytes } from './fileTabModel';
import { useViewText } from './useViewText';

const FileMarkdownViewer = lazy(() => import('./FileMarkdownViewer'));

type ViewerProps = {
  file: FileOpenCandidate;
  view: FileOpenView;
  viewKind: FileViewKind;
  compact: boolean;
  /** Ссылка не открылась (устарел токен, 403): вкладка один раз перезапросит. */
  onViewFailed: () => void;
};

function InlineError({ message }: { message: string }) {
  return <p role="alert" className="m-auto max-w-sm p-6 text-center text-sm text-destructive">Не удалось прочитать файл: {message}</p>;
}

/** Текст и код: моноширинно, с номерами строк, без переноса. */
export function TextViewer({ text }: { text: string }) {
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  const numbers = lines.map((_, index) => index + 1).join('\n');
  return (
    <div className="flex min-h-full min-w-max font-mono text-xs leading-5" data-file-text>
      <pre aria-hidden className="sticky left-0 select-none border-r border-border/60 bg-muted/40 px-3 py-3 text-right text-muted-foreground/70">
        {numbers}
      </pre>
      <pre className="flex-1 whitespace-pre px-4 py-3 text-foreground">{lines.join('\n')}</pre>
    </div>
  );
}

function TextFile({ view, onViewFailed }: Pick<ViewerProps, 'view' | 'onViewFailed'>) {
  const { text, error } = useViewText(view.url, onViewFailed);
  return (
    <div className="h-full overflow-auto">
      {error ? <InlineError message={error} /> : text === null ? <TextSkeleton /> : <TextViewer text={text} />}
    </div>
  );
}

function ImageViewer({ file, view, onViewFailed }: Pick<ViewerProps, 'file' | 'view' | 'onViewFailed'>) {
  const [natural, setNatural] = useState(false);
  const image = (
    <img
      src={view.url}
      alt={file.name}
      draggable={false}
      onError={onViewFailed}
      onClick={() => setNatural((value) => !value)}
      title={natural ? 'Вписать в окно' : 'В натуральный размер'}
      className={`rounded-ui-md bg-[conic-gradient(hsl(var(--muted))_25%,transparent_0_50%,hsl(var(--muted))_0_75%,transparent_0)] bg-[length:16px_16px] shadow-2 ring-1 ring-border/50 ${natural ? 'm-auto max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in object-contain'}`}
    />
  );
  return natural ? (
    <div className="h-full overflow-auto bg-muted/20" data-file-image="natural">
      <div className="flex min-h-full min-w-full p-4">{image}</div>
    </div>
  ) : (
    <div className="flex h-full items-center justify-center overflow-hidden bg-muted/20 p-4" data-file-image="fit">{image}</div>
  );
}

const isIOS = (): boolean =>
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

function PdfViewer({ file, view, compact }: Pick<ViewerProps, 'file' | 'view' | 'compact'>) {
  const offerTab = compact || isIOS();
  return (
    <div className="flex h-full min-h-0 flex-col">
      {offerTab && (
        <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-muted/30 px-3 py-2">
          <span className="text-[11px] text-muted-foreground">На телефоне PDF удобнее смотреть отдельно</span>
          <a
            href={view.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 flex-shrink-0 items-center gap-1.5 rounded-ui-md bg-primary px-3 text-xs font-medium text-primary-foreground"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            Открыть во вкладке браузера
          </a>
        </div>
      )}
      {/* Белая «бумага» документа: страница без своего фона иначе легла бы на тему. */}
      <iframe title={file.name} src={view.url} className="min-h-0 w-full flex-1 border-0 bg-white" />
    </div>
  );
}

function HtmlViewer({ file, view }: Pick<ViewerProps, 'file' | 'view'>) {
  return (
    <iframe
      title={`Страница: ${file.name}`}
      src={view.url}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="h-full w-full border-0 bg-white"
    />
  );
}

function VideoViewer({ view, onViewFailed }: Pick<ViewerProps, 'view' | 'onViewFailed'>) {
  return (
    <div className="flex h-full items-center justify-center bg-muted/20 p-4">
      <video src={view.url} controls playsInline preload="metadata" onError={onViewFailed} className="max-h-full max-w-full rounded-ui-lg shadow-2" />
    </div>
  );
}

function AudioViewer({ file, view, onViewFailed }: Pick<ViewerProps, 'file' | 'view' | 'onViewFailed'>) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-md rounded-ui-2xl border border-border/60 bg-card/60 p-6 text-center shadow-1">
        <span className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-ui-2xl bg-primary/10 text-primary ring-1 ring-inset ring-primary/20" aria-hidden>
          <Music className="h-7 w-7" strokeWidth={1.75} />
        </span>
        <p className="mt-3 truncate text-sm font-semibold text-foreground">{file.name}</p>
        <p className="text-[11px] text-muted-foreground">{formatBytes(file.size)}</p>
        <audio src={view.url} controls preload="metadata" onError={onViewFailed} className="mt-4 w-full" />
      </div>
    </div>
  );
}

/** Вид, который внутри Neo3 не показывается (или текст больше 2 МБ): карточка и «Скачать». */
export function BinaryCard({ file, view, reason }: { file: FileOpenCandidate; view: FileOpenView; reason: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6" data-file-card>
      <div className="w-full max-w-sm text-center">
        <span className="inline-flex"><FileKindTile kind={view.kind} size="lg" /></span>
        <p className="mt-4 break-all text-base font-semibold text-foreground">{file.name}</p>
        <p className="mt-1 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <OriginBadge origin={file.origin} />
          {formatBytes(file.size)}
        </p>
        <p className="mx-auto mt-3 max-w-xs text-sm text-muted-foreground">{reason}</p>
        <a
          href={view.downloadUrl}
          download={file.name}
          className="mt-5 inline-flex h-10 items-center gap-2 rounded-ui-lg bg-primary px-4 text-sm font-medium text-primary-foreground shadow-1 transition-opacity duration-fast hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Download className="h-4 w-4" aria-hidden />
          Скачать
        </a>
      </div>
    </div>
  );
}

/** Содержимое найденного файла по его виду. */
export function FileContent(props: ViewerProps) {
  const { file, view, viewKind, compact, onViewFailed } = props;
  switch (viewKind) {
    case 'html':
      return <HtmlViewer file={file} view={view} />;
    case 'image':
      return <ImageViewer file={file} view={view} onViewFailed={onViewFailed} />;
    case 'pdf':
      return <PdfViewer file={file} view={view} compact={compact} />;
    case 'video':
      return <VideoViewer view={view} onViewFailed={onViewFailed} />;
    case 'audio':
      return <AudioViewer file={file} view={view} onViewFailed={onViewFailed} />;
    case 'markdown':
      return (
        <Suspense fallback={<TextSkeleton />}>
          <FileMarkdownViewer url={view.url} onViewFailed={onViewFailed} />
        </Suspense>
      );
    case 'text':
      return <TextFile view={view} onViewFailed={onViewFailed} />;
    default:
      return (
        <BinaryCard
          file={file}
          view={view}
          reason={view.kind === 'text' || view.kind === 'markdown'
            ? 'Текст больше 2 МБ — во вкладке его не показываю, удобнее скачать.'
            : 'Такой файл внутри Neo3 не показывается — его можно скачать.'}
        />
      );
  }
}

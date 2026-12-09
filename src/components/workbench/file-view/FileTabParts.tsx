/**
 * Части вкладки `file`: шапка, бейдж места, скелет загрузки, экраны «не нашёл /
 * не на связи / нет доступа» и список выбора. Только рисуют — решения в
 * `fileTabModel.ts`. Цвета — значения темы, без размытия руками (DESIGN.md).
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CornerLeftUp,
  Download,
  File,
  Folder,
  FileCode2,
  FileQuestion,
  FileText,
  Film,
  FolderOpen,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Info,
  Laptop,
  Layers,
  MessageSquarePlus,
  Monitor,
  Music,
  RotateCw,
  ShieldAlert,
  SquarePen,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';

import { fileViewKindForPath, isWindowsPath, type FileFolderEntry, type FileOpenCandidate, type FileOrigin, type FileViewKind } from '../../../../shared/file-open';

import { ORIGIN_LABELS, formatBytes, formatWhen, type FileTabAction, type FileTabScreen } from './fileTabModel';

const KIND_ICONS: Record<FileViewKind, LucideIcon> = {
  html: Globe,
  image: ImageIcon,
  pdf: FileText,
  video: Film,
  audio: Music,
  markdown: BookOpen,
  text: FileCode2,
  binary: File,
};

const KIND_LABELS: Record<FileViewKind, string> = {
  html: 'Страница',
  image: 'Картинка',
  pdf: 'PDF',
  video: 'Видео',
  audio: 'Звук',
  markdown: 'Markdown',
  text: 'Текст',
  binary: 'Файл',
};

export function FileKindTile({ kind, size = 'md' }: { kind: FileViewKind; size?: 'sm' | 'md' | 'lg' }) {
  const Icon = KIND_ICONS[kind];
  const box = size === 'lg' ? 'h-16 w-16 rounded-ui-2xl' : size === 'sm' ? 'h-8 w-8 rounded-ui-md' : 'h-10 w-10 rounded-ui-lg';
  const glyph = size === 'lg' ? 'h-7 w-7' : size === 'sm' ? 'h-4 w-4' : 'h-5 w-5';
  return (
    <span
      className={`inline-flex flex-shrink-0 items-center justify-center bg-primary/10 text-primary ring-1 ring-inset ring-primary/20 ${box}`}
      title={KIND_LABELS[kind]}
      aria-hidden
    >
      <Icon className={glyph} strokeWidth={1.75} />
    </span>
  );
}

const ORIGIN_STYLE: Record<FileOrigin, { icon: LucideIcon; tone: string }> = {
  mac: { icon: Laptop, tone: 'bg-muted text-muted-foreground ring-border' },
  archive: { icon: HardDrive, tone: 'bg-warning/10 text-warning ring-warning/25' },
  windows: { icon: Monitor, tone: 'bg-info/10 text-info ring-info/25' },
};

export function OriginBadge({ origin }: { origin: FileOrigin }) {
  const { icon: Icon, tone } = ORIGIN_STYLE[origin];
  return (
    <span
      data-origin={origin}
      className={`inline-flex flex-shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium leading-4 ring-1 ring-inset ${tone}`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {ORIGIN_LABELS[origin]}
    </span>
  );
}

/** Длинный путь: обрезается слева, конец (папка и имя) виден всегда. */
export function PathLine({ path, className = '' }: { path: string; className?: string }) {
  return (
    <span dir="rtl" title={path} className={`block truncate text-left font-mono ${className}`}>
      <bdi dir="ltr">{path}</bdi>
    </span>
  );
}

const iconAction =
  'inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-ui-md text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const labelAction =
  'inline-flex h-9 flex-shrink-0 items-center gap-1.5 rounded-ui-md border border-border/70 px-3 text-xs font-medium text-foreground transition-colors duration-fast hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export type FileHeaderActions = {
  downloadUrl?: string;
  onEditor?: () => void;
  onFolder?: () => void;
  onRefresh: () => void;
  onPick: (path: string) => void;
};

/** Шапка открытого файла: значок вида, имя, место, путь, действия и «Ещё N». */
export function FileTabHeader({
  name,
  kind,
  origin,
  path,
  alternatives,
  compact,
  actions,
  now,
}: {
  name: string;
  kind: FileViewKind;
  origin: FileOrigin | null;
  path: string;
  alternatives: FileOpenCandidate[];
  compact: boolean;
  actions: FileHeaderActions;
  now?: number;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  return (
    <header
      className={`relative flex flex-shrink-0 flex-wrap items-center gap-x-3 border-b border-border/60 px-3 sm:px-4 ${compact ? 'gap-y-1.5 pb-1.5 pt-2.5' : 'gap-y-2 py-2.5'}`}
      data-compact={compact || undefined}
    >
      <FileKindTile kind={kind} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-sm font-semibold text-foreground" title={name}>{name}</h2>
          {origin && <OriginBadge origin={origin} />}
        </div>
        <PathLine path={path} className="mt-0.5 text-[11px] leading-4 text-muted-foreground" />
      </div>
      {/* Узкий холст: действия своей строкой под именем — имя не сжимается в ноль. */}
      <div className={`flex items-center gap-0.5 ${compact ? 'w-full' : 'flex-shrink-0'}`} ref={menuRef}>
        {alternatives.length > 0 && (
          <button
            type="button"
            className={`${labelAction} ${compact ? 'mr-auto' : 'mr-1'}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Layers className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            Ещё {alternatives.length}
            <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform duration-fast ${menuOpen ? 'rotate-180' : ''}`} aria-hidden />
          </button>
        )}
        {compact && alternatives.length === 0 && <span className="mr-auto" />}
        {actions.downloadUrl && (compact ? (
          <a href={actions.downloadUrl} download={name} className={iconAction} aria-label="Скачать" title="Скачать">
            <Download className="h-4 w-4" aria-hidden />
          </a>
        ) : (
          <a href={actions.downloadUrl} download={name} className={`${labelAction} mr-1`}>
            <Download className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            Скачать
          </a>
        ))}
        {actions.onEditor && (
          <button type="button" className={iconAction} onClick={actions.onEditor} aria-label="Редактор" title="Открыть в редакторе">
            <SquarePen className="h-4 w-4" aria-hidden />
          </button>
        )}
        {actions.onFolder && (
          <button type="button" className={iconAction} onClick={actions.onFolder} aria-label="Папка" title="Показать папку">
            <FolderOpen className="h-4 w-4" aria-hidden />
          </button>
        )}
        <button type="button" className={iconAction} onClick={actions.onRefresh} aria-label="Обновить" title="Обновить">
          <RotateCw className="h-4 w-4" aria-hidden />
        </button>

        {menuOpen && (
          <div
            role="menu"
            className="glass-surface glass-dense absolute right-2 top-full z-30 mt-1.5 max-h-[min(24rem,70vh)] w-[min(28rem,calc(100%-1rem))] overflow-auto rounded-ui-xl p-1.5 shadow-3"
          >
            <p className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-muted-foreground">Другие файлы с этим именем</p>
            {alternatives.map((item) => (
              <button
                key={item.path}
                type="button"
                role="menuitem"
                className="flex w-full items-start gap-2.5 rounded-ui-lg px-2.5 py-2 text-left transition-colors duration-fast hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                onClick={() => {
                  setMenuOpen(false);
                  actions.onPick(item.path);
                }}
              >
                <FileKindTile kind={fileViewKindForPath(item.name)} size="sm" />
                <span className="min-w-0 flex-1">
                  <PathLine path={item.dir || item.path} className="text-xs text-foreground" />
                  <CandidateMeta candidate={item} now={now} />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}

/** Строка «Открыт отсюда: …» над содержимым, если показан не названный путь. */
export function OpenedFromLine({ path }: { path: string }) {
  return (
    <div className="flex flex-shrink-0 items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground sm:px-4">
      <Info className="h-3.5 w-3.5 flex-shrink-0 text-info" aria-hidden />
      <span className="flex-shrink-0">Открыт отсюда:</span>
      <PathLine path={path} className="min-w-0 flex-1 text-foreground/80" />
    </div>
  );
}

function CandidateMeta({ candidate, now }: { candidate: FileOpenCandidate; now?: number }) {
  const parts = [formatBytes(candidate.size), formatWhen(candidate.mtime, now)].filter(Boolean);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
      <OriginBadge origin={candidate.origin} />
      {candidate.inProject && (
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium leading-4 text-primary">в этом проекте</span>
      )}
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
    </span>
  );
}

/** Пока сервер ищет файл: шапка с именем и скелет содержимого, не пустой экран. */
export function FileTabSkeleton({ name, kind }: { name: string; kind: FileViewKind }) {
  const bar = 'rounded-ui-sm bg-muted animate-pulse motion-reduce:animate-none';
  return (
    <div className="flex h-full min-h-0 flex-col" role="status" aria-busy="true" data-file-tab-loading>
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-border/60 px-3 py-2.5 sm:px-4">
        <FileKindTile kind={kind} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-foreground">{name}</span>
            <span className={`h-4 w-14 rounded-full ${bar}`} />
          </div>
          <span className={`mt-1.5 block h-2.5 w-2/3 max-w-xs ${bar}`} />
        </div>
      </div>
      <div className="min-h-0 flex-1 p-4">
        <div className="flex h-full flex-col gap-3 rounded-ui-xl border border-border/50 bg-muted/20 p-5">
          <span className={`h-3 w-1/3 ${bar}`} />
          <span className={`h-3 w-5/6 ${bar}`} />
          <span className={`h-3 w-2/3 ${bar}`} />
          <span className={`mt-2 min-h-24 flex-1 rounded-ui-lg ${bar} opacity-60`} />
          <span className="text-center text-xs text-muted-foreground">Ищу файл…</span>
        </div>
      </div>
    </div>
  );
}

type Notice = Extract<FileTabScreen, { kind: 'notice' }>;

const ACTION_LABELS: Record<FileTabAction, { label: string; icon: LucideIcon }> = {
  retry: { label: 'Повторить', icon: RotateCw },
  ask: { label: 'Спросить агента', icon: MessageSquarePlus },
  close: { label: 'Закрыть вкладку', icon: X },
};

function noticeLook(screen: Notice): { icon: LucideIcon; tone: string } {
  switch (screen.tone) {
    case 'offline':
      return screen.path && isWindowsPath(screen.path)
        ? { icon: WifiOff, tone: 'bg-warning/10 text-warning ring-warning/25' }
        : { icon: HardDrive, tone: 'bg-warning/10 text-warning ring-warning/25' };
    case 'large':
      return { icon: FileText, tone: 'bg-info/10 text-info ring-info/25' };
    case 'forbidden':
      return { icon: ShieldAlert, tone: 'bg-destructive/10 text-destructive ring-destructive/25' };
    case 'error':
      return { icon: AlertTriangle, tone: 'bg-destructive/10 text-destructive ring-destructive/25' };
    default:
      return { icon: FileQuestion, tone: 'bg-muted text-muted-foreground ring-border' };
  }
}

/** Экран вместо содержимого: что случилось, названный путь и одна главная кнопка. */
export function FileTabNotice({ screen, onAction }: { screen: Notice; onAction: (action: FileTabAction) => void }) {
  const { icon: Icon, tone } = noticeLook(screen);
  const primary = ACTION_LABELS[screen.primary];
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6" data-file-tab-notice={screen.tone}>
      <div className="w-full max-w-md text-center">
        <span className={`mx-auto inline-flex h-14 w-14 items-center justify-center rounded-ui-2xl ring-1 ring-inset ${tone}`} aria-hidden>
          <Icon className="h-6 w-6" strokeWidth={1.75} />
        </span>
        <h2 className="mt-4 text-base font-semibold text-foreground">{screen.title}</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">{screen.text}</p>
        {screen.path && (
          <div className="mt-4 break-all rounded-ui-lg border border-border/60 bg-muted/40 px-3 py-2 text-left font-mono text-[11px] leading-4 text-muted-foreground">
            {screen.path}
          </div>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => onAction(screen.primary)}
            className="inline-flex h-10 items-center gap-2 rounded-ui-lg bg-primary px-4 text-sm font-medium text-primary-foreground shadow-1 transition-opacity duration-fast hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <primary.icon className="h-4 w-4" aria-hidden />
            {primary.label}
          </button>
          {screen.secondary.map((action) => {
            const look = ACTION_LABELS[action];
            return (
              <button
                key={action}
                type="button"
                onClick={() => onAction(action)}
                className="inline-flex h-10 items-center gap-2 rounded-ui-lg px-3.5 text-sm text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <look.icon className="h-4 w-4" aria-hidden />
                {look.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Несколько одинаково вероятных файлов: карточки, клик открывает здесь же. */
export function FileChooseList({
  screen,
  onPick,
  now,
}: {
  screen: Extract<FileTabScreen, { kind: 'choose' }>;
  onPick: (path: string) => void;
  now?: number;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-file-tab-choose>
      <div className="mx-auto w-full max-w-2xl px-4 py-6">
        <div className="flex items-center gap-3">
          <FileKindTile kind={fileViewKindForPath(screen.name)} />
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-foreground">Нашлось несколько «{screen.name}»</h2>
            <p className="text-xs text-muted-foreground">Какой открыть? Выбранный откроется здесь же.</p>
          </div>
        </div>
        <ul role="list" className="mt-5 space-y-2">
          {screen.candidates.map((item) => (
            <li key={item.path}>
              <button
                type="button"
                onClick={() => onPick(item.path)}
                className="group flex w-full items-center gap-3 rounded-ui-xl border border-border/60 bg-card/60 px-3.5 py-3 text-left transition-colors duration-fast hover:border-primary/40 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{item.name}</span>
                  <PathLine path={item.dir || item.path} className="mt-0.5 text-[11px] text-muted-foreground" />
                  <CandidateMeta candidate={item} now={now} />
                </span>
                <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform duration-fast group-hover:translate-x-0.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-5 text-[11px] text-muted-foreground">
          Путь из чата: <span className="break-all font-mono">{screen.requested}</span>
        </p>
      </div>
    </div>
  );
}

function FolderTile({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'h-8 w-8 rounded-ui-md' : 'h-10 w-10 rounded-ui-lg';
  const glyph = size === 'sm' ? 'h-4 w-4' : 'h-5 w-5';
  return (
    <span
      className={`inline-flex flex-shrink-0 items-center justify-center bg-warning/10 text-warning ring-1 ring-inset ring-warning/25 ${box}`}
      title="Папка"
      aria-hidden
    >
      <Folder className={glyph} strokeWidth={1.75} />
    </span>
  );
}

function FolderEntryRow({ entry, onPick, now }: { entry: FileFolderEntry; onPick: (path: string) => void; now?: number }) {
  const meta = entry.isDir ? [formatWhen(entry.mtime, now)] : [formatBytes(entry.size), formatWhen(entry.mtime, now)];
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(entry.path)}
        data-folder-entry={entry.isDir ? 'dir' : 'file'}
        className="group flex w-full items-center gap-3 rounded-ui-lg px-2.5 py-2 text-left transition-colors duration-fast hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {entry.isDir ? <FolderTile size="sm" /> : <FileKindTile kind={fileViewKindForPath(entry.name)} size="sm" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-foreground" title={entry.name}>{entry.name}</span>
          <span className="block text-[11px] text-muted-foreground">{meta.filter(Boolean).join(' · ')}</span>
        </span>
        <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />
      </button>
    </li>
  );
}

/** Папка Windows: шапка с «Вверх» и «Обновить», затем папки и файлы — клик открывает здесь же. */
export function FileFolderList({
  screen,
  compact,
  onPick,
  onRefresh,
  now,
}: {
  screen: Extract<FileTabScreen, { kind: 'folder' }>;
  compact: boolean;
  onPick: (path: string) => void;
  onRefresh: () => void;
  now?: number;
}) {
  const { folder } = screen;
  const dirs = folder.entries.filter((entry) => entry.isDir).length;
  const files = folder.entries.length - dirs;
  const counts = [dirs ? `папок: ${dirs}` : '', files ? `файлов: ${files}` : ''].filter(Boolean).join(', ');
  return (
    <>
      <header
        className={`flex flex-shrink-0 items-center gap-x-3 border-b border-border/60 px-3 sm:px-4 ${compact ? 'pb-1.5 pt-2.5' : 'py-2.5'}`}
        data-compact={compact || undefined}
      >
        <FolderTile />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground" title={folder.name}>{folder.name}</h2>
            <OriginBadge origin={folder.origin} />
          </div>
          <PathLine path={folder.path} className="mt-0.5 text-[11px] leading-4 text-muted-foreground" />
        </div>
        <div className="flex flex-shrink-0 items-center gap-0.5">
          {folder.parent && (
            <button type="button" className={iconAction} onClick={() => onPick(folder.parent!)} aria-label="Вверх" title="Папка выше">
              <CornerLeftUp className="h-4 w-4" aria-hidden />
            </button>
          )}
          <button type="button" className={iconAction} onClick={onRefresh} aria-label="Обновить" title="Обновить">
            <RotateCw className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto" data-file-tab-folder>
        <div className="mx-auto w-full max-w-2xl px-2 py-3 sm:px-3">
          {folder.entries.length === 0 ? (
            <p className="px-2.5 py-6 text-center text-sm text-muted-foreground">Папка пустая</p>
          ) : (
            <>
              <p className="px-2.5 pb-1.5 text-[11px] text-muted-foreground">{counts}</p>
              <ul role="list" className="space-y-0.5">
                {folder.entries.map((entry) => (
                  <FolderEntryRow key={entry.path} entry={entry} onPick={onPick} now={now} />
                ))}
              </ul>
            </>
          )}
          {folder.truncated && (
            <p className="px-2.5 pt-3 text-[11px] text-muted-foreground">Показаны первые {folder.entries.length}. Остальное — в папке на Windows.</p>
          )}
        </div>
      </div>
    </>
  );
}

/** Скелет текста, пока он грузится по ссылке. */
export function TextSkeleton() {
  const bar = 'h-2.5 rounded-ui-sm bg-muted animate-pulse motion-reduce:animate-none';
  return (
    <div className="space-y-2.5 p-5" role="status" aria-label="Загружаю текст">
      {['w-2/5', 'w-4/5', 'w-3/5', 'w-11/12', 'w-1/2', 'w-3/4'].map((width) => (
        <span key={width} className={`block ${bar} ${width}`} />
      ))}
    </div>
  );
}

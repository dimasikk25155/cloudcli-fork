import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { AttentionItem } from '../../../attention/types.js';
import type { RecentChatRow } from '../../utils/recentChats.js';

import RecentChatsList from './RecentChatsList.js';
import SessionSortToggle from './SessionSortToggle.js';

(globalThis as { React?: typeof React }).React = React;

const noop = () => undefined;
const t = ((key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key)) as never;

const row = (n: number, over: Partial<RecentChatRow> = {}): RecentChatRow => ({
  sessionId: `s${n}`,
  projectId: 'p1',
  projectName: 'Tyres KZ',
  title: `Чат ${n}`,
  provider: 'claude',
  state: 'done',
  unread: false,
  activityAt: 1000 - n,
  project: null,
  item: { sessionId: `s${n}`, state: 'done' } as unknown as AttentionItem,
  ...over,
});

const render = (rows: RecentChatRow[], over: Record<string, unknown> = {}) => renderToStaticMarkup(
  React.createElement(RecentChatsList, {
    rows, total: rows.length, query: '', selectedSessionId: null, isMobile: true, showStatus: false,
    undo: null, error: null, onOpen: noop, onClose: noop, onUndo: noop, t, ...over,
  } as never),
);

test('a row shows project and chat name, no age, a named close button', () => {
  const html = render([row(1)]);
  assert.match(html, /data-recent-chat="s1"/);
  assert.match(html, /data-recent-project[^>]*>Tyres KZ</);
  assert.match(html, /data-recent-title[^>]*>Чат 1</);
  assert.match(html, /aria-label="Скрыть из «Всех сессий»"/);
  assert.doesNotMatch(html, /\d+\s?(ч|h|hr|мин|min|d)\b/);
  assert.doesNotMatch(html, /назад|ago/);
});

test('an unnamed chat reads «Новая сессия»; unread is bold; the open chat has aria-current', () => {
  const html = render([row(1, { title: '' }), row(2, { unread: true }), row(3)], { selectedSessionId: 's3' });
  assert.match(html, />Новая сессия</);
  const titleOf = (n: number) => html.match(new RegExp(`data-recent-title[^>]*>Чат ${n}<`))?.[0] ?? '';
  assert.match(html.slice(0, html.indexOf('Чат 2')), /font-semibold[^"]*"\s+data-recent-title/);
  assert.ok(titleOf(2));
  assert.match(html, /data-recent-chat="s3"[^>]*aria-current="true"|aria-current="true"[^>]*data-recent-chat="s3"/);
  assert.equal(html.match(/aria-current/g)?.length, 1);
  const openTag = tagWith(html, 'data-recent-chat="s3"');
  assert.ok(classesOf(openTag).has('bg-primary'), 'open row uses solid primary fill');
  assert.ok(classesOf(openTag).has('text-primary-foreground'), 'open row uses contrasting foreground');
});

test('the status dot shows only when showStatus is on', () => {
  assert.doesNotMatch(render([row(1)]), /data-attention-state/);
  assert.match(render([row(1)], { showStatus: true }), /data-attention-state="done"/);
});

test('phone rows are at least 44 px high', () => {
  assert.match(render([row(1)]), /min-h-\[48px\]/);
  assert.match(render([row(1)]), /h-11 w-11/);
});

test('first 50 rows and «Показать ещё»', () => {
  const rows = Array.from({ length: 51 }, (_, i) => row(i));
  const html = render(rows);
  assert.equal(html.match(/data-recent-chat=/g)?.length, 50);
  assert.match(html, /Показать ещё/);
  assert.doesNotMatch(render(rows.slice(0, 50)), /Показать ещё/);
});

test('empty states: nothing yet vs nothing found by the search', () => {
  assert.match(render([], { total: 0 }), /Пока пусто/);
  const found = render([], { total: 4, query: 'zzz' });
  assert.match(found, /Ничего не нашлось/);
  assert.match(found, /data-recent-empty="search"/);
});

test('undo bar and archive error', () => {
  const html = render([row(1)], { undo: { kind: 'dismiss', sessionId: 's9', title: 'X' }, error: 'archive' });
  assert.match(html, /Скрыто из «Всех сессий»/);
  assert.match(html, />Вернуть</);
  assert.match(html, /role="alert"/);
  const resetHtml = render([], { undo: { kind: 'reset', previousSinceAt: 100, previousDismissed: {} } });
  assert.match(resetHtml, /Список очищен/);
  const archiveHtml = render([row(1)], {
    undo: { kind: 'archive', sessionId: 's9', title: 'X' },
    archiveOnClose: true,
  });
  assert.match(archiveHtml, /Чат в архиве/);
  assert.match(archiveHtml, /aria-label="Архивировать чат"/);
  assert.doesNotMatch(render([row(1)]), /Вернуть|role="alert"/);
});

test('renders exclusions toggle with count, hidden toggle, and reset button when provided', () => {
  const html = render([row(1)], {
    excludedProjectIds: ['p-mdi'],
    onToggleExcludeProject: noop,
    dismissedRows: [row(2)],
    onRestoreDismissed: noop,
    onResetFeed: noop,
  });
  assert.match(html, /data-recent-exclusions-toggle/);
  assert.match(html, /Исключения/);
  assert.match(html, /data-recent-exclusions-count[^>]*>1</);
  assert.match(html, /data-recent-dismissed-toggle/);
  assert.match(html, /Скрытые/);
  assert.match(html, /data-recent-reset-button/);
  assert.match(html, /Очистить/);
});

test('chat order switch is one icon button, no words, flips created and prompt', () => {
  const el = SessionSortToggle({ order: 'prompt', onChange: noop, t }) as React.ReactElement<Record<string, unknown>>;
  assert.equal(el.type, 'button');
  assert.equal(el.props['data-session-sort'], 'prompt');
  let picked = '';
  const flip = (order: 'created' | 'prompt') => {
    const e = SessionSortToggle({ order, onChange: (o) => { picked = o; }, t }) as React.ReactElement<{ onClick: () => void }>;
    e.props.onClick();
    return picked;
  };
  assert.equal(flip('prompt'), 'created');
  assert.equal(flip('created'), 'prompt');
  assert.doesNotMatch(renderToStaticMarkup(el), /Новые|Недавние/);
});

/** The opening tag of the element marked with `attr`. */
const tagWith = (html: string, attr: string) => html.match(new RegExp(`<[^>]*${attr}[^>]*>`))?.[0] ?? '';
const classesOf = (tag: string) => new Set(/class="([^"]*)"/.exec(tag)?.[1].split(/\s+/));

test('the undo bar and the error stick to the top of the scroll area on an opaque theme background', () => {
  for (const over of [{ undo: { sessionId: 's9', title: 'X' } }, { error: 'archive' }]) {
    for (const rows of [[row(1)], []]) {
      const bar = classesOf(tagWith(render(rows, over), 'data-recent-bar'));
      assert.ok(bar.has('sticky') && bar.has('top-0'), 'sticky at the top');
      assert.ok([...bar].some((c) => /^z-\d+$/.test(c)), 'above the rows');
      assert.ok(bar.has('bg-background'), 'opaque theme token');
    }
  }
  assert.doesNotMatch(render([row(1)]), /data-recent-bar/);
});

test('«Вернуть» is 44 px to the finger on a phone and is busy while the request runs', () => {
  const idle = tagWith(render([row(1)], { undo: { sessionId: 's9', title: 'X' } }), 'data-recent-undo-button');
  assert.ok(classesOf(idle).has('max-md:min-h-[44px]'), 'phone height');
  assert.ok(classesOf(idle).has('max-md:min-w-[44px]'), 'phone width');
  assert.doesNotMatch(idle, /disabled=""/);
  const busy = tagWith(render([row(1)], { undo: { sessionId: 's9', title: 'X' }, restoring: true }), 'data-recent-undo-button');
  assert.match(busy, /disabled=""/);
  assert.match(busy, /aria-busy="true"/);
});

test('a failed restore reads differently from a failed archive', () => {
  assert.match(render([row(1)], { error: 'restore' }), /Не удалось вернуть чат/);
  assert.match(render([row(1)], { error: 'archive' }), /Не удалось скрыть чат/);
});

test('«by my last message» is not a clock: the project order next to it already is one', () => {
  const prompt = renderToStaticMarkup(SessionSortToggle({ order: 'prompt', onChange: noop, t }) as React.ReactElement);
  assert.doesNotMatch(prompt, /lucide-clock/);
  assert.match(prompt, /lucide-message-square/);
  const created = renderToStaticMarkup(SessionSortToggle({ order: 'created', onChange: noop, t }) as React.ReactElement);
  assert.doesNotMatch(created, /lucide-clock|lucide-message-square/);
});

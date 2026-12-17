import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import SidebarHeader from './SidebarHeader.js';

// The sidebar components rely on the automatic JSX runtime.
(globalThis as { React?: typeof React }).React = React;

const noop = () => undefined;
const t = ((key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key)) as never;

const render = (searchMode: 'projects' | 'recent' | 'running' = 'projects') => renderToStaticMarkup(React.createElement(SidebarHeader, {
  isPWA: true,
  isMobile: true,
  isLoading: false,
  projectsCount: 30,
  runningSessionsCount: 2,
  archivedSessionsCount: 0,
  isArchivedSessionsLoading: false,
  searchFilter: '',
  onSearchFilterChange: noop,
  onClearSearchFilter: noop,
  searchMode,
  onSearchModeChange: noop,
  onRefresh: noop,
  isRefreshing: false,
  onCreateProject: noop,
  onCollapseSidebar: noop,
  onGoHome: noop,
  projectSortOrder: 'recent',
  onProjectSortOrderChange: noop,
  sessionSortOrder: 'prompt',
  onSessionSortOrderChange: noop,
  t,
}));

/**
 * Markup of one tabs row: from its opening tag up to the search field. The
 * phone header has no field of its own (the bottom bar is the search), so its
 * row runs to the end of the header.
 */
const rowOf = (html: string, kind: 'phone' | 'desktop') => {
  const start = html.indexOf(`data-sidebar-tabs="${kind}"`);
  assert.ok(start > -1, `${kind} tabs row is marked`);
  const end = html.indexOf('<input', start);
  return html.slice(html.lastIndexOf('<div', start), end === -1 ? undefined : end);
};

/** The phone half of the header: everything after the desktop divider. */
const phoneStart = (html: string) => {
  const at = html.indexOf('data-sidebar-header="phone"');
  assert.ok(at > -1, 'the phone header is marked');
  return at;
};
const phoneHeader = (html: string) => html.slice(phoneStart(html));
const desktopHeader = (html: string) => html.slice(0, phoneStart(html));

test('tabs «Проекты | Все сессии» lead the row; the chat order is an icon button without words', () => {
  // 03.12: the tabs are back. «Все сессии» must be in the row once — the chat
  // order switch is a round icon button, not a second pill.
  for (const kind of ['phone', 'desktop'] as const) {
    const row = rowOf(render(), kind);
    assert.match(row, /data-sidebar-view="projects"/, `${kind}: tabs`);
    assert.match(row, /aria-pressed="true"[^>]*><span[^>]*>Проекты</, `${kind}: Проекты is active`);
    assert.match(row, /aria-pressed="false"[^>]*><span[^>]*>Все сессии</, `${kind}: Все сессии is not`);
    assert.equal(row.match(/Все сессии/g)?.length, 1, `${kind}: the label once`);
    assert.match(row, /<button[^>]*data-session-sort="prompt"/);
    assert.doesNotMatch(row, />Новые</);
    assert.match(row, /aria-label="Project order"/);
    assert.match(row, /title="Running sessions"/);
  }
});

test('on the «Все сессии» tab the tab is active and the order switches are hidden', () => {
  for (const kind of ['phone', 'desktop'] as const) {
    const row = rowOf(render('recent'), kind);
    assert.match(row, /data-sidebar-view="recent"/);
    assert.match(row, /aria-pressed="true"[^>]*><span[^>]*>Все сессии</);
    assert.doesNotMatch(row, /data-session-sort/);
    assert.doesNotMatch(row, /aria-label="Project order"/);
    assert.match(row, /title="Running sessions"/);
  }
});

test('phone row fits 320–365 px: the right cluster never shrinks', () => {
  const row = rowOf(render(), 'phone');
  const rowClass = row.match(/^<div class="([^"]*)"/)?.[1] ?? '';
  assert.match(rowClass, /(^|\s)min-w-0(\s|$)/);
  const right = row.match(/<div class="([^"]*ml-auto[^"]*)"/)?.[1] ?? '';
  assert.match(right, /(^|\s)flex-shrink-0(\s|$)/, 'switch and ⚡ never shrink or get pushed out');
});

test('outside the projects list (⚡N view) the row offers the way back instead of the switches', () => {
  const row = rowOf(render('running'), 'phone');
  assert.doesNotMatch(row, /data-session-sort|data-sidebar-view/);
  assert.match(row, /search\.modeProjects/);
  assert.match(row, /aria-pressed="true"[^>]*title="Running sessions"|title="Running sessions"[^>]*aria-pressed="true"/);
});

test('phone drawer header: no search field and no Home of its own — both are in the bottom bar', () => {
  const html = render();
  const phone = phoneHeader(html);
  assert.doesNotMatch(phone, /<input/);
  assert.doesNotMatch(phone, /Home screen"[^>]*aria-label|aria-label="Home screen"/);
  // The computer keeps its field and its Home button.
  const desktop = desktopHeader(html);
  assert.match(desktop, /<input[^>]*nav-search-input/);
  assert.match(desktop, /title="Home screen"/);
});

test('desktop project search is not a login field, so Firefox does not inject the saved username', () => {
  const desktop = desktopHeader(render());
  const input = desktop.match(/<input\b[^>]*nav-search-input[^>]*>/)?.[0]
    ?? desktop.match(/<input\b[^>]*>/)?.[0]
    ?? '';
  assert.match(input, /type="search"/);
  assert.match(input, /name="neo3-project-filter"/);
  // React 18 prints the prop as autoComplete; browsers treat that as autocomplete.
  assert.match(input, /autoComplete="off"|autocomplete="off"/);
  assert.doesNotMatch(input, /type="text"/);
});

test('phone drawer header: round glass buttons with names, 44 px to the finger', () => {
  const phone = phoneHeader(render());
  const buttons = [...phone.matchAll(/<button[^>]*data-sidebar-header-action="([^"]+)"[^>]*>/g)];
  assert.deepEqual(buttons.map((match) => match[1]), ['refresh', 'create-project']);
  for (const [tag, key] of buttons) {
    const classes = new Set(/class="([^"]*)"/.exec(tag)?.[1].split(/\s+/));
    assert.ok(classes.has('glass-button'), `${key}: glass button`);
    // 36 px to the eye; the invisible ::before adds 5 px around the 34 px
    // padding box — 44 px to the finger (measured on the stand).
    assert.ok(classes.has('h-9') && classes.has('w-9'), `${key}: 36 px`);
    assert.ok(classes.has('before:-inset-[5px]'), `${key}: touch area`);
    assert.match(tag, /aria-label="[^"]+"/, `${key}: has a name`);
  }
});

test('a 220 px panel or a 320 px phone: the tabs shrink and cut their words instead of pushing the row past the edge', () => {
  for (const kind of ['phone', 'desktop'] as const) {
    const row = rowOf(render(), kind);
    const tabs = row.match(/<div[^>]*data-sidebar-view="projects"[^>]*>|<div[^>]*role="group"[^>]*data-sidebar-view[^>]*>/)?.[0] ?? '';
    const tabClasses = new Set(/class="([^"]*)"/.exec(tabs)?.[1].split(/\s+/));
    assert.ok(tabClasses.has('min-w-0'), `${kind}: the tabs group may shrink`);
    assert.ok(!tabClasses.has('flex-shrink-0'), `${kind}: the tabs group is not rigid`);
    const segments = [...row.matchAll(/<button[^>]*aria-pressed="(?:true|false)"[^>]*class="([^"]*)"[^>]*>\s*<span class="([^"]*)"|<button[^>]*class="([^"]*)"[^>]*aria-pressed="(?:true|false)"[^>]*>\s*<span class="([^"]*)"/g)]
      .filter((match) => !/Running|title=/.test(match[0]));
    assert.equal(segments.length, 2, `${kind}: both tabs`);
    for (const match of segments) {
      const button = new Set((match[1] ?? match[3]).split(/\s+/));
      const label = new Set((match[2] ?? match[4]).split(/\s+/));
      assert.ok(button.has('min-w-0'), `${kind}: a tab may shrink`);
      assert.ok(label.has('truncate'), `${kind}: its word is cut with …`);
    }
  }
});

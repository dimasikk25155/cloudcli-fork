import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NEW_PROJECT_TARGET,
  moveErrorText,
  moveSuccessText,
  newProjectPath,
  projectFolderName,
  resolveMoveTarget,
} from './sessionMoveModel';

type FakeEl = {
  attrs: Record<string, string>;
  parent: FakeEl | null;
  closest: (selector: string) => FakeEl | null;
  getAttribute: (name: string) => string | null;
};

const el = (attrs: Record<string, string> = {}, parent: FakeEl | null = null): FakeEl => {
  const node: FakeEl = {
    attrs,
    parent,
    getAttribute: (name) => node.attrs[name] ?? null,
    closest: (selector) => {
      const name = selector.slice(1, -1);
      let current: FakeEl | null = node;
      while (current) {
        if (name in current.attrs) return current;
        current = current.parent;
      }
      return null;
    },
  };
  return node;
};

const carriedOf = (...inside: FakeEl[]) => ({ contains: (other: unknown) => inside.includes(other as FakeEl) });

test('над чужим проектом — его id и карточка для подсветки', () => {
  const project = el({ 'data-sidebar-project': 'p2' });
  const row = el({}, project);
  const target = resolveMoveTarget([row as unknown as Element], carriedOf(), 'p1');
  assert.equal(target?.id, 'p2');
  assert.equal(target?.element, project as unknown as Element);
});

test('над своим проектом — не перенос (обычная перестановка)', () => {
  const own = el({ 'data-sidebar-project': 'p1' });
  assert.equal(resolveMoveTarget([el({}, own) as unknown as Element], carriedOf(), 'p1'), null);
});

test('несомая карточка под курсором пропускается', () => {
  const own = el({ 'data-sidebar-project': 'p1' });
  const carried = el({}, own);
  const other = el({ 'data-sidebar-project': 'p3' });
  const stack = [carried, el({}, other)] as unknown as Element[];
  assert.equal(resolveMoveTarget(stack, carriedOf(carried), 'p1')?.id, 'p3');
});

test('зона «В новый проект» бьёт всё остальное', () => {
  const zone = el({ 'data-session-move-new': '' });
  assert.equal(resolveMoveTarget([el({}, zone) as unknown as Element], carriedOf(), 'p1')?.id, NEW_PROJECT_TARGET);
});

test('пустое место — не цель', () => {
  assert.equal(resolveMoveTarget([el() as unknown as Element], carriedOf(), 'p1'), null);
  assert.equal(resolveMoveTarget([], carriedOf(), 'p1'), null);
});

test('имя папки нового проекта: без слэшей, лишних пробелов и точки в начале', () => {
  assert.equal(projectFolderName('  Личное   Марианна  '), 'Личное Марианна');
  assert.equal(projectFolderName('a/b\\c:d'), 'a b c d');
  assert.equal(projectFolderName('..скрытая'), 'скрытая');
  assert.equal(projectFolderName('   '), '');
});

test('новый проект — рядом с исходным', () => {
  assert.equal(
    newProjectPath('/Users/dimasik/Antigravity Project/claude agent', 'Личное'),
    '/Users/dimasik/Antigravity Project/Личное',
  );
  assert.equal(newProjectPath('/Users/dimasik/Antigravity Project/claude agent/', 'X'), '/Users/dimasik/Antigravity Project/X');
  assert.equal(newProjectPath('C:\\work\\proj', 'New'), 'C:\\work\\New');
  assert.equal(newProjectPath('/proj', 'New'), '/New');
  assert.equal(newProjectPath('/a/b', '  '), null);
});

test('текст отказа: свой для известных кодов, иначе сообщение сервера', () => {
  assert.match(moveErrorText('SESSION_RUNNING', 'x'), /работает/);
  assert.match(moveErrorText('LINKED_SESSION_RUNNING', 'x'), /Связанный чат/);
  assert.match(moveErrorText('RELAY_IN_PROGRESS', 'x'), /эстафета/);
  assert.match(moveErrorText('LINKED_SESSION_QUEUED', 'x'), /очереди/);
  assert.match(moveErrorText('MOVE_UNSUPPORTED', ''), /Gemini/);
  assert.match(moveErrorText('LINKED_MOVE_UNSUPPORTED', ''), /связанных чатов/);
  assert.equal(moveErrorText('SOMETHING', 'Сервер сказал'), 'Сервер сказал');
  assert.equal(moveErrorText(undefined, ''), 'Не получилось перенести чат.');
});

test('текст успеха: для одного чата и для группы со связанными', () => {
  assert.equal(moveSuccessText('Личное', 1), 'Чат перенесён в «Личное»');
  assert.equal(moveSuccessText('Личное', 3), 'Чат перенесён в «Личное» (+ связанных: 2)');
});

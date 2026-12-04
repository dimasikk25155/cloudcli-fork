import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pasteIntoTerminal, readClipboardText } from './terminalPaste';

function fakeTerminal() {
  const pasted: string[] = [];
  return { pasted, paste: (text: string) => pasted.push(text), focus: () => {} };
}

test('clipboard text goes straight into the terminal', async () => {
  const terminal = fakeTerminal();
  let fallbackOpened = false;
  const result = await pasteIntoTerminal(terminal, {
    clipboard: { readText: async () => 'code#123' },
    openFallback: () => {
      fallbackOpened = true;
    },
  });
  assert.equal(result, 'clipboard');
  assert.deepEqual(terminal.pasted, ['code#123']);
  assert.equal(fallbackOpened, false);
});

test('refused clipboard (iPhone, permission) opens the manual field', async () => {
  const terminal = fakeTerminal();
  let submit: ((text: string) => void) | null = null;
  const result = await pasteIntoTerminal(terminal, {
    clipboard: { readText: async () => Promise.reject(new Error('NotAllowedError')) },
    openFallback: (onSubmit) => {
      submit = onSubmit;
    },
  });
  assert.equal(result, 'fallback');
  assert.deepEqual(terminal.pasted, []);
  submit!('typed-by-hand');
  assert.deepEqual(terminal.pasted, ['typed-by-hand']);
});

test('no clipboard API (plain http) and empty manual field send nothing', async () => {
  const terminal = fakeTerminal();
  const result = await pasteIntoTerminal(terminal, {
    clipboard: null,
    openFallback: (onSubmit) => onSubmit(''),
  });
  assert.equal(result, 'fallback');
  assert.deepEqual(terminal.pasted, []);
});

test('no terminal yet → nothing happens', async () => {
  assert.equal(await pasteIntoTerminal(null, { clipboard: null, openFallback: () => assert.fail() }), 'none');
});

test('readClipboardText treats empty clipboard as nothing', async () => {
  assert.equal(await readClipboardText({ readText: async () => '' }), null);
  assert.equal(await readClipboardText(undefined), null);
});

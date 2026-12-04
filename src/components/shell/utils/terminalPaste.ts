// Paste into the terminal from a button or the long-press menu.
//
// xterm's own input is a hidden textarea: on iPhone a long press on the
// terminal shows our selection menu, never the system "Paste" callout, and
// `navigator.clipboard.readText()` may be missing (plain http) or refused
// (permission, dismissed iOS "Paste" bubble). So: try the clipboard first; if
// it gives nothing, open a small visible field where the system paste works,
// and send what the person put there. `terminal.paste` goes through xterm's
// bracketed-paste path, same as a native Ctrl+V.

type PasteTarget = { paste: (text: string) => void; focus?: () => void };

type ClipboardReader = { readText?: () => Promise<string> } | undefined | null;

export type PasteDeps = {
  clipboard?: ClipboardReader;
  openFallback?: (onSubmit: (text: string) => void) => void;
};

function defaultClipboard(): ClipboardReader {
  return typeof navigator === 'undefined' ? undefined : navigator.clipboard;
}

export async function readClipboardText(clipboard: ClipboardReader): Promise<string | null> {
  if (!clipboard?.readText) return null;
  try {
    const text = await clipboard.readText();
    return text ? text : null;
  } catch {
    return null;
  }
}

export async function pasteIntoTerminal(
  terminal: PasteTarget | null | undefined,
  deps: PasteDeps = {},
): Promise<'clipboard' | 'fallback' | 'none'> {
  if (!terminal) return 'none';
  // readText must start synchronously inside the tap handler (iOS user gesture).
  const text = await readClipboardText(deps.clipboard === undefined ? defaultClipboard() : deps.clipboard);
  if (text) {
    terminal.paste(text);
    terminal.focus?.();
    return 'clipboard';
  }
  const open = deps.openFallback ?? openPasteFallback;
  open((value) => {
    if (!value) return;
    terminal.paste(value);
    terminal.focus?.();
  });
  return 'fallback';
}

const FALLBACK_ID = 'neo3-terminal-paste-fallback';

export function openPasteFallback(onSubmit: (text: string) => void): void {
  if (typeof document === 'undefined') return;
  document.getElementById(FALLBACK_ID)?.remove();

  const backdrop = document.createElement('div');
  backdrop.id = FALLBACK_ID;
  backdrop.setAttribute('data-escape-layer', '');
  Object.assign(backdrop.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '10050',
    background: 'rgba(0,0,0,0.55)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
  });

  const card = document.createElement('div');
  Object.assign(card.style, {
    width: '100%',
    maxWidth: '420px',
    background: '#1f2937',
    color: '#f9fafb',
    border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '12px',
    padding: '14px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    fontFamily: 'inherit',
  });

  const title = document.createElement('div');
  title.textContent = 'Вставьте сюда текст или код — удержите палец в поле и нажмите «Вставить»';
  Object.assign(title.style, { fontSize: '14px', lineHeight: '1.35' });

  const field = document.createElement('textarea');
  field.rows = 3;
  field.autocapitalize = 'off';
  field.spellcheck = false;
  field.setAttribute('autocorrect', 'off');
  field.setAttribute('autocomplete', 'off');
  Object.assign(field.style, {
    width: '100%',
    boxSizing: 'border-box',
    background: '#111827',
    color: '#f9fafb',
    border: '1px solid rgba(255,255,255,0.2)',
    borderRadius: '8px',
    padding: '8px',
    // 16px keeps iOS from zooming the page on focus.
    fontSize: '16px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    resize: 'vertical',
  });

  const row = document.createElement('div');
  Object.assign(row.style, { display: 'flex', gap: '8px', justifyContent: 'flex-end' });

  const makeButton = (label: string, primary: boolean) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, {
      appearance: 'none',
      border: primary ? '1px solid #2563eb' : '1px solid rgba(255,255,255,0.2)',
      background: primary ? '#2563eb' : 'transparent',
      color: '#f9fafb',
      borderRadius: '8px',
      padding: '8px 14px',
      fontSize: '14px',
      cursor: 'pointer',
    });
    return button;
  };

  const cancel = makeButton('Отмена', false);
  const submit = makeButton('Вставить в терминал', true);

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const send = () => {
    const value = field.value;
    close();
    onSubmit(value);
  };
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter' && !event.shiftKey && event.target === field) {
      event.preventDefault();
      send();
    }
  }

  cancel.addEventListener('click', close);
  submit.addEventListener('click', send);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey, true);

  row.append(cancel, submit);
  card.append(title, field, row);
  backdrop.append(card);
  document.body.append(backdrop);
  field.focus();
}

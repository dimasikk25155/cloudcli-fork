/**
 * The composer model chip lists every connected engine. OpenCode's catalog is
 * dozens of third-party models and used to render with no header, so it sat
 * under xAI and looked like more Grok models. It stays out of the menu until
 * Dima asks by voice («покажи опенкод» / «скрой опенкод»). The choice is this
 * browser's; saying the phrase is the whole switch — no deploy.
 */

const STORAGE_KEY = 'neo3-show-opencode-models';
const CHANGE_EVENT = 'neo3-opencode-models';
export const OPENCODE_MODELS_NOTICE_EVENT = 'neo3-opencode-models-notice';

export const COMPOSER_MODEL_GROUP_LABELS: Partial<Record<string, string>> = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  grok: 'xAI',
  gemini: 'Antigravity',
  opencode: 'OpenCode',
};

export function listProviderInComposer(provider: string, showOpenCode: boolean): boolean {
  return provider !== 'opencode' || showOpenCode;
}

export function readOpenCodeModelsVisible(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setOpenCodeModelsVisible(visible: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, visible ? '1' : '0');
  } catch {
    // Private mode: the menu follows the in-memory event for this page only.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function subscribeOpenCodeModelsVisible(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

const NAME = '(?:open\\s*code|opencode|опен\\s*код|опенкод)';
const LEAD = '(?:ну\\s+|давай\\s+)?';
const EXTRA = '(?:\\s+мне)?(?:\\s+(?:модели|категорию|список))?';
const SHOW = new RegExp(`^${LEAD}(?:покажи|открой|включи|верни|прими)${EXTRA}\\s+${NAME}$`, 'i');
const HIDE = new RegExp(`^${LEAD}(?:скрой|спрячь|выключи|убери)${EXTRA}\\s+${NAME}$`, 'i');

export function normalizeOpenCodeVoice(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"'`]/g, '')
    .replace(/[.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `show` / `hide` when the whole utterance is the switch, otherwise null. */
export function openCodeVoiceCommand(text: string): 'show' | 'hide' | null {
  const normalized = normalizeOpenCodeVoice(text);
  if (SHOW.test(normalized)) return 'show';
  if (HIDE.test(normalized)) return 'hide';
  return null;
}

/**
 * Applies a voice command and returns the line to show.
 * Null means the utterance is an ordinary message.
 */
export function applyOpenCodeVoiceCommand(text: string): string | null {
  const command = openCodeVoiceCommand(text);
  if (!command) return null;
  const visible = command === 'show';
  setOpenCodeModelsVisible(visible);
  const line = visible
    ? 'Модели OpenCode снова в списке, отдельной категорией.'
    : 'Модели OpenCode скрыты. Чтобы вернуть, скажи: покажи опенкод.';
  window.dispatchEvent(new CustomEvent(OPENCODE_MODELS_NOTICE_EVENT, { detail: line }));
  return line;
}

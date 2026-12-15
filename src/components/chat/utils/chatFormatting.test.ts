import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeHtmlEntities,
  isStopHookFeedbackText,
  normalizeAssistantSignature,
  normalizeInlineCodeFences,
  stripAttachmentDisplayTags,
  unescapeWithMathProtection,
} from './chatFormatting.js';

test('assistant signature is a separate final paragraph even with text after it', () => {
  const stamp = '🕐 2026-11-01 23:23 МСК · ✉️ #9';
  assert.equal(normalizeAssistantSignature(`Ответ. ${stamp}\n\nЕщё пояснение.`), `Ответ. \n\nЕщё пояснение.\n\n${stamp}`);
  assert.equal(normalizeAssistantSignature(`Ответ.\n\n${stamp}`), `Ответ.\n\n${stamp}`);
  assert.equal(normalizeAssistantSignature(`Пример: \`${stamp}\`\n\n\`\`\`\n${stamp}\n\`\`\``), `Пример: \`${stamp}\`\n\n\`\`\`\n${stamp}\n\`\`\``);
  assert.equal(normalizeAssistantSignature('Без подписи.'), 'Без подписи.');
  assert.equal(normalizeAssistantSignature(`Ответ. ${stamp}`, '2026-11-01T20:29:00Z'), 'Ответ.\n\n🕐 2026-11-01 23:29 МСК · ✉️ #9');
  assert.equal(normalizeAssistantSignature('Ответ.', '2026-11-01T20:29:00Z', 10), 'Ответ.\n\n🕐 2026-11-01 23:29 МСК · ✉️ #10');
});

test('stripAttachmentDisplayTags removes the visible-image path block from a user bubble', () => {
  const content = [
    'ты что на приколе? ты сам себя прерываешь',
    '',
    '<images_input>',
    'The user attached 1 image(s) to this message; you can already see them, so there is no need to read the files to know their contents.',
    '1. /home/agents/.cloudcli/assets/shot.png (original name: image.png)',
    '</images_input>',
  ].join('\n');

  assert.equal(stripAttachmentDisplayTags(content), 'ты что на приколе? ты сам себя прерываешь');
});

test('stripAttachmentDisplayTags leaves ordinary user text alone', () => {
  assert.equal(stripAttachmentDisplayTags('просто текст'), 'просто текст');
});

test('isStopHookFeedbackText hides native Grok Stop-hook rows', () => {
  assert.equal(
    isStopHookFeedbackText('Stop hook feedback:\n- Перед завершением сессии примени навык obsidian-memory.'),
    true,
  );
  assert.equal(
    isStopHookFeedbackText('This is an automatic follow-up from a session Stop hook, not a user message.'),
    true,
  );
  assert.equal(isStopHookFeedbackText('все верно я для вотсап вставил?'), false);
});

test('unescapeWithMathProtection preserves Windows paths, inline code, and fenced code escapes', () => {
  const multiline = [
    'Файлы лежат в `C:\\Users\\Администратор\\Downloads\\ruslan-bot-voices\\`',
    'и в `C:\\claude-workspace\\cm-tiktok\\tiktok_archive.py`.',
    '```js',
    'const lines = raw.split("\\r\\n");',
    'console.log("a\\tb\\nc");',
    '```',
  ].join('\n');
  assert.equal(unescapeWithMathProtection(multiline), multiline);

  const singleLineWin = 'Путь: C:\\Users\\Администратор\\Downloads\\ruslan-bot-voices\\new\\test.mp4';
  assert.equal(unescapeWithMathProtection(singleLineWin), singleLineWin);

  const singleLineCode = 'Символы `\\n`, `\\t` и `\\r` остаются буквальными.';
  assert.equal(unescapeWithMathProtection(singleLineCode), singleLineCode);

  assert.equal(unescapeWithMathProtection('Строка 1\\nСтрока 2'), 'Строка 1\nСтрока 2');
});

test('decodeHtmlEntities decodes prose entities without corrupting code blocks or inline code', () => {
  assert.equal(
    decodeHtmlEntities('Снаружи &lt;tag&gt;, внутри `&lt;div&gt;` и ```html\n&lt;span&gt;&amp;&lt;/span&gt;\n```'),
    'Снаружи <tag>, внутри `&lt;div&gt;` и ```html\n&lt;span&gt;&amp;&lt;/span&gt;\n```',
  );
});

test('normalizeInlineCodeFences converts single-line triple backticks outside fences without touching fenced blocks', () => {
  const input = [
    'Снаружи ```npm test``` станет инлайном.',
    '```js',
    'const s = "```keep me```";',
    '```',
  ].join('\n');
  const expected = [
    'Снаружи `npm test` станет инлайном.',
    '```js',
    'const s = "```keep me```";',
    '```',
  ].join('\n');
  assert.equal(normalizeInlineCodeFences(input), expected);
});

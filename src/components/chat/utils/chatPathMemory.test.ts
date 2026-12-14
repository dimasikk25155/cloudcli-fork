import assert from 'node:assert/strict';
import test from 'node:test';

import { expandChatPath, rememberChatPath, rememberPathsFromMarkdown, resetChatPathMemory } from './chatPathMemory.js';

const FULL = '/Users/dimasik/Antigravity Project/voice-messages/samples/master-shina/ru.ogg';

test('голое имя открывает файл, полный путь к которому уже звучал в этом чате', () => {
  resetChatPathMemory();
  rememberChatPath('chat-1', FULL);
  assert.equal(expandChatPath('chat-1', 'ru.ogg'), FULL);
  assert.equal(expandChatPath('chat-1', 'RU.ogg'), FULL);
});

test('другой чат не получает чужой файл с тем же именем', () => {
  resetChatPathMemory();
  rememberChatPath('chat-1', FULL);
  assert.equal(expandChatPath('chat-2', 'ru.ogg'), 'ru.ogg');
});

test('путь с папками и незнакомое имя не трогаются', () => {
  resetChatPathMemory();
  rememberChatPath('chat-1', FULL);
  assert.equal(expandChatPath('chat-1', 'docs/ru.ogg'), 'docs/ru.ogg');
  assert.equal(expandChatPath('chat-1', 'pl.ogg'), 'pl.ogg');
});

test('относительные пути не запоминаются, позднее упоминание побеждает', () => {
  resetChatPathMemory();
  rememberChatPath('chat-1', 'samples/ru.ogg');
  assert.equal(expandChatPath('chat-1', 'ru.ogg'), 'ru.ogg');
  rememberChatPath('chat-1', FULL);
  rememberChatPath('chat-1', '~/other/ru.ogg');
  assert.equal(expandChatPath('chat-1', 'ru.ogg'), '~/other/ru.ogg');
});

test('без чата в адресе работает общая область', () => {
  resetChatPathMemory();
  rememberChatPath(undefined, FULL);
  assert.equal(expandChatPath(null, 'ru.ogg'), FULL);
});

test('полные file:// и обычные пути из конца сообщения («Ссылки и файлы») подхватываются для коротких имён в начале', () => {
  resetChatPathMemory();
  const msg = [
    '1. `01_kazdrive_hero_loop_x3_preview.mp4` — превью',
    '2. `02_kazdrive_hero_loop_web.mp4` — цикл',
    '```bash',
    '`/fake/in/fence/01_kazdrive_hero_loop_x3_preview.mp4`',
    '```',
    '### Ссылки и файлы',
    '- [01_kazdrive_hero_loop_x3_preview.mp4](file:///Users/dimasik/Neo3%20%D0%A4%D0%B0%D0%B9%D0%BB%D1%8B/kazdrive-hero-kling/01_kazdrive_hero_loop_x3_preview.mp4)',
    '- `C:\\Users\\Администратор\\Downloads\\kazdrive-hero-kling\\02_kazdrive_hero_loop_web.mp4`',
  ].join('\n');
  rememberPathsFromMarkdown('chat-kaz', msg);
  assert.equal(
    expandChatPath('chat-kaz', '01_kazdrive_hero_loop_x3_preview.mp4'),
    '/Users/dimasik/Neo3 Файлы/kazdrive-hero-kling/01_kazdrive_hero_loop_x3_preview.mp4',
  );
  assert.equal(
    expandChatPath('chat-kaz', '02_kazdrive_hero_loop_web.mp4'),
    'C:\\Users\\Администратор\\Downloads\\kazdrive-hero-kling\\02_kazdrive_hero_loop_web.mp4',
  );
});

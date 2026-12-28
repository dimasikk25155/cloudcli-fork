import assert from 'node:assert/strict';
import test from 'node:test';

import type { NormalizedMessage } from './useSessionStore.js';
import {
  computeMerged,
  pruneRealtimeSupersededByServer,
} from './sessionMessageMerge.js';

const SESSION = 'aad44676-5c87-40b0-b56b-4177441221a0';

test('Codex snapshot missing a user row never moves the local prompt below its persisted answer', () => {
  const question = msg({ id: 'local_codex', provider: 'codex', kind: 'text', role: 'user', content: 'Потянет VPS?', timestamp: '2026-09-14T07:20:42Z' });
  const previousAnswer = msg({ id: 'previous', provider: 'codex', kind: 'text', role: 'assistant', content: 'Предыдущий ответ', timestamp: '2026-09-14T07:16:09Z' });
  const currentAnswer = msg({ id: 'current', provider: 'codex', kind: 'text', role: 'assistant', content: 'Проверяю сервер', timestamp: '2026-09-14T07:20:55Z' });
  const completed = msg({ id: 'completed', provider: 'codex', kind: 'text', role: 'assistant', content: 'Итоговая оценка', timestamp: '2026-09-14T07:22:43Z' });
  assert.deepEqual(computeMerged([previousAnswer, currentAnswer], [question]).map((row) => row.id), ['previous', 'local_codex', 'current']);
  assert.deepEqual(computeMerged([previousAnswer, currentAnswer, completed], [question]).map((row) => row.id), ['previous', 'local_codex', 'current', 'completed']);
});

test('Codex keeps an immediate identical retry after an aborted turn with no answer', () => {
  const previous = msg({ id: 'native-user', provider: 'codex', kind: 'text', role: 'user', content: 'Продолжи', timestamp: '2026-09-14T07:20:42Z' });
  const retry = msg({ ...previous, id: 'local_retry', timestamp: '2026-09-14T07:20:43Z' });
  assert.deepEqual(computeMerged([previous], [retry]).map((row) => row.id), ['native-user', 'local_retry']);
  assert.deepEqual(pruneRealtimeSupersededByServer([previous], [retry]), [retry]);
});

function msg(partial: Partial<NormalizedMessage> & Pick<NormalizedMessage, 'id' | 'kind'>): NormalizedMessage {
  return {
    sessionId: SESSION,
    timestamp: '2026-09-04T09:16:44.000Z',
    provider: 'grok',
    ...partial,
  } as NormalizedMessage;
}

test('Grok history stamped now() does not pull the live answer above the user bubble', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'И запомню важное правило, короче, когда я говорю бот в контексте этого проекта',
    timestamp: '2026-09-04T09:16:44.000Z',
  });
  const serverAnswer = msg({
    id: 'srv-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог — каталог или кнопка менеджера, ты переписку не смотришь.',
    timestamp: '2026-09-04T09:16:44.000Z',
  });
  const liveAnswer = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог — каталог или кнопка менеджера, ты переписку не смотришь.',
    timestamp: '2026-09-04T09:16:31.000Z',
  });

  const merged = computeMerged([user, serverAnswer], [liveAnswer]);

  assert.equal(merged[0]?.id, 'srv-user');
  assert.deepEqual(merged.map((row) => row.role), ['user', 'assistant']);
  assert.equal(merged.filter((row) => (row.content || '').includes('WhatsApp-бота')).length, 1);
});

test('a growing live answer replaces the shorter disk snapshot instead of stacking', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Запомни правило',
  });
  const diskPrefix = msg({
    id: 'srv-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог',
  });
  const liveLonger = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог — каталог или кнопка менеджера.',
    timestamp: '2026-09-04T09:16:31.000Z',
  });

  const merged = computeMerged([user, diskPrefix], [liveLonger]);
  assert.deepEqual(merged.map((row) => row.role), ['user', 'assistant']);
  assert.equal(merged[1]?.content, liveLonger.content);
});

test('local user echo is dropped once the same prompt is on disk, even with a later parse time', () => {
  const serverUser = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Запомни правило',
    timestamp: '2026-09-04T09:16:44.000Z',
  });
  const localUser = msg({
    id: 'local_123_abc',
    kind: 'text',
    role: 'user',
    content: 'Запомни правило',
    timestamp: '2026-09-04T09:16:31.000Z',
  });
  const liveAnswer = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Принял, записываю правило в карточку WhatsApp-бота.',
    timestamp: '2026-09-04T09:16:32.000Z',
  });

  const merged = computeMerged([serverUser], [localUser, liveAnswer]);
  assert.equal(merged.filter((row) => row.role === 'user').length, 1);
  assert.equal(merged[0]?.id, 'srv-user');
  assert.equal(merged[1]?.id, 'live-asst');
});

test('a second identical prompt after an answer is kept as a new turn', () => {
  const first = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'ок',
    timestamp: '2026-09-04T09:10:00.000Z',
  });
  const answer = msg({
    id: 'srv-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Сделано.',
    timestamp: '2026-09-04T09:10:05.000Z',
  });
  const secondLocal = msg({
    id: 'local_999_ok',
    kind: 'text',
    role: 'user',
    content: 'ок',
    timestamp: '2026-09-04T09:16:44.000Z',
  });

  const merged = computeMerged([first, answer], [secondLocal]);
  assert.deepEqual(merged.map((row) => row.id), ['srv-user-1', 'srv-asst', 'local_999_ok']);
});

test('an older same-text greeting does not swallow a new local send', () => {
  const oldHello = msg({
    id: 'old-hello',
    kind: 'text',
    role: 'user',
    content: 'привет',
    timestamp: '2026-09-04T10:00:00.000Z',
  });
  const answer = msg({
    id: 'old-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Здравствуй.',
    timestamp: '2026-09-04T10:00:05.000Z',
  });
  const localHello = msg({
    id: 'local_hello_2',
    kind: 'text',
    role: 'user',
    content: 'привет',
    timestamp: '2026-09-04T13:14:00.000Z',
  });

  const merged = computeMerged([oldHello, answer], [localHello]);
  assert.equal(merged.at(-1)?.id, 'local_hello_2');
  assert.equal(merged.filter((row) => row.role === 'user').length, 2);
});

test('Grok history stamped with one now() still keeps every user turn', () => {
  const ts = '2026-09-04T18:27:14.305Z';
  const user1 = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'давай попробуем запустить рекламу теперь на сайт',
    timestamp: ts,
  });
  const answer1 = msg({
    id: 'srv-asst-1',
    kind: 'text',
    role: 'assistant',
    content: 'Первый ответ достаточно длинный, чтобы его не схлопнуло с соседним.',
    timestamp: ts,
  });
  const user2 = msg({
    id: 'srv-user-2',
    kind: 'text',
    role: 'user',
    content: 'вот что есть когда создаешь компанию на лид и продажи',
    timestamp: ts,
  });
  const answer2 = msg({
    id: 'srv-asst-2',
    kind: 'text',
    role: 'assistant',
    content: 'Второй ответ тоже длинный текст, не префикс первого.',
    timestamp: ts,
  });
  const local2 = msg({
    id: 'local_user_2',
    kind: 'text',
    role: 'user',
    content: 'вот что есть когда создаешь компанию на лид и продажи',
    timestamp: ts,
  });

  const merged = computeMerged([user1, answer1, user2, answer2], [local2]);
  assert.deepEqual(
    merged.filter((row) => row.role === 'user').map((row) => row.content),
    [user1.content, user2.content],
  );
  assert.equal(merged.filter((row) => row.id.startsWith('local_')).length, 0);
});

test('a new prompt stays last even when a leftover live answer is still in realtime', () => {
  const previousUser = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'Первый вопрос',
  });
  const previousAnswer = msg({
    id: 'srv-asst-1',
    kind: 'text',
    role: 'assistant',
    content: 'Первый ответ уже на диске.',
  });
  const leftoverLive = msg({
    id: 'live-asst-old',
    kind: 'text',
    role: 'assistant',
    content: 'Первый ответ уже на диске.',
    timestamp: '2026-09-04T09:16:31.000Z',
  });
  const localNext = msg({
    id: 'local_next',
    kind: 'text',
    role: 'user',
    content: 'А теперь второе',
    timestamp: '2026-09-04T13:14:00.000Z',
  });

  const merged = computeMerged(
    [previousUser, previousAnswer],
    [leftoverLive, localNext],
  );
  assert.equal(merged.at(-1)?.id, 'local_next');
  assert.equal(merged.filter((row) => row.role === 'user').at(-1)?.content, 'А теперь второе');
});

test('prune drops the live assistant once the same turn is on disk', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Запомни правило',
  });
  const serverAnswer = msg({
    id: 'srv-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог — каталог или кнопка.',
  });
  const liveAnswer = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог — каталог или кнопка.',
    timestamp: '2026-09-04T09:16:31.000Z',
  });

  const leftover = pruneRealtimeSupersededByServer([user, serverAnswer], [liveAnswer]);
  assert.deepEqual(leftover, []);
});

test('a non-adjacent live pack is collapsed onto the disk pack instead of repeating', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Чё это за хуйня вчера вечером была',
  });
  const lines = [
    'На скрине бот на «Оба» и «Мм» отвечает одно и то же: «В этом размере ничего нет».',
    'В памяти это тот WhatsApp-бот шин: вчера в 15:37 как раз меняли фразу.',
    'Похоже, после «нет в наличии» бот не запоминает, что уже сказал это.',
    'Баг ясен: пустой каталог шлёт фразу, но не запоминает это.',
  ];
  const serverPack = lines.map((content, index) => msg({
    id: `grok_hist_${SESSION}_${index + 1}_text_assistant`,
    kind: 'text',
    role: 'assistant',
    content,
  }));
  const livePack = [
    ...lines.map((content, index) => msg({
      id: `live-${index}`,
      kind: 'text',
      role: 'assistant',
      content,
    })),
    msg({
      id: 'live-tail',
      kind: 'text',
      role: 'assistant',
      content: 'Сейчас разберу скрин и логи бота: сначала пойму, какой именно текст уходил клиентам.',
    }),
  ];

  const merged = computeMerged([user, ...serverPack], livePack);
  assert.deepEqual(
    merged.filter((row) => row.role === 'assistant').map((row) => row.content),
    [...lines, livePack[4].content],
  );
  assert.equal(merged[0]?.id, 'srv-user');
});

test('duplicated assistant rows on disk alone still collapse inside the turn', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Разберись раз и навсегда',
  });
  const first = msg({
    id: 'hist-a',
    kind: 'text',
    role: 'assistant',
    content: 'На скрине бот на «Оба» и «Мм» отвечает одно и то же длинное предложение.',
  });
  const second = msg({
    id: 'hist-b',
    kind: 'text',
    role: 'assistant',
    content: 'В памяти это тот WhatsApp-бот шин, фраза ушла на оба размера.',
  });
  const firstAgain = msg({
    id: 'hist-a-copy',
    kind: 'text',
    role: 'assistant',
    content: first.content,
  });
  const secondAgain = msg({
    id: 'hist-b-copy',
    kind: 'text',
    role: 'assistant',
    content: second.content,
  });

  const merged = computeMerged([user, first, second, firstAgain, secondAgain], []);
  assert.deepEqual(
    merged.filter((row) => row.role === 'assistant').map((row) => row.id),
    ['hist-a', 'hist-b'],
  );
});

test('the same assistant sentence in two user turns is kept twice', () => {
  const user1 = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'Первый вопрос достаточно длинный',
  });
  const answer1 = msg({
    id: 'srv-asst-1',
    kind: 'text',
    role: 'assistant',
    content: 'Да, сделал это и записал в карточку проекта.',
  });
  const user2 = msg({
    id: 'srv-user-2',
    kind: 'text',
    role: 'user',
    content: 'Повтори то же самое ещё раз',
  });
  const answer2 = msg({
    id: 'live-asst-2',
    kind: 'text',
    role: 'assistant',
    content: 'Да, сделал это и записал в карточку проекта.',
  });

  const merged = computeMerged([user1, answer1, user2], [answer2]);
  assert.equal(merged.filter((row) => row.role === 'assistant').length, 2);
  assert.equal(merged.at(-1)?.id, 'live-asst-2');
});

test('live tools stay when the disk snapshot of this turn has not caught up yet', () => {
  const previousUser = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'Первый вопрос',
  });
  const previousAnswer = msg({
    id: 'srv-asst-1',
    kind: 'text',
    role: 'assistant',
    content: 'Первый ответ уже на диске.',
  });
  const localNext = msg({
    id: 'local_next_tools',
    kind: 'text',
    role: 'user',
    content: 'Посмотри файлы',
    timestamp: '2026-09-06T05:45:00.000Z',
  });
  const liveTool = msg({
    id: 'live-tool-read',
    kind: 'tool_use',
    toolId: 'call-read-live',
    toolName: 'read_file',
    content: '',
  });

  const merged = computeMerged(
    [previousUser, previousAnswer],
    [localNext, liveTool],
  );
  assert.deepEqual(
    merged.map((row) => row.id),
    ['srv-user-1', 'srv-asst-1', 'local_next_tools', 'live-tool-read'],
  );
});

test('same toolId from disk and live is shown once', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Посмотри файл',
  });
  const diskTool = msg({
    id: 'hist-tool',
    kind: 'tool_use',
    toolId: 'call-read-1',
    toolName: 'read_file',
    content: '',
  });
  const liveTool = msg({
    id: 'live-tool',
    kind: 'tool_use',
    toolId: 'call-read-1',
    toolName: 'read_file',
    content: '',
  });

  const merged = computeMerged([user, diskTool], [liveTool]);
  assert.equal(merged.filter((row) => row.kind === 'tool_use').length, 1);
  assert.equal(merged[1]?.id, 'hist-tool');
});

test('prune keeps a live answer that is still longer than the disk prefix', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Запомни правило',
  });
  const diskPrefix = msg({
    id: 'srv-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог',
  });
  const liveLonger = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Запоминаю правило про WhatsApp-бота: он сам ведёт диалог — каталог или кнопка менеджера.',
  });

  const leftover = pruneRealtimeSupersededByServer([user, diskPrefix], [liveLonger]);
  assert.equal(leftover.length, 1);
  assert.equal(leftover[0]?.id, 'live-asst');
});

test('whitespace-only drift still collapses the live answer onto the disk snapshot', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'точнее ты дай',
  });
  const disk = msg({
    id: 'grok_hist_asst',
    kind: 'text',
    role: 'assistant',
    content: 'Даю ссылки, не названия. Ищу точные ролики на YouTube Music.\nЖми сразу это: https://youtu.be/Raofh8yzYXY — Echo Inside Me.',
  });
  const live = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'Даю ссылки, не названия. Ищу точные ролики на YouTube Music.Жми сразу это: https://youtu.be/Raofh8yzYXY — Echo Inside Me. Потом очередь ниже, всё кликабельно.',
  });

  const merged = computeMerged([user, disk], [live]);
  assert.deepEqual(merged.map((row) => row.role), ['user', 'assistant']);
  assert.equal(merged[1]?.id, 'live-asst');
});

test('a leftover previous answer after the next prompt is dropped, not shown twice', () => {
  const links = [
    'Даю ссылки, не названия. Ищу точные ролики на YouTube Music. Жми сразу это: https://youtu.be/Raofh8yzYXY — Echo Inside Me.',
    'Потом очередь ниже, всё кликабельно. Сейчас, по порядку: Black Feather, In the Space Between the Silence, MAKE A RUIN OF ME.',
    'Создатель точнее, чем имя в кредитах, из открытого нет. На Shazam так: Атанян Виктория Ивановна. Инстаграма певицы нет.',
  ].join(' ');
  const user1 = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'точнее ты дай',
  });
  const answer1 = msg({
    id: 'grok_hist_asst',
    kind: 'text',
    role: 'assistant',
    content: links,
  });
  const user2 = msg({
    id: 'local_links',
    kind: 'text',
    role: 'user',
    content: 'Атанян Виктория Ивановна, линки дать?',
    timestamp: '2026-09-05T16:15:18.000Z',
  });
  const leftoverTruncated = msg({
    id: 'replay-asst',
    kind: 'text',
    role: 'assistant',
    content: links.slice(0, 180),
  });

  const merged = computeMerged([user1, answer1], [user2, leftoverTruncated]);
  assert.deepEqual(
    merged.map((row) => row.role),
    ['user', 'assistant', 'user'],
  );
  assert.equal(merged.filter((row) => (row.content || '').includes('Даю ссылки')).length, 1);
  assert.equal(merged.at(-1)?.id, 'local_links');
});

test('prune drops a previous-turn leftover even after a new local prompt', () => {
  const links = 'Даю ссылки, не названия. Ищу точные ролики на YouTube Music. Жми сразу это: https://youtu.be/Raofh8yzYXY — Echo Inside Me. Потом очередь ниже, всё кликабельно.';
  const user1 = msg({
    id: 'srv-user-1',
    kind: 'text',
    role: 'user',
    content: 'точнее ты дай',
  });
  const answer1 = msg({
    id: 'grok_hist_asst',
    kind: 'text',
    role: 'assistant',
    content: links,
  });
  const user2 = msg({
    id: 'local_links',
    kind: 'text',
    role: 'user',
    content: 'Атанян Виктория Ивановна, линки дать?',
  });
  const leftover = msg({
    id: 'replay-asst',
    kind: 'text',
    role: 'assistant',
    content: links,
  });

  const leftoverAfter = pruneRealtimeSupersededByServer(
    [user1, answer1],
    [user2, leftover],
  );
  assert.deepEqual(leftoverAfter.map((row) => row.id), ['local_links']);
});

test('a long Grok turn does not append the sent prompt again under the answer', () => {
  const serverUser = msg({
    id: 'grok_hist_user',
    kind: 'text',
    role: 'user',
    content: 'Пожалуйста, исправь баг с чатом',
    timestamp: '2026-09-11T14:30:00.000Z',
  });
  const serverAnswer = msg({
    id: 'grok_hist_asst',
    kind: 'text',
    role: 'assistant',
    content: 'Исправляю: после ответа пузырь больше не должен повторяться внизу.',
    timestamp: '2026-09-11T14:30:00.000Z',
  });
  const localUser = msg({
    id: 'local_long_turn',
    kind: 'text',
    role: 'user',
    content: 'Пожалуйста, исправь баг с чатом',
    timestamp: '2026-09-11T14:18:00.000Z',
  });

  const merged = computeMerged([serverUser, serverAnswer], [localUser]);
  assert.equal(merged.filter((row) => row.role === 'user').length, 1);
  assert.equal(merged.at(-1)?.role, 'assistant');
  assert.equal(merged.filter((row) => row.id.startsWith('local_')).length, 0);

  const leftover = pruneRealtimeSupersededByServer(
    [serverUser, serverAnswer],
    [localUser],
  );
  assert.deepEqual(leftover, []);
});

test('local user echo does not shift the live assistant into the next turn for prune', () => {
  const user = msg({
    id: 'srv-user',
    kind: 'text',
    role: 'user',
    content: 'Чё это за хуйня вчера вечером была',
  });
  const serverAnswer = msg({
    id: 'srv-asst',
    kind: 'text',
    role: 'assistant',
    content: 'На скрине бот на «Оба» и «Мм» отвечает одно и то же длинное предложение.',
  });
  const localUser = msg({
    id: 'local_prompt',
    kind: 'text',
    role: 'user',
    content: 'Чё это за хуйня вчера вечером была',
  });
  const liveAnswer = msg({
    id: 'live-asst',
    kind: 'text',
    role: 'assistant',
    content: 'На скрине бот на «Оба» и «Мм» отвечает одно и то же длинное предложение.',
  });

  const leftover = pruneRealtimeSupersededByServer(
    [user, serverAnswer],
    [localUser, liveAnswer],
  );
  assert.deepEqual(leftover, []);
});

test('Grok history stamping the prompt minutes before the send does not duplicate it under the answer', () => {
  // chat_history.jsonl has no clocks; rows are spread evenly over the session,
  // so the last prompt lands minutes before the real send while the final row
  // carries the file mtime.
  const serverUser = msg({ id: 'grok_user', kind: 'text', role: 'user', content: 'Добавь кнопку', timestamp: '2026-10-10T14:24:00.000Z' });
  const serverTool = msg({ id: 'grok_tool', kind: 'tool_use', timestamp: '2026-10-10T14:27:00.000Z' } as Partial<NormalizedMessage> & Pick<NormalizedMessage, 'id' | 'kind'>);
  const serverAnswer = msg({ id: 'grok_answer', kind: 'text', role: 'assistant', content: 'Кнопка готова.', timestamp: '2026-10-10T14:30:20.000Z' });
  const localUser = msg({ id: 'local_send', kind: 'text', role: 'user', content: 'Добавь кнопку', timestamp: '2026-10-10T14:30:00.000Z' });

  const merged = computeMerged([serverUser, serverTool, serverAnswer], [localUser]);
  assert.equal(merged.filter((row) => row.role === 'user').length, 1);
  assert.equal(merged.at(-1)?.id, 'grok_answer');
  assert.deepEqual(pruneRealtimeSupersededByServer([serverUser, serverTool, serverAnswer], [localUser]), []);
});

test('Grok: the same prompt sent again before Grok writes it stays visible', () => {
  const serverUser = msg({ id: 'grok_old_user', kind: 'text', role: 'user', content: 'привет', timestamp: '2026-10-10T13:00:00.000Z' });
  const serverAnswer = msg({ id: 'grok_old_answer', kind: 'text', role: 'assistant', content: 'Привет!', timestamp: '2026-10-10T13:00:30.000Z' });
  const localUser = msg({ id: 'local_again', kind: 'text', role: 'user', content: 'привет', timestamp: '2026-10-10T14:30:00.000Z' });

  const merged = computeMerged([serverUser, serverAnswer], [localUser]);
  assert.equal(merged.filter((row) => row.role === 'user').length, 2);
  assert.equal(merged.at(-1)?.id, 'local_again');
});

test('hidden catalog brief on disk still matches the visible bubble', () => {
  const serverUser = msg({ id: 'srv_brief', kind: 'text', role: 'user', content: '<catalog_brief>\nспецификация\n</catalog_brief>\n\nСобери каталог', timestamp: '2026-10-10T14:30:05.000Z' });
  const localUser = msg({ id: 'local_brief', kind: 'text', role: 'user', content: 'Собери каталог', timestamp: '2026-10-10T14:30:00.000Z' });

  const merged = computeMerged([serverUser], [localUser]);
  assert.equal(merged.filter((row) => row.role === 'user').length, 1);
});

test('an id-less realtime row (e.g. a stray gateway frame) never breaks the history merge', () => {
  const history = [
    msg({ id: 'h1', kind: 'text', role: 'user', content: 'Вопрос', timestamp: '2026-10-12T11:00:00.000Z' }),
    msg({ id: 'h2', kind: 'text', role: 'assistant', content: 'Ответ', timestamp: '2026-10-12T11:01:00.000Z' }),
  ];
  const stray = { kind: 'attention_changed', sessionId: SESSION, timestamp: '2026-10-12T16:40:47.438Z' } as unknown as NormalizedMessage;

  const merged = computeMerged(history, [stray]);
  assert.deepEqual(merged.slice(0, 2).map((row) => row.id), ['h1', 'h2']);
  assert.doesNotThrow(() => pruneRealtimeSupersededByServer(history, [stray]));
});

test('Claude: a prompt interrupted before it reached disk does not hang under the next answer', () => {
  // 06.11: «realme rmx3231» → «Стоп» через 3 с → полный вопрос и ответ.
  // На диске первого вопроса нет, пузырь висел последним под ответом.
  const interrupted = msg({ id: 'local_short', provider: 'claude', kind: 'text', role: 'user', content: 'realme rmx3231', timestamp: '2026-11-06T07:22:02.000Z' });
  const question = msg({ id: 'local_full', provider: 'claude', kind: 'text', role: 'user', content: 'realme rmx3231 можно ли тут установить детский режим?', timestamp: '2026-11-06T07:23:04.000Z' });
  const serverQuestion = msg({ ...question, id: 'srv-user', timestamp: '2026-11-06T07:23:06.435Z' });
  const serverAnswer = msg({ id: 'srv-asst', provider: 'claude', kind: 'text', role: 'assistant', content: 'Да, можно, но не встроенным «детским режимом».', timestamp: '2026-11-06T07:23:41.047Z' });

  const merged = computeMerged([serverQuestion, serverAnswer], [interrupted, question]);
  assert.deepEqual(merged.map((row) => row.id), ['srv-user', 'srv-asst']);
  assert.deepEqual(pruneRealtimeSupersededByServer([serverQuestion, serverAnswer], [interrupted, question]), []);
});

test('Claude: a just-sent prompt not yet on disk stays after the previous answer', () => {
  const previous = msg({ id: 'srv-user', provider: 'claude', kind: 'text', role: 'user', content: 'первый', timestamp: '2026-11-06T07:20:00.000Z' });
  const answer = msg({ id: 'srv-asst', provider: 'claude', kind: 'text', role: 'assistant', content: 'Ответ.', timestamp: '2026-11-06T07:20:30.000Z' });
  const next = msg({ id: 'local_next', provider: 'claude', kind: 'text', role: 'user', content: 'второй', timestamp: '2026-11-06T07:20:35.000Z' });

  assert.deepEqual(computeMerged([previous, answer], [next]).map((row) => row.id), ['srv-user', 'srv-asst', 'local_next']);
  assert.deepEqual(pruneRealtimeSupersededByServer([previous, answer], [next]).map((row) => row.id), ['local_next']);
});

test('a message the SERVER sent from its queue (local_queue_*) and the same text from history make one bubble', () => {
  const previousAnswer = msg({ id: 'srv-asst-0', kind: 'text', role: 'assistant', content: 'Готово.', timestamp: '2026-11-23T16:00:00.000Z' });
  const historyUser = msg({ id: 'srv-user-q', kind: 'text', role: 'user', content: 'Теперь сделай вторую часть', timestamp: '2026-11-23T16:05:01.000Z' });
  const queueBubble = msg({ id: 'local_queue_abc123', kind: 'text', role: 'user', content: 'Теперь сделай вторую часть', timestamp: '2026-11-23T16:05:00.000Z' });
  const liveAnswer = msg({ id: 'live-asst-1', kind: 'text', role: 'assistant', content: 'Делаю.', timestamp: '2026-11-23T16:05:03.000Z' });

  // Live only: the server's own bubble shows once, in order.
  assert.deepEqual(computeMerged([previousAnswer], [queueBubble, liveAnswer]).map((row) => row.id), ['srv-asst-0', 'local_queue_abc123', 'live-asst-1']);
  // After the history reload carries the same text: still one user bubble.
  const merged = computeMerged([previousAnswer, historyUser], [queueBubble, liveAnswer]);
  assert.equal(merged.filter((row) => row.role === 'user').length, 1);
  assert.equal(merged.some((row) => row.id === 'local_queue_abc123'), false);
});

test('Gemini live tool_use/exit_plan_mode/tool_result/thinking with mismatched toolIds are pruned after disk refresh', () => {
  const diskUser = msg({ id: 'agy_hist_s_0_user', provider: 'gemini', kind: 'text', role: 'user', content: 'Сделай план и поправь' });
  const diskThinking = msg({ id: 'agy_hist_s_1_thinking', provider: 'gemini', kind: 'thinking', content: 'Читаю код' });
  const diskToolRead = msg({ id: 'agy_hist_s_1_tool_0', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'agy_tool_conv_1_0', toolResult: { content: 'ok', isError: false } });
  const diskToolPlan = msg({ id: 'agy_hist_s_2_tool_0', provider: 'gemini', kind: 'tool_use', toolName: 'exit_plan_mode', toolId: 'agy_tool_conv_2_0', toolResult: { content: 'approved', isError: false } });
  const diskToolEdit = msg({ id: 'agy_hist_s_3_tool_0', provider: 'gemini', kind: 'tool_use', toolName: 'edit_file', toolId: 'agy_tool_conv_3_0', toolResult: { content: 'edited', isError: false } });
  const diskAnswer = msg({ id: 'agy_hist_s_4_assistant', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Готово — всё обновлено и проверено тестами.' });

  const liveUser = msg({ id: 'local_1', provider: 'gemini', kind: 'text', role: 'user', content: 'Сделай план и поправь' });
  const liveThinking = msg({ id: 'agy_thinking_conv_1', provider: 'gemini', kind: 'thinking', content: 'Читаю код' });
  const liveReadUse = msg({ id: 'agy_tool_conv_6_call', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'agy_tool_conv_6' });
  const liveReadRes = msg({ id: 'agy_tool_conv_6_result', provider: 'gemini', kind: 'tool_result', toolId: 'agy_tool_conv_6', content: 'ok' });
  const livePlanUse = msg({ id: 'agy_tool_conv_80_call', provider: 'gemini', kind: 'tool_use', toolName: 'exit_plan_mode', toolId: 'agy_tool_conv_80' });
  const livePlanRes = msg({ id: 'agy_tool_conv_80_result', provider: 'gemini', kind: 'tool_result', toolId: 'agy_tool_conv_80', content: 'approved' });
  const liveEditUse = msg({ id: 'agy_tool_conv_90_call', provider: 'gemini', kind: 'tool_use', toolName: 'edit_file', toolId: 'agy_tool_conv_90' });
  const liveEditRes = msg({ id: 'agy_tool_conv_90_result', provider: 'gemini', kind: 'tool_result', toolId: 'agy_tool_conv_90', content: 'edited' });
  const liveAnswer = msg({ id: 'live_text_1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Готово — всё обновлено и проверено тестами.' });

  const server = [diskUser, diskThinking, diskToolRead, diskToolPlan, diskToolEdit, diskAnswer];
  const realtime = [liveUser, liveThinking, liveReadUse, liveReadRes, livePlanUse, livePlanRes, liveEditUse, liveEditRes, liveAnswer];

  assert.deepEqual(pruneRealtimeSupersededByServer(server, realtime), []);
  const merged = computeMerged(server, pruneRealtimeSupersededByServer(server, realtime));
  assert.equal(merged.at(-1)?.id, 'agy_hist_s_4_assistant');
});

test('Gemini live tools/plan without live final text are pruned once disk has the turn with matching tools and answer', () => {
  const diskUser = msg({ id: 'agy_hist_s_0_user', provider: 'gemini', kind: 'text', role: 'user', content: 'Сделай' });
  const diskPlan = msg({ id: 'agy_hist_s_2_tool_0', provider: 'gemini', kind: 'tool_use', toolName: 'exit_plan_mode', toolId: 'agy_tool_conv_2_0' });
  const diskAnswer = msg({ id: 'agy_hist_s_4_assistant', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Готово.' });

  const livePlan = msg({ id: 'agy_tool_conv_80_call', provider: 'gemini', kind: 'tool_use', toolName: 'exit_plan_mode', toolId: 'agy_tool_conv_80' });
  const livePlanRes = msg({ id: 'agy_tool_conv_80_result', provider: 'gemini', kind: 'tool_result', toolId: 'agy_tool_conv_80', content: 'approved' });

  const leftover = pruneRealtimeSupersededByServer([diskUser, diskPlan, diskAnswer], [livePlan, livePlanRes]);
  assert.deepEqual(leftover, []);
});

test('mid-turn refresh: disk has 2 read_files, live has 4 read_files → only 2 newer live tools remain', () => {
  const diskUser = msg({ id: 'srv-u', provider: 'gemini', kind: 'text', role: 'user', content: 'Проверь' });
  const diskR1 = msg({ id: 'srv-r1', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'disk-1' });
  const diskR2 = msg({ id: 'srv-r2', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'disk-2' });

  const liveR1 = msg({ id: 'live-r1', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'live-1' });
  const liveR1Res = msg({ id: 'live-r1-res', provider: 'gemini', kind: 'tool_result', toolId: 'live-1', content: '1' });
  const liveR2 = msg({ id: 'live-r2', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'live-2' });
  const liveR2Res = msg({ id: 'live-r2-res', provider: 'gemini', kind: 'tool_result', toolId: 'live-2', content: '2' });
  const liveR3 = msg({ id: 'live-r3', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'live-3' });
  const liveR4 = msg({ id: 'live-r4', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'live-4' });

  const leftover = pruneRealtimeSupersededByServer(
    [diskUser, diskR1, diskR2],
    [liveR1, liveR1Res, liveR2, liveR2Res, liveR3, liveR4],
  );
  assert.deepEqual(leftover.map((row) => row.id), ['live-r3', 'live-r4']);
});

test('Turn 2 live tools are not pruned by Turn 1 disk tools', () => {
  const diskUser1 = msg({ id: 'srv-u1', provider: 'gemini', kind: 'text', role: 'user', content: 'Первый' });
  const diskTool1 = msg({ id: 'srv-t1', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'disk-t1' });
  const diskAnswer1 = msg({ id: 'srv-a1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Ответ 1' });
  const diskUser2 = msg({ id: 'srv-u2', provider: 'gemini', kind: 'text', role: 'user', content: 'Второй' });

  const liveTool2 = msg({ id: 'live-t2', provider: 'gemini', kind: 'tool_use', toolName: 'read_file', toolId: 'live-t2' });
  const leftover = pruneRealtimeSupersededByServer([diskUser1, diskTool1, diskAnswer1, diskUser2], [liveTool2]);
  assert.deepEqual(leftover.map((row) => row.id), ['live-t2']);
});

test('Gemini: truncated trailing assistant fragment in realtime collapses against full disk bubble instead of jumping below tools', () => {
  const diskUser = msg({
    id: 'agy_hist_s_0_user',
    provider: 'gemini',
    kind: 'text',
    role: 'user',
    content: 'Помогите найти похожий шоп с аккаунтами',
    timestamp: '2026-12-15T13:18:51Z',
  });
  const diskAsst1 = msg({
    id: 'agy_hist_s_5_assistant',
    provider: 'gemini',
    kind: 'text',
    role: 'assistant',
    content: 'Сейчас посмотрю скриншот и проверю записи в Obsidian (есть ли уже проверенные шопы аккаунтов в базе), затем подберу аналогичные площадки под запрос.',
    timestamp: '2026-12-15T13:18:53Z',
  });
  const diskTool = msg({
    id: 'agy_hist_s_5_tool_0',
    provider: 'gemini',
    kind: 'tool_use',
    toolName: 'read_file',
    toolId: 'agy_tool_s_5_0',
    timestamp: '2026-12-15T13:18:53Z',
  });
  const diskAsst2 = msg({
    id: 'agy_hist_s_8_assistant',
    provider: 'gemini',
    kind: 'text',
    role: 'assistant',
    content: 'Проверю заметки по прошлым покупкам аккаунтов и поищу в сети живые магазины расходников.',
    timestamp: '2026-12-15T13:18:58Z',
  });
  const truncatedSuffix = msg({
    id: 'text_truncated_suffix',
    provider: 'gemini',
    kind: 'text',
    role: 'assistant',
    content: 'ккаунтов в базе), затем подберу аналогичные площадки под запрос.',
    timestamp: '2026-12-15T13:18:54Z',
  });

  const server = [diskUser, diskAsst1, diskTool, diskAsst2];
  assert.deepEqual(pruneRealtimeSupersededByServer(server, [truncatedSuffix]), []);
  const merged = computeMerged(server, [truncatedSuffix]);
  assert.deepEqual(merged.map((row) => row.id), server.map((row) => row.id));
});

test('Gemini: older connection-lost error and unpersisted local prompts are pruned once a newer server turn exists', () => {
  const prevUser = msg({
    id: 'agy_hist_s_0_user',
    provider: 'gemini',
    kind: 'text',
    role: 'user',
    content: 'Собери статистику с TikTok',
    timestamp: '2026-12-15T11:45:07Z',
  });
  const prevAnswer = msg({
    id: 'agy_hist_s_84_assistant',
    provider: 'gemini',
    kind: 'text',
    role: 'assistant',
    content: 'Зелёная кнопка сработала сразу.',
    timestamp: '2026-12-15T11:50:32Z',
  });
  const newerServerUser = msg({
    id: 'agy_hist_s_85_user',
    provider: 'gemini',
    kind: 'text',
    role: 'user',
    content: 'что тебя прерывает',
    timestamp: '2026-12-15T13:19:13Z',
  });

  const oldOrphanError = msg({
    id: 'run_orphaned_old',
    provider: 'gemini',
    kind: 'error',
    content: 'Связь с сервером оборвалась посреди ответа.',
    timestamp: '2026-12-15T11:44:58Z',
  });
  const abandonedLocal1 = msg({
    id: 'local_150230',
    provider: 'claude',
    kind: 'text',
    role: 'user',
    content: 'Сколько лидов было?',
    timestamp: '2026-12-15T12:02:30Z',
  });
  const abandonedLocal2 = msg({
    id: 'local_150754',
    provider: 'gemini',
    kind: 'text',
    role: 'user',
    content: '?',
    timestamp: '2026-12-15T12:07:54Z',
  });
  const currentTool = msg({
    id: 'agy_tool_current_call',
    provider: 'gemini',
    kind: 'tool_use',
    toolName: 'run_command',
    toolId: 'agy_tool_current',
    timestamp: '2026-12-15T13:19:16Z',
  });

  const server = [prevUser, prevAnswer, newerServerUser];
  const realtime = [oldOrphanError, abandonedLocal1, abandonedLocal2, currentTool];
  const pruned = pruneRealtimeSupersededByServer(server, realtime);
  assert.deepEqual(pruned.map((row) => row.id), ['agy_tool_current_call']);

  const merged = computeMerged(server, realtime);
  assert.deepEqual(
    merged.map((row) => row.id),
    ['agy_hist_s_0_user', 'agy_hist_s_84_assistant', 'agy_hist_s_85_user', 'agy_tool_current_call'],
  );
});

test('a fresh error in the current turn is preserved while an older-turn live assistant remnant is dropped', () => {
  const user1 = msg({ id: 'srv-u1', provider: 'gemini', kind: 'text', role: 'user', content: 'Первый', timestamp: '2026-12-15T11:00:00Z' });
  const ans1 = msg({ id: 'srv-a1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Ответ 1', timestamp: '2026-12-15T11:01:00Z' });
  const user2 = msg({ id: 'srv-u2', provider: 'gemini', kind: 'text', role: 'user', content: 'Второй', timestamp: '2026-12-15T12:00:00Z' });

  const oldRemnant = msg({ id: 'old_stream_remnant', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Несовпавший обрывок прошлого хода', timestamp: '2026-12-15T11:00:30Z' });
  const localUser2 = msg({ id: 'local_u2', provider: 'gemini', kind: 'text', role: 'user', content: 'Второй', timestamp: '2026-12-15T12:00:00Z' });
  const freshError = msg({ id: 'protocol_error_now', provider: 'gemini', kind: 'error', content: 'Quota exceeded', timestamp: '2026-12-15T12:00:05Z' });

  const pruned = pruneRealtimeSupersededByServer([user1, ans1, user2], [oldRemnant, localUser2, freshError]);
  assert.deepEqual(pruned.map((row) => row.id), ['protocol_error_now']);
});

test('stale run_orphaned banner before a completed assistant answer in the same turn is dropped', () => {
  const user1 = msg({ id: 'srv-u1', provider: 'gemini', kind: 'text', role: 'user', content: 'Собери статистику', timestamp: '2026-12-15T11:45:07Z' });
  const ans1 = msg({ id: 'srv-a1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Вот статистика', timestamp: '2026-12-15T11:50:32Z' });
  const staleOrphan = msg({ id: 'run_orphaned_1', provider: 'gemini', kind: 'error', content: 'Связь оборвалась', timestamp: '2026-12-15T11:44:58Z' });

  assert.deepEqual(pruneRealtimeSupersededByServer([user1, ans1], [staleOrphan]), []);
  assert.deepEqual(computeMerged([user1, ans1], [staleOrphan]).map((r) => r.id), ['srv-u1', 'srv-a1']);
});

test('Gemini: duplicated-prefix live bubble is pruned against clean disk copy and never jumps below a newer turn', () => {
  const cleanInterim = 'Обе стороны поднялись и уже увидели друг друга по домашней сети: на Mac работает ru.neo3.win-media-key, первый PING прошёл с OK PONG.';
  const corruptedLive = `Обе стороны поднялись и уже увидели друг друга по домашней ${cleanInterim}`;

  const user1 = msg({ id: 'agy_0_user', provider: 'gemini', kind: 'text', role: 'user', content: 'Почини Play', timestamp: '2026-12-16T08:07:07Z' });
  const interim1 = msg({ id: 'agy_46_asst', provider: 'gemini', kind: 'text', role: 'assistant', content: cleanInterim, timestamp: '2026-12-16T08:11:41Z' });
  const final1 = msg({ id: 'agy_58_asst', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Готово: кнопка Play работает.', timestamp: '2026-12-16T08:12:35Z' });
  const user2 = msg({ id: 'agy_59_user', provider: 'gemini', kind: 'text', role: 'user', content: 'Добавь громкость и Mute', timestamp: '2026-12-16T08:16:45Z' });
  const final2 = msg({ id: 'agy_92_asst', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Сделано: весь медиа-ряд работает.', timestamp: '2026-12-16T08:20:19Z' });

  const zombieLive = msg({ id: 'text_zombie_1111', provider: 'gemini', kind: 'text', role: 'assistant', content: corruptedLive, timestamp: '2026-12-16T08:11:41Z' });

  // Same-turn: corrupted A+A+B is pruned and clean disk A+B is kept intact.
  const sameTurnServer = [user1, interim1, final1];
  assert.deepEqual(pruneRealtimeSupersededByServer(sameTurnServer, [zombieLive]), []);
  const sameTurnMerged = computeMerged(sameTurnServer, [zombieLive]);
  assert.deepEqual(sameTurnMerged.map((r) => r.id), ['agy_0_user', 'agy_46_asst', 'agy_58_asst']);
  assert.equal(sameTurnMerged[1].content, cleanInterim);

  // Across turns: even without calling prune first, computeMerged drops the 11:11 zombie below 11:20.
  const twoTurnServer = [user1, interim1, final1, user2, final2];
  assert.deepEqual(pruneRealtimeSupersededByServer(twoTurnServer, [zombieLive]), []);
  const twoTurnMerged = computeMerged(twoTurnServer, [zombieLive]);
  assert.deepEqual(twoTurnMerged.map((r) => r.id), ['agy_0_user', 'agy_46_asst', 'agy_58_asst', 'agy_59_user', 'agy_92_asst']);
});

test('same-turn watermark drops an earlier mismatched live assistant bubble once later rows of the turn are on disk', () => {
  const user1 = msg({ id: 'srv_u1', provider: 'gemini', kind: 'text', role: 'user', content: 'Сделай проверку', timestamp: '2026-12-16T08:10:00Z' });
  const diskInterim = msg({ id: 'srv_a1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Проверяю логи сервера.', timestamp: '2026-12-16T08:10:05Z' });
  const diskFinal = msg({ id: 'srv_a2', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Проверка завершена успешно.', timestamp: '2026-12-16T08:10:20Z' });

  const liveMismatchedInterim = msg({ id: 'live_a1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Совсем другой промежуточный текст', timestamp: '2026-12-16T08:10:05Z' });
  const liveFinal = msg({ id: 'live_a2', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Проверка завершена успешно.', timestamp: '2026-12-16T08:10:20Z' });

  const pruned = pruneRealtimeSupersededByServer([user1, diskInterim, diskFinal], [liveMismatchedInterim, liveFinal]);
  assert.deepEqual(pruned, []);
});

test('Gemini: matching live error and disk history error deduplicate cleanly within the same turn', () => {
  const safetyMsg = 'Фильтр безопасности Google заблокировал ответ (content safety filters) — попробуй переформулировать запрос, убрать системные команды (например, исключения Windows Defender) или переключить модель.';
  const diskUser = msg({ id: 'agy_hist_s_0_user', provider: 'gemini', kind: 'text', role: 'user', content: 'что за ошибка такая', timestamp: '2026-12-28T08:04:48Z' });
  const diskAsst = msg({ id: 'agy_hist_s_81_assistant', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Сейчас загляну в лог Neo3.', timestamp: '2026-12-28T08:04:53Z' });
  const diskErr = msg({ id: 'agy_hist_s_81_error', provider: 'gemini', kind: 'error', content: safetyMsg, timestamp: '2026-12-28T08:04:53Z' });

  const liveAsst = msg({ id: 'live_asst_1', provider: 'gemini', kind: 'text', role: 'assistant', content: 'Сейчас загляну в лог Neo3.', timestamp: '2026-12-28T08:04:53Z' });
  const liveErr = msg({ id: 'live_err_1', provider: 'gemini', kind: 'error', content: safetyMsg, timestamp: '2026-12-28T08:05:19Z' });

  const pruned = pruneRealtimeSupersededByServer([diskUser, diskAsst, diskErr], [liveAsst, liveErr]);
  assert.deepEqual(pruned, []);

  const merged = computeMerged([diskUser, diskAsst, diskErr], [liveAsst, liveErr]);
  assert.deepEqual(merged.map((r) => r.kind), ['text', 'text', 'error']);
  assert.equal(merged[2]?.id, 'agy_hist_s_81_error');
});

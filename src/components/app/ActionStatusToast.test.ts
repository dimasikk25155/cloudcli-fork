import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ActionStatusToastView } from './ActionStatusToast';

test('ActionStatusToastView renders nothing when view is null', () => {
  const html = renderToStaticMarkup(
    React.createElement(ActionStatusToastView, { view: null, onDismiss: () => {} }),
  );
  assert.equal(html, '');
});

test('ActionStatusToastView anchors to top-center in the user line of sight, never bottom', () => {
  const html = renderToStaticMarkup(
    React.createElement(ActionStatusToastView, {
      view: {
        tone: 'sending',
        title: 'Запрос отправлен, пожалуйста, ожидайте…',
        detail: 'Переименование сессии',
      },
      onDismiss: () => {},
    }),
  );

  assert.match(html, /data-action-status-toast="sending"/);
  assert.match(html, /top-\[calc\(env\(safe-area-inset-top,0px\)\+0\.75rem\)\]/);
  assert.doesNotMatch(html, /\bbottom-\[/);
  assert.match(html, /toast-drop-in/);
  assert.match(html, /Запрос отправлен, пожалуйста, ожидайте/);
  assert.match(html, /Переименование сессии/);
  assert.doesNotMatch(html, /Скрыть уведомление/);
});

test('ActionStatusToastView renders dismiss button for done and error tones', () => {
  const doneHtml = renderToStaticMarkup(
    React.createElement(ActionStatusToastView, {
      view: {
        tone: 'done',
        title: 'Сессия переименована',
        dismissKey: 'session-rename:s1',
      },
      onDismiss: () => {},
    }),
  );
  assert.match(doneHtml, /data-action-status-toast="done"/);
  assert.match(doneHtml, /Сессия переименована/);
  assert.match(doneHtml, /Скрыть уведомление/);

  const errHtml = renderToStaticMarkup(
    React.createElement(ActionStatusToastView, {
      view: {
        tone: 'error',
        title: 'Не удалось переименовать сессию',
        detail: 'Переименование сессии',
        dismissKey: 'session-rename:s1',
      },
      onDismiss: () => {},
    }),
  );
  assert.match(errHtml, /data-action-status-toast="error"/);
  assert.match(errHtml, /Не удалось переименовать сессию/);
  assert.match(errHtml, /Скрыть уведомление/);
});

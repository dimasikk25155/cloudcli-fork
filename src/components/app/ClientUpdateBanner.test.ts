import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  applyBuildCheck,
  createInitialClientUpdateState,
  dismissAvailableBuild,
  fetchServerClientBuildId,
  isUpdateBannerVisible,
  resolveAppPrefix,
} from './clientUpdateModel';
import { ClientUpdateBannerView } from './ClientUpdateBanner';

test('client update state machine shows banner on new hash, respects dismiss, and re-shows on an even newer hash', () => {
  let state = createInitialClientUpdateState('index-AAA111.js');
  assert.equal(isUpdateBannerVisible(state), false);

  // Same hash -> still hidden
  state = applyBuildCheck(state, 'index-AAA111.js');
  assert.equal(isUpdateBannerVisible(state), false);

  // New build arrives -> visible
  state = applyBuildCheck(state, 'index-BBB222.js');
  assert.equal(isUpdateBannerVisible(state), true);

  // User dismisses -> hidden for BBB222
  state = dismissAvailableBuild(state);
  assert.equal(isUpdateBannerVisible(state), false);

  // Re-checking BBB222 stays quiet
  state = applyBuildCheck(state, 'index-BBB222.js');
  assert.equal(isUpdateBannerVisible(state), false);

  // Even newer build CCC333 arrives -> visible again
  state = applyBuildCheck(state, 'index-CCC333.js');
  assert.equal(isUpdateBannerVisible(state), true);

  // Rollback back to current build clears the banner
  state = applyBuildCheck(state, 'index-AAA111.js');
  assert.equal(isUpdateBannerVisible(state), false);
});

test('dev mode (currentBuild = null) never activates the update banner', () => {
  const initial = createInitialClientUpdateState(null);
  const next = applyBuildCheck(initial, 'index-BBB222.js');
  assert.equal(isUpdateBannerVisible(next), false);
});

test('fetchServerClientBuildId reads /health clientBuild first and falls back to HTML on older servers', async () => {
  const calls: string[] = [];

  const fromHealth = await fetchServerClientBuildId({
    prefix: '/neo',
    fetchImpl: async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'ok', clientBuild: 'index-NEW123.js' }),
        text: async () => '',
      };
    },
  });
  assert.equal(fromHealth, 'index-NEW123.js');
  assert.deepEqual(calls, ['/neo/health']);

  // Fallback when running against a pre-restart server that omits `clientBuild`
  const fallbackCalls: string[] = [];
  const fromHtml = await fetchServerClientBuildId({
    fetchImpl: async (url) => {
      fallbackCalls.push(url);
      if (url === '/health') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'ok', version: '1.37.0' }),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => '<script type="module" crossorigin src="/assets/index-FALLBACK9.js"></script>',
      };
    },
  });
  assert.equal(fromHtml, 'index-FALLBACK9.js');
  assert.deepEqual(fallbackCalls, ['/health', '/']);

  // Transient 502 during server restart returns null without fallback
  const errCalls: string[] = [];
  const on502 = await fetchServerClientBuildId({
    fetchImpl: async (url) => {
      errCalls.push(url);
      return { ok: false, status: 502, json: async () => ({}), text: async () => '' };
    },
  });
  assert.equal(on502, null);
  assert.deepEqual(errCalls, ['/health']);
});

test('resolveAppPrefix detects reverse-proxy prefix from module script src', () => {
  const fakeDoc = {
    baseURI: 'https://claude.neo3.ru/ai/session/123',
    querySelectorAll: () => [
      { getAttribute: () => '/ai/assets/index-DIMbzHHW.js' },
    ] as unknown as NodeListOf<Element>,
  };
  assert.equal(resolveAppPrefix(fakeDoc, { location: { href: 'https://claude.neo3.ru/ai/' } }), '/ai');
  assert.equal(resolveAppPrefix(fakeDoc, { __ROUTER_BASENAME__: '/custom/' }), '/custom');
});

test('ClientUpdateBannerView renders nothing when hidden and renders quiet reload pill when visible', () => {
  const hidden = renderToStaticMarkup(
    React.createElement(ClientUpdateBannerView, { visible: false, onReload: () => {}, onDismiss: () => {} }),
  );
  assert.equal(hidden, '');

  const shown = renderToStaticMarkup(
    React.createElement(ClientUpdateBannerView, { visible: true, onReload: () => {}, onDismiss: () => {} }),
  );
  assert.match(shown, /data-client-update-banner/);
  assert.match(shown, /Вышло обновление/);
  assert.match(shown, /Обновить страницу/);
  assert.match(shown, /Скрыть напоминание об обновлении/);
});

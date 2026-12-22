import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  dismissBillingItem,
  dismissRenewalItem,
  getBillingFeedSnapshot,
  muteBillingSender,
  unmuteBillingSender,
} from '../billing-feed.service.js';

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo3-billing-feed-'));
  const feedFile = path.join(dir, 'billing-feed.json');
  const stateFile = path.join(dir, 'billing-feed-state.json');
  return { dir, feedFile, stateFile };
}

test('computes monthly totals, active items, upcoming renewals, dismiss and mute cleanly', () => {
  const { feedFile, stateFile } = makeFixture();
  const nowMs = Date.parse('2026-12-22T19:00:00Z');
  const dec21Ts = Math.floor(Date.parse('2026-12-21T02:24:05Z') / 1000);
  const dec18Ts = Math.floor(Date.parse('2026-12-18T10:00:00Z') / 1000);

  fs.writeFileSync(
    feedFile,
    JSON.stringify({
      version: 1,
      updatedAt: '2026-12-22T19:00:00Z',
      items: [
        {
          id: 'grok-dec',
          ts: dec21Ts,
          date: '2026-12-21',
          kind: 'charge',
          service: 'Grok xAI',
          senderAddr: 'invoice+statements+acct_1@stripe.com',
          senderDomain: 'stripe.com',
          subject: 'Your receipt from Grok xAI #2682-5142',
          amount: 100,
          currency: 'USD',
          amountDisplay: '$100.00',
          nextRenewalDate: '2026-12-28',
          accountId: 'acc1',
          accountLabel: 'draketgn2517',
          accountEmoji: '🟧',
          accountEmail: 'draketgn2517@gmail.com',
        },
        {
          id: 'sel-dec',
          ts: dec18Ts,
          date: '2026-12-18',
          kind: 'charge',
          service: 'Selectel',
          senderAddr: 'billing@selectel.ru',
          senderDomain: 'selectel.ru',
          subject: 'Счёт на оплату № 1234',
          amount: 4500,
          currency: 'RUB',
          amountDisplay: '4 500 ₽',
          nextRenewalDate: '2027-01-25',
          accountId: 'acc2',
          accountLabel: 'dimasikk25155',
          accountEmoji: '🟦',
          accountEmail: 'dimasikk25155@gmail.com',
        },
      ],
    }),
  );

  const initial = getBillingFeedSnapshot({ feedFile, stateFile, nowMs });
  assert.equal(initial.available, true);
  assert.equal(initial.items.length, 2);
  // Stripe merchants key by service so muting one never silences other Stripe merchants.
  assert.equal(initial.items[0].senderKey, 'service:grok xai');
  assert.equal(initial.items[1].senderKey, 'billing@selectel.ru');
  assert.deepEqual(
    initial.monthlyTotals.map((t) => [t.currency, t.amount]),
    [['USD', 100], ['RUB', 4500]],
  );
  // Only Grok renews within 14 days (Dec 28 is +6 days; Jan 25 is +34 days).
  assert.equal(initial.upcomingRenewals.length, 1);
  assert.equal(initial.upcomingRenewals[0].service, 'Grok xAI');
  assert.equal(initial.upcomingRenewals[0].daysLeft, 6);

  // Dismissing an item removes it from the feed but keeps it in the monthly total.
  dismissBillingItem('grok-dec', stateFile);
  const afterDismiss = getBillingFeedSnapshot({ feedFile, stateFile, nowMs });
  assert.equal(afterDismiss.items.length, 1);
  assert.deepEqual(
    afterDismiss.monthlyTotals.map((t) => [t.currency, t.amount]),
    [['USD', 100], ['RUB', 4500]],
  );

  // Dismissing renewal hides the reminder.
  dismissRenewalItem(initial.upcomingRenewals[0].key, stateFile);
  assert.equal(getBillingFeedSnapshot({ feedFile, stateFile, nowMs }).upcomingRenewals.length, 0);

  // Muting hides a sender from both items and monthly totals; unmuting restores it.
  muteBillingSender('billing@selectel.ru', stateFile);
  const afterMute = getBillingFeedSnapshot({ feedFile, stateFile, nowMs });
  assert.equal(afterMute.items.length, 0);
  assert.deepEqual(afterMute.monthlyTotals.map((t) => t.currency), ['USD']);
  assert.deepEqual(afterMute.mutedSenders, ['billing@selectel.ru']);

  unmuteBillingSender('billing@selectel.ru', stateFile);
  assert.equal(getBillingFeedSnapshot({ feedFile, stateFile, nowMs }).items.length, 1);
});

test('suppresses upcoming renewal when a newer refund arrived for that service', () => {
  const { feedFile, stateFile } = makeFixture();
  const nowMs = Date.parse('2026-12-22T19:00:00Z');
  fs.writeFileSync(
    feedFile,
    JSON.stringify({
      version: 1,
      updatedAt: '2026-12-22T19:00:00Z',
      items: [
        {
          id: 'chg',
          ts: 1797819845,
          date: '2026-12-21',
          kind: 'charge',
          service: 'Grok xAI',
          senderAddr: 'invoice@stripe.com',
          senderDomain: 'stripe.com',
          subject: 'Receipt $100',
          amount: 100,
          currency: 'USD',
          amountDisplay: '$100.00',
          nextRenewalDate: '2026-12-26',
          accountId: 'acc1',
          accountLabel: 'drake',
          accountEmoji: '🟧',
          accountEmail: 'draketgn2517@gmail.com',
        },
        {
          id: 'ref',
          ts: 1797899845,
          date: '2026-12-22',
          kind: 'refund',
          service: 'Grok xAI',
          senderAddr: 'invoice@stripe.com',
          senderDomain: 'stripe.com',
          subject: 'Refund $100',
          amount: 100,
          currency: 'USD',
          amountDisplay: '$100.00',
          accountId: 'acc1',
          accountLabel: 'drake',
          accountEmoji: '🟧',
          accountEmail: 'draketgn2517@gmail.com',
        },
      ],
    }),
  );

  const snap = getBillingFeedSnapshot({ feedFile, stateFile, nowMs });
  assert.equal(snap.upcomingRenewals.length, 0);
  assert.equal(snap.monthlyTotals.length, 0);
});

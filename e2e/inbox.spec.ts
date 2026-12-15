import { expect, test } from '@playwright/test';
import { INBOX_KEY_PATH, sealInbox, type InboxKeyFile } from '../src/lib/inbox';
import { device, FakeGitHub } from './helpers';

test('meals Claude puts in the inbox show up after a sync, once', async ({ browser }) => {
  const gh = new FakeGitHub();
  const outside: string[] = [];
  const ctx = await browser.newContext();
  const phone = await device(ctx, gh, outside);
  await phone.clock.setFixedTime(new Date('2026-12-16T20:00:00+08:00'));
  await phone.goto('./');

  await phone.getByRole('button', { name: 'Settings' }).click();
  await phone.getByLabel(/GitHub token/).fill('test-token');
  await phone.getByRole('button', { name: 'Continue' }).click();
  await phone.getByPlaceholder('Passphrase', { exact: true }).fill('a long test passphrase');
  await phone.getByPlaceholder('Same passphrase again').fill('a long test passphrase');
  await phone.getByRole('button', { name: 'Create lock and sync' }).click();
  await expect(phone.getByTestId('sync-pill')).toHaveText('Synced', { timeout: 30_000 });

  // The first sync published the inbox key; Claude encrypts with its public half.
  const keyFile = JSON.parse(gh.readAll()[INBOX_KEY_PATH]) as InboxKeyFile;
  const path = 'inbox/20261216T040000Z-test.enc';
  const text = '#meal v1\ntime: 2026-12-16 12:15\nmeal: lunch\nref: 2026-12-16-lunch\nitems: tomato and egg over rice\nkcal: 620';
  gh.putFile(path, await sealInbox(keyFile.publicJwk, { v: 1, sentAt: Date.parse('2026-12-16T04:30:00Z'), text }, path));
  expect(gh.readAll()[path]).not.toContain('tomato');

  await phone.getByRole('button', { name: 'Sync now' }).click();
  await expect(phone.getByRole('status')).toContainText('From Claude: added 1 meal', { timeout: 30_000 });
  await expect.poll(() => Object.keys(gh.readAll()).includes(path)).toBe(false);

  await phone.getByRole('button', { name: 'Log' }).click();
  await expect(phone.getByText('tomato and egg over rice')).toHaveCount(1);

  // Syncing again doesn't add it twice.
  await phone.getByRole('button', { name: 'Settings' }).click();
  await phone.getByRole('button', { name: 'Sync now' }).click();
  await expect(phone.getByTestId('sync-pill')).toHaveText('Synced', { timeout: 30_000 });
  await phone.getByRole('button', { name: 'Log' }).click();
  await expect(phone.getByText('tomato and egg over rice')).toHaveCount(1);
  expect(outside).toEqual([]);
});

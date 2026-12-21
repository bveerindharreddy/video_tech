import { test, expect } from '@playwright/test';

test('forgot password, share buttons and replay sharing are reachable from the studio', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const email = `share-${Date.now()}@example.test`;
  await page.goto('/');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('Account email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('Ask your administrator for a password reset link');
  await page.getByRole('button', { name: 'Back to sign in' }).click();

  await page.goto('/#reset=not-a-real-token-but-long-enough-000');
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('New password').fill('A different password 123!');
  await page.getByRole('button', { name: 'Save password and sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('invalid, used or expired');

  await page.goto('/');
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByLabel('Your name').fill('Share host');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('A strong password for tests!');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('button', { name: 'Create event', exact: true }).click();
  await page.getByLabel('Event title').fill('Share test');
  await page.getByLabel('Host name', { exact: true }).fill('Share host');
  await page.getByRole('button', { name: 'Create event & connect devices' }).click();
  const viewer = await page.getByLabel('Viewer link').inputValue();
  await expect(page.locator('.broadcast-card a', { hasText: 'WhatsApp' })).toHaveAttribute('href', new RegExp(encodeURIComponent(viewer).replace(/[.?*+()]/g, '\\$&')));

  await page.getByRole('button', { name: 'Guests', exact: true }).click();
  await page.getByLabel('Guest name').fill('Asha');
  await page.getByLabel('Email or phone (optional)').fill('+91 98765 43210');
  await page.getByRole('button', { name: 'Add guest' }).click();
  const row = page.locator('.workspace-row', { hasText: 'Asha' });
  await expect(row.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/919876543210\?text=.*rsvp\.html/);
  await expect(row.getByRole('link', { name: 'SMS' })).toHaveAttribute('href', /^sms:\+919876543210\?&body=/);

  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  const share = page.getByLabel('Let guests watch the replay after the event ends');
  await expect(share).not.toBeChecked();
  await share.check();
  await expect(page.getByRole('status')).toContainText('will see the replay');
  await page.reload();
  await page.getByRole('button', { name: /Share test/ }).click();
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect(page.getByLabel('Let guests watch the replay after the event ends')).toBeChecked();
  expect(errors).toEqual([]);
});

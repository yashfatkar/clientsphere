import { expect, test } from '@playwright/test';

test('a rep turns a lead into a won deal, and marketing cannot see the amount', async ({ page }) => {
  const id = Date.now();
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Good to see you, Riya' })).toBeVisible();

  await page.getByRole('link', { name: 'Leads', exact: true }).click();
  await page.getByRole('button', { name: 'Add lead' }).click();
  const box = page.getByRole('dialog');
  await box.getByLabel('Name', { exact: true }).fill(`Test Person ${id}`);
  await box.getByLabel('Email').fill(`p${id}@test.example`);
  await box.getByLabel('Company').fill(`Test Co ${id}`);
  await box.getByRole('button', { name: 'Add lead' }).click();
  await expect(page.getByRole('heading', { name: `Test Person ${id}` })).toBeVisible();

  await page.getByRole('button', { name: 'Suggest next steps' }).click();
  await page.getByRole('button', { name: 'Approve and do it' }).click();
  await expect(page.getByText('Task created')).toBeVisible();

  await page.getByRole('button', { name: 'Convert to deal' }).click();
  await box.getByLabel('Amount').fill('50000');
  await box.getByLabel('Expected closing date').fill('2030-01-15');
  await box.getByRole('button', { name: 'Convert to deal' }).click();
  await expect(page.getByText('₹50,000')).toBeVisible();
  await page.getByRole('group', { name: 'Stage' }).getByRole('button', { name: 'Won' }).click();
  await expect(page.getByRole('button', { name: 'Won' })).toHaveAttribute('aria-pressed', 'true');
  const url = page.url();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Marketing' }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible();
  await page.goto(url);
  await expect(page.getByText('Hidden')).toBeVisible();
});

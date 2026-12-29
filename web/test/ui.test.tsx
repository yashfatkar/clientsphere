import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { Form } from '@/components/ui';
import { api, ApiError, rupees } from '@/lib/api';
import { leadSchema, newLeadFields } from '@/lib/schemas';

afterEach(() => vi.unstubAllGlobals());
const show = (onSave: (v: any) => Promise<unknown>) => render(<QueryClientProvider client={new QueryClient()}><Form action="Add lead" schema={leadSchema} fields={newLeadFields} initial={{ source: 'website' }} onSave={onSave} /></QueryClientProvider>);

test('the form explains mistakes and does not send them', async () => {
  const save = vi.fn();
  show(save);
  await userEvent.click(screen.getByRole('button', { name: 'Add lead' }));
  expect(screen.getByText('Enter a name.')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
test('the form sends clean values and shows a server problem', async () => {
  const save = vi.fn().mockRejectedValue(new ApiError(409, 'DUPLICATE_LEAD', 'A lead with this email already exists.'));
  show(save);
  await userEvent.type(screen.getByLabelText('Name'), ' Asha ');
  await userEvent.type(screen.getByLabelText('Email'), 'a@b.example');
  await userEvent.click(screen.getByRole('button', { name: 'Add lead' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('already exists'));
  expect(save.mock.calls[0][0]).toMatchObject({ name: 'Asha', email: 'a@b.example', consent: false });
});
test('an ended session is renewed once, even for calls made together', async () => {
  let renewed = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/auth/refresh')) { await new Promise((r) => setTimeout(r, 10)); renewed++; return new Response('{}'); }
    return renewed ? new Response('{"ok":true}') : new Response('{}', { status: 401 });
  });
  expect(await Promise.all([api('/a'), api('/b')])).toEqual([{ ok: true }, { ok: true }]);
  expect(renewed).toBe(1);
});
test('money uses Indian commas and hidden amounts say so', () => {
  expect(rupees(1234567)).toBe('₹12,34,567');
  expect(rupees(null)).toBe('Hidden');
});

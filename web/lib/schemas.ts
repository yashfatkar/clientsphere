import { z } from 'zod';
import type { FormField } from '@/components/ui';
import { words } from './api';

const name = z.string().trim().min(1, 'Enter a name.').max(200);
const optional = z.string().trim().max(200);
const phone = z.string().trim().refine((v) => !v || /^\d{8,15}$/.test(v.replace(/\D/g, '')), 'Enter a phone number with 8 to 15 digits.');
const email = z.string().trim().pipe(z.email('Enter a valid email address.'));
export const sources = ['website', 'referral', 'event', 'advert', 'cold_call', 'other'];
const pick = (values: string[]) => values.map((v) => ({ value: v, label: words(v) }));

export const leadSchema = z.object({ name, email, phone, company: optional, job_title: optional, source: z.enum(['website', 'referral', 'event', 'advert', 'cold_call', 'import', 'other']), consent: z.boolean() });
const leadFields: FormField[] = [
  { name: 'name', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'phone', label: 'Phone', type: 'tel' }, { name: 'company', label: 'Company' }, { name: 'job_title', label: 'Job title' },
  { name: 'source', label: 'How did they find us?', type: 'select', options: pick(sources) }, { name: 'consent', label: 'They agreed to be contacted', type: 'checkbox' },
];
export const newLeadFields = leadFields;
export const editLeadSchema = leadSchema.omit({ email: true }).extend({ status: z.enum(['new', 'contacted', 'qualified', 'unqualified']) });
export const editLeadFields: FormField[] = [...leadFields.filter((f) => f.name !== 'email').map((f) => (f.name === 'source' ? { ...f, options: pick([...sources, 'import']) } : f)), { name: 'status', label: 'Status', type: 'select', options: pick(['new', 'contacted', 'qualified', 'unqualified']) }];

export const companySchema = z.object({ name, domain: optional, industry: optional, city: optional });
export const companyFields: FormField[] = [{ name: 'name', label: 'Company name' }, { name: 'domain', label: 'Website' }, { name: 'industry', label: 'Industry' }, { name: 'city', label: 'City' }];
export const contactSchema = z.object({ name, email: z.union([z.literal('').transform(() => null), email]), phone, consent: z.boolean() });
export const contactFields: FormField[] = [{ name: 'name', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'phone', label: 'Phone', type: 'tel' }, { name: 'consent', label: 'They agreed to be contacted', type: 'checkbox' }];
const amount = z.number('Enter the amount.').min(0, 'The amount cannot be negative.');
const date = z.iso.date('Choose a date.');
export const dealSchema = z.object({ name, amount, closeDate: date, companyId: z.string().transform((v) => v || null) });
export const editDealSchema = z.object({ name, amount, close_date: date });
export const convertSchema = z.object({ dealName: name, amount, closeDate: date });

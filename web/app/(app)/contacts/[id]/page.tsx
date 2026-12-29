'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { z } from 'zod';
import { DeleteButton, Timeline } from '@/components/timeline';
import { Facts, FormButton, Heading, Problem, Tag, Waiting } from '@/components/ui';
import { api } from '@/lib/api';
import { contactFields, contactSchema } from '@/lib/schemas';

export default function Contact() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: c, error } = useQuery<any>({ queryKey: ['contact', id], queryFn: () => api(`/contacts/${id}`) });
  const { data: all } = useQuery<{ data: any[] }>({ queryKey: ['companies-pick'], queryFn: () => api('/companies?pageSize=100') });
  if (error) return <Problem error={error} />;
  if (!c) return <Waiting />;
  return (
    <>
      <Heading title={c.name}>{c.canEdit && <>
        <FormButton key={c.version} label="Edit" title="Edit contact" look="plain" action="Save changes" schema={contactSchema} fields={contactFields} initial={c} onSave={(v) => api(`/contacts/${id}`, 'PATCH', { ...v, version: c.version })} />
        <DeleteButton path={`/contacts/${id}`} what="contact" done={() => router.push('/contacts')} /></>}</Heading>
      <div className="grid items-start gap-6 lg:grid-cols-[2fr_3fr]"><div className="grid content-start gap-6">
        <section className="panel"><h2 className="mb-3">Details</h2><Facts rows={[['Email', c.email], ['Phone', c.phone], ['May we contact?', c.consent ? 'Yes' : 'No']]} /></section>
        <section className="panel"><div className="mb-3 flex items-center justify-between"><h2>Companies</h2>{c.canEdit && <FormButton label="Link company" look="plain" action="Link company" schema={z.object({ companyId: z.uuid('Choose a company.'), title: z.string() })} onSave={(v) => api(`/contacts/${id}/companies/${v.companyId}`, 'PUT', { title: v.title })}
          fields={[{ name: 'companyId', label: 'Company', type: 'select', options: [{ value: '', label: 'Choose a company' }, ...(all?.data ?? []).map((x) => ({ value: x.id, label: x.name }))] }, { name: 'title', label: 'Their role there' }]} />}</div>
          {c.companies.length ? <ul className="grid gap-2">{c.companies.map((x: any) => <li key={x.id}><Link className="link" href={`/companies/${x.id}`}>{x.name}</Link>{x.title && `, ${x.title}`}</li>)}</ul> : <p>Not linked to a company yet.</p>}</section>
        <section className="panel"><h2 className="mb-3">Deals</h2>{c.deals.length ? <ul className="grid gap-2">{c.deals.map((d: any) => <li key={d.id}><Link className="link" href={`/deals/${d.id}`}>{d.name}</Link> <Tag>{d.stage}</Tag></li>)}</ul> : <p>No deals you can see.</p>}</section>
      </div><Timeline type="contact" id={id} /></div>
    </>
  );
}

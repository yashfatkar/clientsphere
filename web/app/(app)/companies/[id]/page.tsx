'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { DeleteButton, Timeline } from '@/components/timeline';
import { Facts, FormButton, Heading, Problem, Tag, Waiting } from '@/components/ui';
import { api } from '@/lib/api';
import { companyFields, companySchema } from '@/lib/schemas';

export default function Company() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: c, error } = useQuery<any>({ queryKey: ['company', id], queryFn: () => api(`/companies/${id}`) });
  if (error) return <Problem error={error} />;
  if (!c) return <Waiting />;
  return (
    <>
      <Heading title={c.name}>{c.canEdit && <>
        <FormButton key={c.version} label="Edit" title="Edit company" look="plain" action="Save changes" schema={companySchema} fields={companyFields} initial={c} onSave={(v) => api(`/companies/${id}`, 'PATCH', { ...v, version: c.version })} />
        <DeleteButton path={`/companies/${id}`} what="company" done={() => router.push('/companies')} /></>}</Heading>
      <div className="grid items-start gap-6 lg:grid-cols-[2fr_3fr]"><div className="grid content-start gap-6">
        <section className="panel"><h2 className="mb-3">Details</h2><Facts rows={[['Industry', c.industry], ['City', c.city], ['Website', c.domain]]} /></section>
        <section className="panel"><h2 className="mb-3">People</h2>{c.contacts.length ? <ul className="grid gap-2">{c.contacts.map((p: any) => <li key={p.id}><Link className="link" href={`/contacts/${p.id}`}>{p.name}</Link>{p.title && `, ${p.title}`}</li>)}</ul> : <p>Nobody linked yet. Open a contact to link them here.</p>}</section>
        <section className="panel"><h2 className="mb-3">Deals</h2>{c.deals.length ? <ul className="grid gap-2">{c.deals.map((d: any) => <li key={d.id}><Link className="link" href={`/deals/${d.id}`}>{d.name}</Link> <Tag>{d.stage}</Tag></li>)}</ul> : <p>No deals you can see.</p>}</section>
      </div><Timeline type="company" id={id} /></div>
    </>
  );
}

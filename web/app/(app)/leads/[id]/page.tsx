'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { DeleteButton, FollowUp, ShareButton, Timeline } from '@/components/timeline';
import { Facts, FormButton, Heading, Problem, Tag, useCan, Waiting } from '@/components/ui';
import { api, words } from '@/lib/api';
import { convertSchema, editLeadFields, editLeadSchema } from '@/lib/schemas';

export default function Lead() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter(), can = useCan();
  const { data: l, error } = useQuery<any>({ queryKey: ['lead', id], queryFn: () => api(`/leads/${id}`) });
  if (error) return <Problem error={error} />;
  if (!l) return <Waiting />;
  const active = l.canEdit && l.status !== 'converted';
  return (
    <>
      <Heading title={l.name} note={[l.job_title, l.company].filter(Boolean).join(', ')}>
        {active && can('deal.write') && <FormButton label="Convert to deal" action="Convert to deal" schema={convertSchema} initial={{ dealName: l.company ?? l.name }} onSave={(v) => api(`/leads/${id}/convert`, 'POST', v)} done={(r) => router.push(`/deals/${r.opportunityId}`)}
          fields={[{ name: 'dealName', label: 'Deal name' }, { name: 'amount', label: 'Amount (₹)', type: 'number' }, { name: 'closeDate', label: 'Expected closing date', type: 'date' }]} />}
        {active && <FormButton key={l.version} label="Edit" title="Edit lead" look="plain" action="Save changes" schema={editLeadSchema} fields={editLeadFields} initial={l} onSave={(v) => { if (v.phone.includes('•')) delete v.phone; return api(`/leads/${id}`, 'PATCH', { ...v, version: l.version }); }} />}
        {l.canEdit && <ShareButton path={`/leads/${id}/shares`} label="Share" body="Who may see this lead?" />}
        {active && <DeleteButton path={`/leads/${id}`} what="lead" done={() => router.push('/leads')} />}
      </Heading>
      {l.converted_opportunity_id && <p className="mb-4">This lead became a deal. <Link className="link" href={`/deals/${l.converted_opportunity_id}`}>Open the deal</Link></p>}
      <div className="grid items-start gap-6 lg:grid-cols-[2fr_3fr]">
        <div className="grid content-start gap-6">
          <section className="panel"><h2 className="mb-3">Details</h2><Facts rows={[['Status', <Tag key="s">{l.status}</Tag>], ['Email', l.email], ['Phone', l.phone], ['Source', words(l.source)], ['Owner', l.owner], ['May we contact?', l.consent ? 'Yes' : 'No']]} /></section>
          <section className="panel"><h2>Score: {l.score} of 100</h2>{l.score_factors.length ? <ul className="mt-3">{l.score_factors.map((f: any) => <li key={f.label} className="flex justify-between border-t border-line py-2 first:border-0"><span>{f.label}</span><b className="text-teal">+{f.points}</b></li>)}</ul> : <p className="mt-2">Not scored yet. Saving the lead again will score it.</p>}</section>
          {active && <FollowUp type="lead" id={id} />}
        </div>
        <Timeline type="lead" id={id} />
      </div>
    </>
  );
}

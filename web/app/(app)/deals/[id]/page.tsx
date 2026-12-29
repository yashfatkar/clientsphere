'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMove, usePipelines } from '@/components/move';
import { DeleteButton, FollowUp, ShareButton, Timeline } from '@/components/timeline';
import { Facts, FormButton, Heading, Problem, Waiting } from '@/components/ui';
import { api, rupees, showDate, showTime } from '@/lib/api';
import { editDealSchema } from '@/lib/schemas';

export default function DealPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: d, error } = useQuery<any>({ queryKey: ['deal', id], queryFn: () => api(`/opportunities/${id}`) });
  const pipelines = usePipelines();
  const mover = useMove();
  if (error) return <Problem error={error} />;
  if (!d || !pipelines.data) return <Waiting />;
  const stages = pipelines.data.data.find((p) => p.id === d.pipeline_id)?.stages ?? [];
  return (
    <>
      <Heading title={d.name} note={<span className="font-head text-xl font-bold text-ink">{rupees(d.amount)}</span>}>{d.canEdit && <>
        {!d.closed_at && <FormButton key={d.version} label="Edit" title="Edit deal" look="plain" action="Save changes" schema={editDealSchema} initial={d} onSave={(v) => api(`/opportunities/${id}`, 'PATCH', { ...v, version: d.version })}
          fields={[{ name: 'name', label: 'Deal name' }, { name: 'amount', label: 'Amount (₹)', type: 'number' }, { name: 'close_date', label: 'Expected closing date', type: 'date' }]} />}
        <ShareButton path={`/opportunities/${id}/team`} label="Add to team" body="Who should work on this deal with you?" /><ShareButton path={`/opportunities/${id}/shares`} label="Share" body="Who may see this deal?" />
        <DeleteButton path={`/opportunities/${id}`} what="deal" done={() => router.push('/pipeline')} /></>}</Heading>
      <Problem error={mover.error} />
      <div role="group" aria-label="Stage" className="my-4 flex flex-wrap gap-1">{stages.map((s) => <button key={s.id} disabled={!d.canEdit} aria-pressed={s.id === d.stage_id} onClick={() => mover.move(d, s)} className="flex-1 whitespace-nowrap bg-[#dfe2f1] px-4 py-2 font-semibold text-ink first:rounded-l-md last:rounded-r-md enabled:hover:bg-marigold-soft aria-pressed:bg-marigold">{s.name}</button>)}</div>
      {mover.dialog}
      <div className="grid items-start gap-6 lg:grid-cols-[2fr_3fr]"><div className="grid content-start gap-6">
        <section className="panel"><h2 className="mb-3">Details</h2><Facts rows={[['Company', d.company_id && <Link className="link" href={`/companies/${d.company_id}`}>{d.company}</Link>], ['Contact', d.contact_id && <Link className="link" href={`/contacts/${d.contact_id}`}>{d.contact}</Link>], ['Closing date', showDate(d.close_date)], ['Owner', d.owner], ['Team', d.team.map((t: any) => t.name).join(', ')], ...(d.lost_reason ? [['Lost because', d.lost_reason] as [string, string]] : [])]} /></section>
        {!d.closed_at && d.canEdit && <FollowUp type="opportunity" id={id} />}
        <section className="panel"><h2 className="mb-3">Stage history</h2><ol className="grid gap-2">{d.history.map((h: any) => <li key={h.id}><b className="text-ink">{h.to}</b><span className="block text-sm text-quiet">{showTime(h.at)}{h.by && ` by ${h.by}`}</span></li>)}</ol></section>
      </div><Timeline type="opportunity" id={id} /></div>
    </>
  );
}

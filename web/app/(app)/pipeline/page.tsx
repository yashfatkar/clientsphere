'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMove, usePipelines, type Deal } from '@/components/move';
import { FormButton, Heading, Problem, useCan, Waiting } from '@/components/ui';
import { api, rupees, showDate } from '@/lib/api';
import { dealSchema } from '@/lib/schemas';

export default function Pipeline() {
  const router = useRouter(), can = useCan(), edit = can('deal.write');
  const pipelines = usePipelines();
  const [pick, setPick] = useState('');
  const [over, setOver] = useState('');
  const deals = useQuery<{ data: Deal[]; total: number }>({ queryKey: ['board'], queryFn: () => api('/opportunities?pageSize=100') });
  const { data: companies } = useQuery<{ data: any[] }>({ queryKey: ['companies-pick'], queryFn: () => api('/companies?pageSize=100') });
  const { move, dialog, error } = useMove();
  const problem = pipelines.error ?? deals.error;
  if (problem) return <Problem error={problem} />;
  if (!pipelines.data || !deals.data) return <Waiting />;
  const pipeline = pipelines.data.data.find((p) => p.id === pick) ?? pipelines.data.data[0];
  return (
    <>
      <Heading title="Pipeline" note={edit ? 'Drag a deal to its new stage, or use the menu on the card.' : 'You can look at deals but not change them.'}>
        {pipelines.data.data.length > 1 && <select aria-label="Pipeline" className="field w-auto" value={pipeline.id} onChange={(e) => setPick(e.target.value)}>{pipelines.data.data.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        {edit && <FormButton label="Add deal" action="Add deal" schema={dealSchema} onSave={(v) => api('/opportunities', 'POST', { ...v, pipelineId: pipeline.id })} done={(d) => router.push(`/deals/${d.id}`)}
          fields={[{ name: 'name', label: 'Deal name' }, { name: 'amount', label: 'Amount (₹)', type: 'number' }, { name: 'closeDate', label: 'Expected closing date', type: 'date' }, { name: 'companyId', label: 'Company', type: 'select', options: [{ value: '', label: 'No company' }, ...(companies?.data ?? []).map((c) => ({ value: c.id, label: c.name }))] }]} />}
      </Heading>
      <Problem error={error} />
      {deals.data.total > 100 && <p className="mb-3">Showing the first 100 of {deals.data.total} deals by closing date.</p>}
      <div className="mt-3 grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-4">{pipeline.stages.map((s) => {
        const cards = deals.data!.data.filter((d) => d.stage_id === s.id);
        return (
          <section key={s.id} aria-label={s.name} onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={() => setOver('')}
            onDrop={(e) => { e.preventDefault(); setOver(''); const d = deals.data!.data.find((x) => x.id === e.dataTransfer.getData('text/plain')); if (d) move(d, s); }}
            className={`min-h-72 rounded-lg border-t-4 p-3 ${s.kind === 'won' ? 'border-teal' : s.kind === 'lost' ? 'border-brick' : 'border-marigold'} ${over === s.id ? 'bg-marigold-soft' : 'bg-[#e2e5f2]'}`}>
            <h2 className="text-lg">{s.name}</h2><p className="mb-3 text-sm">{cards.length} {cards.length === 1 ? 'deal' : 'deals'}{!cards.some((d) => d.amount === null) && `, ${rupees(cards.reduce((t, d) => t + d.amount!, 0))}`}</p>
            <ul className="grid gap-2">{cards.map((d) => <li key={d.id} draggable={edit} onDragStart={(e) => e.dataTransfer.setData('text/plain', d.id)} className={`rounded-md bg-white p-3 ${edit ? 'cursor-grab' : ''}`}>
              <Link className="link" href={`/deals/${d.id}`}>{d.name}</Link><p>{d.company}</p><p className="mt-1 font-head text-lg font-bold text-ink">{rupees(d.amount)}</p><p className="text-sm text-quiet">{d.kind === 'open' ? `Closes ${showDate(d.close_date)}. ` : ''}{d.owner}</p>
              {edit && <select aria-label={`Move ${d.name}`} value={s.id} onChange={(e) => move(d, pipeline.stages.find((x) => x.id === e.target.value)!)} className="mt-2 w-full rounded border border-line px-2 py-1 text-sm">{pipeline.stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
            </li>)}</ul>
          </section>);
      })}</div>
      {dialog}
    </>
  );
}

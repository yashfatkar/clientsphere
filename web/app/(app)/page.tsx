'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Heading, Problem, useMe, Waiting } from '@/components/ui';
import { api, rupees } from '@/lib/api';

type Part = { weighted: number; bestCase: number; deals: number };
type Dashboard = {
  stages: { id: string; name: string; kind: string; deals: number; amount: number }[]; topLeads: { id: string; name: string; company: string | null; score: number }[];
  forecast: (Part & { byMonth: (Part & { month: string })[]; byOwner: (Part & { owner: string })[]; wonAmount: number; winRate: number | null; averageDaysToWin: number | null; salesPerDay: number | null; overdueDeals: number; assumptions: string[] }) | null;
};
const shades = ['#c9cbe8', '#8f93cc', '#4b4e9c'];
export default function DashboardPage() {
  const { data: me } = useMe();
  const router = useRouter();
  const allowed = me?.permissions.includes('report.read');
  useEffect(() => { if (me && !allowed) router.replace('/tasks'); }, [me, allowed, router]);
  const { data, error } = useQuery<Dashboard>({ queryKey: ['dashboard'], queryFn: () => api('/reports/dashboard'), enabled: Boolean(allowed) });
  if (error) return <Problem error={error} />;
  if (!data) return <Waiting />;
  const open = data.stages.filter((s) => s.kind === 'open');
  const total = open.reduce((s, x) => s + x.amount, 0);
  const f = data.forecast;
  const top = f ? Math.max(...f.byMonth.map((m) => m.bestCase), 1) : 1;
  return (
    <>
      <Heading title={`Good to see you, ${me!.name.split(' ')[0]}`} note={me!.role === 'rep' ? 'These numbers cover your own deals.' : me!.role === 'manager' ? 'These numbers cover your team.' : 'These numbers cover the whole company.'} />
      <section className="panel mb-6">
        <h2>{rupees(total)} in open deals</h2>
        {total > 0 && <div className="mt-4 flex h-16 gap-0.5 overflow-hidden rounded-md" aria-hidden="true">{open.map((s, i) => s.amount > 0 && <div key={s.id} style={{ flexGrow: s.amount, background: shades[i % shades.length] }} />)}</div>}
        <ul className="mt-4 grid gap-4 sm:grid-cols-3">{open.map((s, i) => <li key={s.id}><p className="flex items-center gap-2"><span className="size-3 rounded-sm" style={{ background: shades[i % shades.length] }} />{s.name}</p><p className="font-head text-xl font-bold text-ink">{rupees(s.amount)}</p><p className="text-sm text-quiet">{s.deals} {s.deals === 1 ? 'deal' : 'deals'}</p></li>)}</ul>
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-[3fr_2fr]">
        <section className="panel">
          <h2>Forecast for the next 3 months</h2>
          {!f ? <p className="mt-3">The forecast is not available right now. The totals above are still correct.</p> : <>
            <p className="mt-1">Expected {rupees(f.weighted)}. Best case {rupees(f.bestCase)}.</p>
            <div className="mt-4 grid gap-4">{f.byMonth.map((m) => <div key={m.month}>
              <p className="mb-1 flex flex-wrap justify-between gap-x-4"><span className="font-semibold text-ink">{new Date(`${m.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</span><span>{rupees(m.weighted)} of {rupees(m.bestCase)}</span></p>
              <div className="h-3 rounded-sm bg-mist" aria-hidden="true"><div className="h-3 rounded-sm bg-[#bfe3de]" style={{ width: `${(m.bestCase / top) * 100}%` }}><div className="h-3 rounded-sm bg-teal" style={{ width: `${m.bestCase ? (m.weighted / m.bestCase) * 100 : 0}%` }} /></div></div></div>)}</div>
            <p className="mt-3 text-sm text-quiet">Dark part: expected. Light part: best case.</p>
            {f.byOwner.length > 1 && <ul className="mt-4">{f.byOwner.map((o) => <li key={o.owner} className="flex justify-between border-t border-line py-2"><span>{o.owner}</span><span className="font-semibold text-ink">{rupees(o.weighted)}</span></li>)}</ul>}
            <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-line pt-4 sm:grid-cols-4">{([['Won so far', rupees(f.wonAmount)], ['Win rate', f.winRate === null ? 'Not yet' : `${Math.round(f.winRate * 100)}%`], ['Days to win', f.averageDaysToWin ?? 'Not yet'], ['Overdue deals', f.overdueDeals]] as const).map(([k, v]) => <div key={k}><dt className="text-sm text-quiet">{k}</dt><dd className="font-head text-lg font-bold text-ink">{v}</dd></div>)}</dl>
            <details className="mt-4"><summary className="font-semibold text-teal">How this is calculated</summary><ul className="mt-2 list-disc pl-5">{f.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></details></>}
        </section>
        <section className="panel"><h2>Call these leads first</h2>
          {data.topLeads.length === 0 ? <p className="mt-3">No open leads. <Link className="link" href="/leads">Add a lead</Link></p> :
            <ul className="mt-3">{data.topLeads.map((l) => <li key={l.id} className="flex items-center justify-between gap-3 border-t border-line py-3 first:border-0"><div><Link className="link" href={`/leads/${l.id}`}>{l.name}</Link><p className="text-sm">{l.company}</p></div><Score value={l.score} /></li>)}</ul>}
        </section>
      </div>
    </>
  );
}
const Score = ({ value }: { value: number }) => <span className="font-head text-xl font-bold text-ink" aria-label={`Score ${value} of 100`}>{value}</span>;

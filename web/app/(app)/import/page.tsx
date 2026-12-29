'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Button, Heading, Problem, Tag } from '@/components/ui';
import { api } from '@/lib/api';

export default function Import() {
  const cache = useQueryClient();
  const upload = useMutation({ mutationFn: async (file: File) => {
    if (file.size > 1_500_000) throw new Error('The file is larger than 1.5 MB. Split it into smaller files.');
    return api('/imports', 'POST', { filename: file.name, csv: await file.text() });
  } });
  const save = useMutation({ mutationFn: () => api(`/imports/${upload.data.id}/commit`, 'POST'), onSuccess: () => cache.invalidateQueries() });
  const job = upload.data, sum = job?.summary;
  return (
    <>
      <Heading title="Import leads" note="Choose a CSV file, check the preview, then save. Nothing is saved before you confirm." />
      <section className="panel mb-6"><label htmlFor="file" className="mb-2 block font-semibold text-ink">CSV file</label>
        <input id="file" type="file" accept=".csv,text/csv" className="block w-full max-w-md rounded-md border border-dashed border-[#a9afca] p-4" onChange={(e) => { const f = e.target.files?.[0]; if (f) { save.reset(); upload.mutate(f); } }} />
        <p className="mt-2 text-sm text-quiet">Needs the columns name and email. Phone, company, job title, source and consent are optional.</p>
        {upload.isPending && <p role="status" className="mt-3">Checking the file…</p>}<div className="mt-3"><Problem error={upload.error} /></div></section>
      {job && <section>
        <h2 className="mb-2">{sum.ready} of {sum.total} rows are ready</h2>
        <p className="mb-4">{sum.duplicate} duplicate, {sum.invalid} with mistakes. These rows are left out.{job.alreadyUploaded && ' You uploaded this same file before.'}</p>
        <Problem error={save.error} />
        {save.data || job.status === 'committed' ? <p role="status" className="mb-4 rounded-md bg-teal-soft px-3 py-2 font-semibold text-teal">{(save.data ?? sum).created} leads saved. <Link className="underline" href="/leads">See the leads</Link></p>
          : sum.ready > 0 && <Button className="mb-4" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : `Save ${sum.ready} leads`}</Button>}
        <div className="overflow-x-auto rounded-lg border border-line bg-white"><table className="w-full text-left"><thead><tr className="border-b border-line text-quiet">{['Line', 'Result', 'Name', 'Email', 'Score', 'Problem'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}</tr></thead>
          <tbody>{job.rows.slice(0, 100).map((r: any) => <tr key={r.line} className="border-b border-line last:border-0"><td className="px-4 py-2">{r.line}</td><td className="px-4 py-2"><Tag>{r.status}</Tag></td><td className="px-4 py-2 text-ink">{r.lead.name}</td><td className="px-4 py-2">{r.lead.email}</td><td className="px-4 py-2">{r.status === 'ready' ? r.score : ''}</td><td className="px-4 py-2">{r.errors.join('. ')}</td></tr>)}</tbody></table></div>
        {job.rows.length > 100 && <p className="mt-2">Showing the first 100 rows.</p>}
      </section>}
    </>
  );
}

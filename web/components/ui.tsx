'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { z } from 'zod';
import { api, ApiError, words } from '@/lib/api';

export type Me = { id: string; name: string; role: string; orgName: string; permissions: string[]; aiEnabled: boolean };
export const useMe = () => useQuery<Me>({ queryKey: ['me'], queryFn: () => api('/me'), staleTime: 60_000, retry: false });
export const useCan = () => { const { data } = useMe(); return (p: string) => Boolean(data?.permissions.includes(p)); };

export function Button({ look = 'main', className = '', ...props }: ComponentProps<'button'> & { look?: 'main' | 'plain' | 'danger' }) {
  const looks = { main: 'bg-teal text-white hover:bg-[#075552]', plain: 'border border-[#a9afca] bg-white text-ink hover:bg-mist', danger: 'border border-brick bg-white text-brick hover:bg-brick-soft' };
  return <button type="button" {...props} className={`rounded-md px-4 py-2 font-semibold disabled:opacity-50 ${looks[look]} ${className}`} />;
}
export function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  return <p role="alert" className="rounded-md bg-brick-soft px-3 py-2 text-brick">{e.message}{e.status >= 500 && e.requestId && <span className="block text-sm">Request ID: {e.requestId}</span>}</p>;
}
export const Waiting = () => <p role="status" className="py-6 text-quiet">Loading…</p>;
const tones: Record<string, string> = {
  won: 'good', qualified: 'good', converted: 'good', done: 'good', ready: 'good', committed: 'good', completed: 'good',
  new: 'warm', contacted: 'warm', queued: 'warm', preview: 'warm', duplicate: 'warm', overdue: 'bad', lost: 'bad', unqualified: 'bad', failed: 'bad', invalid: 'bad',
};
export function Tag({ children }: { children: string }) {
  const tone = tones[children.toLowerCase()];
  return <span className={`inline-block rounded px-2 py-0.5 text-sm font-semibold ${tone === 'good' ? 'bg-teal-soft text-teal' : tone === 'warm' ? 'bg-marigold-soft text-[#7a4d00]' : tone === 'bad' ? 'bg-brick-soft text-brick' : 'bg-mist text-ink'}`}>{words(children)}</span>;
}
export function Heading({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return <header className="mb-6 flex flex-wrap items-end justify-between gap-4"><div><h1>{title}</h1>{note && <p className="mt-1 max-w-prose">{note}</p>}</div><div className="flex flex-wrap gap-2">{children}</div></header>;
}
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-6 gap-y-2">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-quiet">{k}</dt><dd className="break-words font-medium text-ink">{v || <span className="font-normal text-quiet">Not given</span>}</dd></div>)}</dl>;
}

export function Dialog({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (open && !d?.open) d?.showModal(); if (!open && d?.open) d.close(); }, [open]);
  return <dialog ref={ref} onClose={onClose} aria-label={title} className="m-auto w-[min(34rem,94vw)] rounded-lg p-6 text-body backdrop:bg-ink/50">{open && <><h2 className="mb-4">{title}</h2>{children}</>}</dialog>;
}

export type FormField = { name: string; label: string; type?: 'text' | 'email' | 'tel' | 'number' | 'date' | 'datetime-local' | 'textarea' | 'select' | 'checkbox' | 'password'; options?: { value: string; label: string }[]; hint?: string };
/** One form for the whole app: checks with a Zod schema first, then shows the server's own field errors. */
export function Form({ fields, schema, initial = {}, action, onSave, onCancel }: {
  fields: FormField[]; schema: z.ZodType<any, any>; initial?: Record<string, any>; action: string; onSave: (values: any) => Promise<unknown>; onCancel?: () => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({ mutationFn: onSave, onError: (e: ApiError) => setErrors(Object.fromEntries((e.details ?? []).map((d) => [d.field, d.message]))) });
  return (
    <form noValidate className="grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const raw = Object.fromEntries(fields.map((f) => [f.name, f.type === 'checkbox' ? data.has(f.name) : f.type === 'number' ? (data.get(f.name) === '' ? undefined : Number(data.get(f.name))) : data.get(f.name)]));
      const checked = schema.safeParse(raw);
      if (!checked.success) return setErrors(Object.fromEntries(checked.error.issues.map((i) => [String(i.path[0]), i.message])));
      setErrors({});
      save.mutate(checked.data);
    }}>
      {fields.map((f) => {
        const common = { id: `f-${f.name}`, name: f.name, 'aria-invalid': Boolean(errors[f.name]), 'aria-describedby': errors[f.name] || f.hint ? `h-${f.name}` : undefined };
        if (f.type === 'checkbox') return <label key={f.name} className="flex items-center gap-2 text-ink"><input type="checkbox" {...common} defaultChecked={initial[f.name]} className="size-5 accent-teal" />{f.label}</label>;
        return (
          <div key={f.name}>
            <label htmlFor={common.id} className="mb-1 block font-semibold text-ink">{f.label}</label>
            {f.type === 'textarea' ? <textarea {...common} rows={4} defaultValue={initial[f.name] ?? ''} className="field" />
              : f.type === 'select' ? <select {...common} defaultValue={initial[f.name] ?? ''} className="field">{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : <input {...common} type={f.type ?? 'text'} defaultValue={initial[f.name] ?? ''} autoComplete={f.type === 'password' ? 'current-password' : f.type === 'email' ? 'email' : 'off'} className="field" />}
            {(errors[f.name] || f.hint) && <p id={`h-${f.name}`} className={`mt-1 text-sm ${errors[f.name] ? 'text-brick' : 'text-quiet'}`}>{errors[f.name] ?? f.hint}</p>}
          </div>
        );
      })}
      <Problem error={save.error} />
      <div className="flex gap-2"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : action}</Button>{onCancel && <Button look="plain" onClick={onCancel}>Cancel</Button>}</div>
    </form>
  );
}
/** A button that opens a form in a dialog and refreshes the screen after saving. */
export function FormButton({ label, title = label, look, done, ...form }: { label: string; title?: string; look?: 'main' | 'plain'; done?: (result: any) => void } & Omit<ComponentProps<typeof Form>, 'onCancel'>) {
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();
  return <><Button look={look} onClick={() => setOpen(true)}>{label}</Button>
    <Dialog title={title} open={open} onClose={() => setOpen(false)}>
      <Form {...form} onCancel={() => setOpen(false)} onSave={async (v) => { const r = await form.onSave(v); setOpen(false); await cache.invalidateQueries(); done?.(r); }} />
    </Dialog></>;
}

export type Column<T> = { head: string; cell: (row: T) => ReactNode };
/** Table with search and pages. Both live in the address bar, so a filtered list can be shared or reloaded. */
export function List<T extends { id: string | number }>({ path, columns, empty, search = true, filter }: { path: string; columns: Column<T>[]; empty: string; search?: boolean; filter?: { name: string; label: string; options: string[] } }) {
  const params = useSearchParams(), router = useRouter(), here = usePathname();
  const q = params.get('q') ?? '', page = Number(params.get('page') ?? 1), chosen = filter ? params.get(filter.name) ?? '' : '';
  const go = (next: Record<string, string>) => { const p = new URLSearchParams(params); for (const [k, v] of Object.entries(next)) v ? p.set(k, v) : p.delete(k); router.replace(`${here}?${p}`, { scroll: false }); };
  const query = new URLSearchParams({ page: String(page), ...(q && { q }), ...(chosen && filter && { [filter.name]: chosen }) });
  const { data, error, isPending } = useQuery<{ data: T[]; total: number; pageSize: number }>({ queryKey: [path, query.toString()], queryFn: () => api(`${path}?${query}`), placeholderData: (old) => old });
  const pages = data ? Math.max(Math.ceil(data.total / data.pageSize), 1) : 1;
  return (
    <section>
      {(search || filter) && <form className="mb-4 flex flex-wrap items-center gap-3" onSubmit={(e) => { e.preventDefault(); go({ q: String(new FormData(e.currentTarget).get('q') ?? ''), page: '' }); }}>
        {search && <><input name="q" key={q} defaultValue={q} aria-label="Search" placeholder="Search" className="field max-w-xs" /><Button type="submit" look="plain">Search</Button></>}
        {filter && <select aria-label={filter.label} value={chosen} onChange={(e) => go({ [filter.name]: e.target.value, page: '' })} className="field w-auto"><option value="">{filter.label}: all</option>{filter.options.map((o) => <option key={o} value={o}>{words(o)}</option>)}</select>}
      </form>}
      <Problem error={error} />
      {isPending ? <Waiting /> : data && (data.data.length === 0 ? <p className="panel">{q || chosen ? 'Nothing matches. Clear the search to see everything.' : empty}</p> : <>
        <div className="overflow-x-auto rounded-lg border border-line bg-white"><table className="w-full text-left">
          <thead><tr className="border-b border-line">{columns.map((c) => <th key={c.head} className="whitespace-nowrap px-4 py-3 font-semibold text-quiet">{c.head}</th>)}</tr></thead>
          <tbody>{data.data.map((r) => <tr key={r.id} className="border-b border-line last:border-0 hover:bg-mist/60">{columns.map((c) => <td key={c.head} className="px-4 py-3 align-top">{c.cell(r)}</td>)}</tr>)}</tbody>
        </table></div>
        <nav aria-label="Pages" className="mt-3 flex items-center gap-3"><span>{data.total} in total, page {page} of {pages}</span>
          {pages > 1 && <><Button look="plain" disabled={page <= 1} onClick={() => go({ page: String(page - 1) })}>Previous</Button><Button look="plain" disabled={page >= pages} onClick={() => go({ page: String(page + 1) })}>Next</Button></>}</nav>
      </>)}
    </section>
  );
}

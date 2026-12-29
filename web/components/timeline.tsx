'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api, showTime, words } from '@/lib/api';
import { Button, FormButton, Problem, Tag, useMe, Waiting } from './ui';

type Kind = 'lead' | 'contact' | 'company' | 'opportunity';
export type Activity = { id: string; type: string; subject: string; body: string; dueAt: string | null; doneAt: string | null; owner: string | null; createdBy: string; createdAt: string; record?: string; leadId?: string; contactId?: string; companyId?: string; opportunityId?: string };
const activitySchema = z.object({ type: z.string(), subject: z.string().trim().min(1, 'Write a short title.'), body: z.string(), dueAt: z.string().transform((v) => (v ? new Date(v).toISOString() : null)) });

export function TaskDone({ task }: { task: Activity }) {
  const cache = useQueryClient();
  const mark = useMutation({ mutationFn: () => api(`/activities/${task.id}`, 'PATCH', { done: !task.doneAt }), onSuccess: () => cache.invalidateQueries() });
  return <><Button look="plain" disabled={mark.isPending} onClick={() => mark.mutate()}>{task.doneAt ? 'Mark not done' : 'Mark done'}</Button><Problem error={mark.error} /></>;
}
export function Timeline({ type, id }: { type: Kind; id: string }) {
  const { data, error } = useQuery<{ data: Activity[]; total: number }>({ queryKey: ['timeline', type, id], queryFn: () => api(`/activities?recordType=${type}&recordId=${id}&pageSize=50`) });
  return (
    <section className="panel">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2>Activity</h2>
        <FormButton label="Add activity" look="plain" action="Add activity" schema={activitySchema} initial={{ type: 'note' }} onSave={(v) => api('/activities', 'POST', { ...v, recordType: type, recordId: id })}
          fields={[{ name: 'type', label: 'Type', type: 'select', options: ['note', 'call', 'email', 'meeting', 'task'].map((v) => ({ value: v, label: words(v) })) }, { name: 'subject', label: 'Title' }, { name: 'body', label: 'Details', type: 'textarea' }, { name: 'dueAt', label: 'Date and time', type: 'datetime-local', hint: 'Needed for a task or a meeting.' }]} /></div>
      <Problem error={error} />
      {!data ? !error && <Waiting /> : data.data.length === 0 ? <p>No activity yet. Add the first call or note.</p> :
        <ol className="border-l-2 border-marigold">{data.data.map((a) => (
          <li key={a.id} className="relative pb-5 pl-5 last:pb-0 before:absolute before:-left-[7px] before:top-1.5 before:size-3 before:rounded-full before:bg-marigold">
            <p className="font-semibold text-ink">{words(a.type)}: {a.subject}</p>
            {a.body && <p className="mt-1 max-w-prose whitespace-pre-line">{a.body}</p>}
            <p className="mt-1 text-sm text-quiet">{showTime(a.createdAt)} by {a.createdBy === 'user' ? a.owner : words(a.createdBy)}{a.dueAt && `, due ${showTime(a.dueAt)}`}</p>
            <div className="mt-2 flex items-center gap-3">{a.type === 'task' && (a.doneAt ? <Tag>Done</Tag> : <TaskDone task={a} />)}{a.dueAt && <a className="link" href={`/api/v1/activities/${a.id}/calendar`}>Add to calendar</a>}</div>
          </li>))}</ol>}
    </section>
  );
}

type Plan = { id: string; state: string; plan: { reason: string; steps: { tool: string; subject: string; body?: string; dueInDays?: number }[] } };
export function FollowUp({ type, id }: { type: 'lead' | 'opportunity'; id: string }) {
  const { data: me } = useMe();
  const cache = useQueryClient();
  const make = useMutation<Plan>({ mutationFn: () => api('/assistant/plans', 'POST', { recordType: type, recordId: id }) });
  const decide = useMutation({ mutationFn: (approve: boolean) => api(`/assistant/plans/${make.data!.id}/decision`, 'POST', { approve }), onSuccess: () => cache.invalidateQueries() });
  if (!me?.aiEnabled || !me.permissions.includes('deal.write')) return null;
  return (
    <section className="panel">
      <h2>Follow-up helper</h2>
      <p className="mb-3 mt-1">It suggests the next steps. Nothing happens until you approve.</p>
      <Problem error={make.error ?? decide.error} />
      {make.data && !decide.data && <div className="mb-4">
        <p>{make.data.plan.reason}</p>
        <ul className="my-3 grid gap-2">{make.data.plan.steps.map((s) => <li key={s.tool} className="rounded-md bg-mist p-3"><p className="font-semibold text-ink">{s.tool === 'create_task' ? `Task due ${s.dueInDays === 0 ? 'today' : `in ${s.dueInDays} days`}` : 'Email'}: {s.subject}</p>{s.body && <p className="mt-1 whitespace-pre-line">{s.body}</p>}</li>)}</ul>
        <div className="flex gap-2"><Button disabled={decide.isPending} onClick={() => decide.mutate(true)}>Approve and do it</Button><Button look="plain" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Reject</Button></div>
      </div>}
      {decide.data && <p role="status" className="mb-3 font-semibold text-teal">{decide.data.state === 'completed' ? (decide.data.results ?? ['Already done']).join('. ') : 'Plan rejected. Nothing was changed.'}</p>}
      {(!make.data || decide.data) && <Button look="plain" disabled={make.isPending} onClick={() => { decide.reset(); make.mutate(); }}>{make.isPending ? 'Thinking…' : 'Suggest next steps'}</Button>}
    </section>
  );
}

export function ShareButton({ path, label, body }: { path: string; label: string; body: string }) {
  const { data } = useQuery<{ data: { id: string; name: string; role: string }[] }>({ queryKey: ['users'], queryFn: () => api('/users') });
  return <FormButton label={label} look="plain" action={label} schema={z.object({ userId: z.uuid('Choose a person.') })} onSave={(v) => api(path, 'POST', v)}
    fields={[{ name: 'userId', label: body, type: 'select', options: [{ value: '', label: 'Choose a person' }, ...(data?.data ?? []).map((u) => ({ value: u.id, label: `${u.name} (${u.role})` }))] }]} />;
}
export function DeleteButton({ path, what, done }: { path: string; what: string; done: () => void }) {
  const cache = useQueryClient();
  const remove = useMutation({ mutationFn: () => api(path, 'DELETE'), onSuccess: () => { done(); cache.invalidateQueries(); } });
  return <><Button look="danger" disabled={remove.isPending} onClick={() => confirm(`Delete this ${what}?`) && remove.mutate()}>Delete</Button><Problem error={remove.error} /></>;
}

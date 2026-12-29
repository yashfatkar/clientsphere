'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button, FormButton, Heading, List, Problem, Tag, Waiting } from '@/components/ui';
import { api, showTime, words } from '@/lib/api';

const triggers: Record<string, string> = { 'lead.created': 'a lead is added', 'lead.updated': 'a lead is changed', 'opportunity.stage_changed': 'a deal changes stage', 'opportunity.won': 'a deal is won' };
const ops: Record<string, string> = { eq: 'is', ne: 'is not', gte: 'is at least', lte: 'is at most', contains: 'contains' };
const sayAction = (a: any, people: any[]) => a.type === 'create_task' ? `create the task “${a.subject}”` : a.type === 'send_email' ? `send the email “${a.subject}”` : a.type === 'assign_owner' ? `give it to ${people.find((p) => p.id === a.userId)?.name ?? 'a person'}` : `set the lead to ${a.status}`;
const pick = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label: words(label) }));
const schema = z.object({ name: z.string().trim().min(1, 'Enter a name.'), trigger: z.string(), field: z.string(), op: z.string(), value: z.string().trim(), action: z.string(), subject: z.string().trim().min(1, 'Enter the task or email title.'), body: z.string().trim(), delayMinutes: z.number('Enter 0 for no delay.').int().min(0).max(43200) })
  .refine((r) => !r.field || r.value, { path: ['value'], message: 'Enter the value to compare with.' }).refine((r) => r.action !== 'send_email' || r.body, { path: ['body'], message: 'Write the email text.' })
  .transform((r) => ({ name: r.name, trigger: r.trigger, delayMinutes: r.delayMinutes, conditions: r.field ? [{ field: r.field, op: r.op, value: ['score', 'amount'].includes(r.field) ? Number(r.value) || 0 : r.value }] : [], action: r.action === 'send_email' ? { type: 'send_email', subject: r.subject, body: r.body } : { type: 'create_task', subject: r.subject, dueInDays: 1 } }));

export default function Automation() {
  const cache = useQueryClient();
  const { data, error } = useQuery<{ data: any[] }>({ queryKey: ['rules'], queryFn: () => api('/automation/rules') });
  const { data: people } = useQuery<{ data: any[] }>({ queryKey: ['users'], queryFn: () => api('/users') });
  const act = useMutation({ mutationFn: ({ path, method, body }: any) => api(path, method, body), onSuccess: () => cache.invalidateQueries() });
  return (
    <>
      <Heading title="Automation" note="Rules do small jobs for you. Emails go only to people who agreed to be contacted.">
        <FormButton label="Add rule" action="Add rule" schema={schema} initial={{ trigger: 'lead.created', op: 'gte', action: 'create_task', delayMinutes: 0 }} onSave={(v) => api('/automation/rules', 'POST', v)} fields={[
          { name: 'name', label: 'Rule name' }, { name: 'trigger', label: 'When', type: 'select', options: pick(triggers) },
          { name: 'field', label: 'Only if (optional)', type: 'select', options: [{ value: '', label: 'Always' }, ...['score', 'status', 'source', 'company', 'amount', 'stage'].map((v) => ({ value: v, label: words(v) }))] },
          { name: 'op', label: 'Compare', type: 'select', options: pick(ops) }, { name: 'value', label: 'Value' }, { name: 'action', label: 'Then', type: 'select', options: [{ value: 'create_task', label: 'Create a task' }, { value: 'send_email', label: 'Send an email (sandbox)' }] },
          { name: 'subject', label: 'Task or email title', hint: 'You can use {{name}} and {{company}}.' }, { name: 'body', label: 'Email text', type: 'textarea' }, { name: 'delayMinutes', label: 'Wait how many minutes?', type: 'number' }]} />
      </Heading>
      <Problem error={error ?? act.error} />
      {!data ? <Waiting /> : <ul className="mb-8 grid gap-3">{data.data.map((r) => <li key={r.id} className="panel flex flex-wrap items-center justify-between gap-4">
        <div><h2>{r.name}</h2><p className="mt-1 max-w-prose">When {triggers[r.trigger]}{r.conditions.map((c: any) => ` and ${c.field} ${ops[c.op]} ${c.value}`).join('')}, {sayAction(r.action, people?.data ?? [])}{r.delayMinutes > 0 && ` after ${r.delayMinutes} minutes`}.</p></div>
        <Button look="plain" onClick={() => act.mutate({ path: `/automation/rules/${r.id}`, method: 'PATCH', body: { enabled: !r.enabled } })}>{r.enabled ? 'Switch off' : 'Switch on'}</Button></li>)}</ul>}
      <h2 className="mb-3">History</h2>
      <List<any> path="/automation/runs" search={false} empty="No rule has run yet." columns={[{ head: 'Rule', cell: (r) => r.rule }, { head: 'Record', cell: (r) => r.record }, { head: 'Result', cell: (r) => <><Tag>{r.status}</Tag> {r.result?.replace(/^Skipped: /, '')}</> }, { head: 'Time', cell: (r) => showTime(r.runAt) },
        { head: 'Action', cell: (r) => r.status === 'failed' && <Button look="plain" onClick={() => act.mutate({ path: `/automation/runs/${r.id}/retry`, method: 'POST' })}>Try again</Button> }]} />
    </>
  );
}

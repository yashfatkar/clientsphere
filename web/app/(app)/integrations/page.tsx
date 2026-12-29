'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Heading, Problem, Waiting } from '@/components/ui';
import { api, showTime, words } from '@/lib/api';

export default function Integrations() {
  const cache = useQueryClient();
  const { data, error } = useQuery<any>({ queryKey: ['integrations'], queryFn: () => api('/integrations') });
  const test = useMutation({ mutationFn: (s: string) => api(`/integrations/${s}/test`, 'POST'), onSuccess: () => cache.invalidateQueries() });
  if (error) return <Problem error={error} />;
  if (!data) return <Waiting />;
  const box = (title: string, text: string, source?: string) => <section className="panel flex flex-col items-start justify-between gap-4"><div><h2>{title}</h2><p className="mt-1">{text}</p>{source && <p className="mt-2 break-all text-sm text-quiet">POST /api/v1/hooks/{data.orgSlug}/{source}</p>}</div>{source && <Button look="plain" disabled={test.isPending} onClick={() => test.mutate(source)}>Send a test event</Button>}</section>;
  return (
    <>
      <Heading title="Integrations" note="These are practice versions. No real email or phone call leaves the app." />
      <Problem error={test.error} />{test.data && <p role="status" className="mb-4 rounded-md bg-teal-soft px-3 py-2 font-semibold text-teal">{test.data.result}</p>}
      <div className="mb-6 grid gap-4 md:grid-cols-2">{box('Website form', 'New enquiries from a website become leads, scored and assigned.', 'lead-capture')}{box('Phone system', 'Incoming calls are matched by number and added to the timeline.', 'telephony')}{box('Email', 'Emails are stored below instead of being sent.')}{box('Calendar', 'Meetings and tasks have an “Add to calendar” link that opens in any calendar app.')}</div>
      <details className="panel mb-6"><summary className="font-semibold text-ink">Signing secret for outside systems</summary><p className="mt-2 break-all">{data.signingSecret}</p><p className="mt-2 text-sm">Keep it private. The README shows how to sign a request.</p></details>
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="panel"><h2 className="mb-3">Received events</h2>{data.events.length ? <ul>{data.events.map((e: any) => <li key={e.source + e.eventId} className="border-t border-line py-2 first:border-0"><b className="text-ink">{words(e.source)}</b>: {e.result}<span className="block text-sm text-quiet">{showTime(e.receivedAt)}</span></li>)}</ul> : <p>None yet. Send a test event.</p>}</section>
        <section className="panel"><h2 className="mb-3">Stored emails</h2>{data.emails.length ? <ul>{data.emails.map((e: any) => <li key={e.id} className="border-t border-line py-2 first:border-0"><b className="text-ink">{e.subject}</b> to {e.to}<span className="block text-sm text-quiet">{showTime(e.at)}</span></li>)}</ul> : <p>None yet. Emails from rules and approved plans appear here.</p>}</section>
      </div>
    </>
  );
}

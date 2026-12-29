'use client';
import Link from 'next/link';
import { TaskDone, type Activity } from '@/components/timeline';
import { Heading, List, Tag } from '@/components/ui';
import { showTime } from '@/lib/api';

const link = (t: Activity) => t.opportunityId ? `/deals/${t.opportunityId}` : t.leadId ? `/leads/${t.leadId}` : t.contactId ? `/contacts/${t.contactId}` : `/companies/${t.companyId}`;
export default function Tasks() {
  return <><Heading title="My tasks" note="The most urgent work comes first." />
    <List<Activity> path="/tasks" search={false} empty="All done. New tasks appear here when you or an automation adds them." columns={[
      { head: 'Task', cell: (t) => <span className="font-semibold text-ink">{t.subject}</span> }, { head: 'For', cell: (t) => <Link className="link" href={link(t)}>{t.record}</Link> },
      { head: 'Due', cell: (t) => <>{t.dueAt && showTime(t.dueAt)} {t.dueAt && new Date(t.dueAt) < new Date() && <Tag>Overdue</Tag>}</> }, { head: 'Action', cell: (t) => <TaskDone task={t} /> }]} /></>;
}

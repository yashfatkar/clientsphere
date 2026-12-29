'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormButton, Heading, List, Tag } from '@/components/ui';
import { api } from '@/lib/api';
import { leadSchema, newLeadFields } from '@/lib/schemas';

export default function Leads() {
  const router = useRouter();
  return (
    <>
      <Heading title="Leads" note="People who may buy. The best chances are at the top.">
        <FormButton label="Add lead" action="Add lead" schema={leadSchema} fields={newLeadFields} initial={{ source: 'website' }} onSave={(v) => api('/leads', 'POST', v)} done={(l) => router.push(`/leads/${l.id}`)} />
      </Heading>
      <List<any> path="/leads" empty="No leads yet. Add one, or import a CSV file." filter={{ name: 'status', label: 'Status', options: ['new', 'contacted', 'qualified', 'unqualified', 'converted'] }} columns={[
        { head: 'Name', cell: (l) => <Link className="link" href={`/leads/${l.id}`}>{l.name}</Link> }, { head: 'Company', cell: (l) => l.company }, { head: 'Score', cell: (l) => <b className="text-ink">{l.score}</b> },
        { head: 'Status', cell: (l) => <Tag>{l.status}</Tag> }, { head: 'Owner', cell: (l) => l.owner ?? 'Nobody' },
      ]} />
    </>
  );
}

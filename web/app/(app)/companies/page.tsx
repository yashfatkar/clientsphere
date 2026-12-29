'use client';
import Link from 'next/link';
import { FormButton, Heading, List, useCan } from '@/components/ui';
import { api } from '@/lib/api';
import { companyFields, companySchema } from '@/lib/schemas';

export default function Companies() {
  const can = useCan();
  return (
    <>
      <Heading title="Companies" note="One company can have many people, and one person can work with many companies.">{can('directory.write') && <FormButton label="Add company" action="Add company" schema={companySchema} fields={companyFields} onSave={(v) => api('/companies', 'POST', v)} />}</Heading>
      <List<any> path="/companies" empty="No companies yet. Add the first one." columns={[{ head: 'Name', cell: (c) => <Link className="link" href={`/companies/${c.id}`}>{c.name}</Link> }, { head: 'Industry', cell: (c) => c.industry }, { head: 'City', cell: (c) => c.city }, { head: 'People', cell: (c) => c.contacts }]} />
    </>
  );
}

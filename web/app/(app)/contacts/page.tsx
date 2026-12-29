'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Button, FormButton, Heading, List, Problem, useCan } from '@/components/ui';
import { api } from '@/lib/api';
import { contactFields, contactSchema } from '@/lib/schemas';

export default function Contacts() {
  const can = useCan(), edit = can('directory.write'), cache = useQueryClient();
  const { data: pairs } = useQuery<{ data: any[] }>({ queryKey: ['duplicates'], queryFn: () => api('/contacts/duplicates'), enabled: edit });
  const merge = useMutation({ mutationFn: (p: any) => api(`/contacts/${p.keepId}/merge`, 'POST', { otherId: p.otherId }), onSuccess: () => cache.invalidateQueries() });
  return (
    <>
      <Heading title="Contacts" note="People you already do business with.">{edit && <FormButton label="Add contact" action="Add contact" schema={contactSchema} fields={contactFields} onSave={(v) => api('/contacts', 'POST', v)} />}</Heading>
      {Boolean(pairs?.data.length) && <section className="mb-6 rounded-lg border border-marigold bg-marigold-soft p-5"><h2>Possible duplicates</h2><Problem error={merge.error} />
        <ul>{pairs!.data.map((p) => <li key={p.keepId + p.otherId} className="mt-3 flex flex-wrap items-center justify-between gap-3"><span><b className="text-ink">{p.keepName}</b> ({p.keepEmail ?? 'no email'}) and <b className="text-ink">{p.otherName}</b> ({p.otherEmail ?? 'no email'}). {p.reason}.</span>
          <Button look="plain" disabled={merge.isPending} onClick={() => confirm(`Merge ${p.otherName} into ${p.keepName}? This cannot be undone.`) && merge.mutate(p)}>Merge into {p.keepName}</Button></li>)}</ul></section>}
      <List<any> path="/contacts" empty="No contacts yet. Converting a lead adds one for you." columns={[{ head: 'Name', cell: (c) => <Link className="link" href={`/contacts/${c.id}`}>{c.name}</Link> }, { head: 'Companies', cell: (c) => c.companies }, { head: 'Email', cell: (c) => c.email }, { head: 'Phone', cell: (c) => c.phone }]} />
    </>
  );
}

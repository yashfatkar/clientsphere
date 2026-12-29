'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect, type ReactNode } from 'react';
import { Button, Problem, useMe, Waiting } from '@/components/ui';
import { api, words, type ApiError } from '@/lib/api';

const pages: [string, string, string?][] = [
  ['/', 'Dashboard', 'report.read'], ['/tasks', 'My tasks'], ['/leads', 'Leads', 'lead.read'], ['/pipeline', 'Pipeline', 'deal.read'], ['/contacts', 'Contacts'], ['/companies', 'Companies'],
  ['/assistant', 'Assistant'], ['/import', 'Import leads', 'lead.import'], ['/automation', 'Automation', 'automation.manage'], ['/integrations', 'Integrations', 'integration.manage'], ['/audit', 'Audit log', 'audit.read'],
];
export default function Shell({ children }: { children: ReactNode }) {
  const { data: me, error } = useMe();
  const here = usePathname(), router = useRouter(), cache = useQueryClient();
  const signedOut = (error as ApiError | null)?.status === 401;
  useEffect(() => { if (signedOut) router.replace('/login'); }, [signedOut, router]);
  if (!me) return <main className="p-8">{error && !signedOut ? <Problem error={error} /> : <Waiting />}</main>;
  return (
    <div className="min-h-screen md:grid md:grid-cols-[14rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only">Skip to content</a>
      <aside className="flex flex-col bg-ink text-[#d9dbf2] md:sticky md:top-0 md:h-screen">
        <div className="px-5 pb-3 pt-5"><p className="font-head text-xl font-bold text-white">ClientSphere</p><p className="text-sm">{me.orgName}</p></div>
        <nav aria-label="Main" className="flex overflow-x-auto px-2 pb-2 md:flex-1 md:flex-col md:overflow-y-auto">{pages.filter(([, , p]) => !p || me.permissions.includes(p)).map(([href, label]) => {
          const active = href === '/' ? here === '/' : here.startsWith(href) || (href === '/pipeline' && here.startsWith('/deals'));
          return <Link key={href} href={href} aria-current={active ? 'page' : undefined} className="whitespace-nowrap rounded-md px-3 py-2 hover:bg-white/10 aria-[current]:bg-marigold aria-[current]:font-semibold aria-[current]:text-ink">{label}</Link>;
        })}</nav>
        <div className="flex items-center justify-between gap-2 border-t border-white/15 px-5 py-3 md:block"><p className="font-semibold text-white">{me.name}<span className="block text-sm font-normal text-[#d9dbf2]">{words(me.role)}</span></p>
          <Button look="plain" className="md:mt-3" onClick={async () => { await api('/auth/logout', 'POST').catch(() => {}); router.replace('/login'); cache.clear(); }}>Sign out</Button></div>
      </aside>
      <main id="main" className="min-w-0 p-5 md:p-9"><Suspense fallback={<Waiting />}>{children}</Suspense></main>
    </div>
  );
}

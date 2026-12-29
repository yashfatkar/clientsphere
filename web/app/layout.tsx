import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/figtree';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = { title: 'ClientSphere', description: 'Leads, deals and follow-ups in one place' };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Providers>{children}</Providers></body></html>;
}

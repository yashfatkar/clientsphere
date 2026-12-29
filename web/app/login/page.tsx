'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { Form } from '@/components/ui';
import { api } from '@/lib/api';

const demo = [['Sales rep', 'rep'], ['Sales manager', 'manager'], ['Marketing', 'marketing'], ['Support', 'support'], ['Admin', 'admin']];
export default function Login() {
  const router = useRouter(), cache = useQueryClient();
  const [chosen, choose] = useState('rep');
  return (
    <main className="grid min-h-screen md:grid-cols-[1.1fr_1fr]">
      <section className="flex flex-col justify-between gap-10 bg-ink p-8 text-[#d9dbf2] md:p-14">
        <p className="font-head text-xl font-bold text-white">ClientSphere</p>
        <div><h1 className="max-w-[14ch] text-4xl text-white md:text-6xl">Know every customer. Miss no follow-up.</h1>
          <p className="mt-5 max-w-[45ch] text-lg">Leads, contacts, deals and tasks for the whole sales team, with a forecast you can explain.</p></div>
        <p className="text-sm">Demo version. All people and companies here are made up.</p>
      </section>
      <section className="flex flex-col justify-center gap-6 bg-white p-8 md:p-14">
        <h2 className="text-2xl">Sign in</h2>
        <div className="max-w-sm"><Form key={chosen} action="Sign in" schema={z.object({ email: z.email('Enter your email address.'), password: z.string().min(1, 'Enter your password.') })}
          initial={{ email: `${chosen}@demo.test`, password: 'Demo@12345' }} fields={[{ name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'Password', type: 'password' }]}
          onSave={async (v) => { await api('/auth/login', 'POST', v); cache.clear(); router.replace('/'); }} /></div>
        <div className="max-w-sm"><p className="mb-2">Try another role:</p><div className="flex flex-wrap gap-2">{demo.map(([label, id]) => <button key={id} aria-pressed={chosen === id} onClick={() => choose(id)} className="rounded border border-line px-3 py-1 text-ink aria-pressed:border-ink aria-pressed:bg-marigold-soft">{label}</button>)}</div></div>
      </section>
    </main>
  );
}

import { hashPassword } from './auth.js';
import { one, transaction } from './db.js';

export const DEMO_PASSWORD = 'Demo@12345';
const inDays = (n: number) => new Date(Date.now() + n * 86400_000);
const date = (n: number) => inDays(n).toISOString().slice(0, 10);

/** Made-up demo data. Runs once: it does nothing when any organisation exists. */
export async function seed() {
  const hash = await hashPassword(DEMO_PASSWORD);
  await transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(6060607)');
    if (await one(tx, 'SELECT 1 FROM orgs LIMIT 1')) return;
    const id = async (sql: string, params: unknown[]) => (await one(tx, `${sql} RETURNING id`, params)).id as string;

    const setup = async (slug: string, name: string) => {
      const org = await id('INSERT INTO orgs (slug, name) VALUES ($1,$2)', [slug, name]);
      const pipeline = await id(`INSERT INTO pipelines (org_id, name) VALUES ($1,'Sales pipeline')`, [org]);
      const stages: string[] = [];
      for (const [i, [n, p, k]] of ([['Discovery', 10, 'open'], ['Proposal', 40, 'open'], ['Negotiation', 70, 'open'], ['Won', 100, 'won'], ['Lost', 0, 'lost']] as const).entries())
        stages.push(await id('INSERT INTO stages (org_id, pipeline_id, name, position, probability, kind) VALUES ($1,$2,$3,$4,$5,$6)', [org, pipeline, n, i + 1, p, k]));
      return { org, pipeline, stages };
    };
    const { org, pipeline, stages } = await setup('orion', 'Orion Traders');
    const west = await id(`INSERT INTO teams (org_id, name) VALUES ($1,'West')`, [org]);
    const south = await id(`INSERT INTO teams (org_id, name) VALUES ($1,'South')`, [org]);
    const user = (o: string, team: string | null, name: string, mail: string, role: string) => id('INSERT INTO users (org_id, team_id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,$5,$6)', [o, team, name, `${mail}@demo.test`, hash, role]);
    await user(org, null, 'Anita Admin', 'admin', 'admin');
    await user(org, west, 'Manoj Manager', 'manager', 'manager');
    const riya = await user(org, west, 'Riya Rep', 'rep', 'rep');
    const sameer = await user(org, south, 'Sameer Rep', 'rep2', 'rep');
    await user(org, null, 'Maya Marketing', 'marketing', 'marketing');
    await user(org, null, 'Suresh Support', 'support', 'support');

    const companies: string[] = [];
    for (const [n, ind, city] of [['Sahyadri Foods', 'Food', 'Pune'], ['Deccan Motors', 'Automotive', 'Pune'], ['Kaveri Textiles', 'Textiles', 'Bengaluru'], ['Nilgiri Pharma', 'Healthcare', 'Chennai']])
      companies.push(await id('INSERT INTO companies (org_id, owner_id, name, industry, city) VALUES ($1,$2,$3,$4,$5)', [org, riya, n, ind, city]));
    const contacts: string[] = [];
    for (const [i, [n, title]] of [['Asha Patil', 'Purchase head'], ['Vikram Joshi', 'Director'], ['Lakshmi Rao', 'Owner'], ['Imran Sheikh', 'IT manager']].entries()) {
      const c = await id('INSERT INTO contacts (org_id, owner_id, name, email, phone, consent, created_at) VALUES ($1,$2,$3,$4,$5,$6, now() - interval \'30 days\')', [org, i < 2 ? riya : sameer, n, `${n.split(' ')[0].toLowerCase()}@example.com`, `+9198000000${10 + i}`, i !== 3]);
      contacts.push(c);
      await tx.query('INSERT INTO contact_companies (org_id, contact_id, company_id, title) VALUES ($1,$2,$3,$4)', [org, c, companies[i], title]);
    }
    await tx.query(`INSERT INTO contact_companies (org_id, contact_id, company_id, title) VALUES ($1,$2,$3,'Adviser')`, [org, contacts[1], companies[0]]);
    await tx.query(`INSERT INTO contacts (org_id, owner_id, name, email, phone, consent) VALUES ($1,$2,'A. Patil','asha.patil@example.com','+919800000010',true)`, [org, riya]);

    const deal = async (owner: string, c: number, name: string, amount: number, stage: number, age: number, close: number, closed?: number) => {
      const d = await id(`INSERT INTO opportunities (org_id, owner_id, company_id, contact_id, pipeline_id, stage_id, name, amount, close_date, created_at, closed_at, lost_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [org, owner, companies[c], contacts[c], pipeline, stages[stage], name, amount, date(close), inDays(-age), closed === undefined ? null : inDays(-closed), stage === 4 ? 'Chose a cheaper supplier' : null]);
      const path = stage === 4 ? [0, 1, 4] : Array.from({ length: stage + 1 }, (_, i) => i);
      for (const [i, s] of path.entries())
        await tx.query('INSERT INTO stage_history (org_id, opportunity_id, from_stage, to_stage, user_id, at) VALUES ($1,$2,$3,$4,$5,$6)', [org, d, i ? stages[path[i - 1]] : null, stages[s], owner, inDays(-age + i * 3)]);
      return d;
    };
    const cold = await deal(riya, 0, 'Cold storage upgrade', 850000, 1, 20, 18);
    const fleet = await deal(riya, 1, 'Fleet service contract', 1200000, 2, 35, 9);
    await deal(riya, 0, 'Packing line spares', 180000, 0, 5, 45);
    await deal(sameer, 2, 'Loom maintenance plan', 640000, 1, 14, 30);
    await deal(sameer, 3, 'Clean room fittings', 2100000, 0, 8, 70);
    await deal(riya, 1, 'Workshop tools', 420000, 3, 60, -20, 20);
    await deal(sameer, 2, 'Dye house pumps', 560000, 3, 75, -32, 32);
    await deal(riya, 0, 'Forklift rental', 300000, 4, 50, -15, 15);

    const lead = (owner: string, n: string, mail: string, co: string, job: string, source: string, status: string, consent: boolean, factors: [string, number][], phone: string) =>
      id('INSERT INTO leads (org_id, owner_id, name, email, phone, company, job_title, source, status, consent, score, score_factors) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [org, owner, n, mail, phone, co, job, source, status, consent, factors.reduce((s, f) => s + f[1], 0), JSON.stringify(factors.map(([label, points]) => ({ label, points })))]);
    const sender: [string, number] = ['Senior job title', 25], ref: [string, number] = ['Came from a referral', 25], work: [string, number] = ['Work email address', 15], co: [string, number] = ['Company name known', 15], ph: [string, number] = ['Phone number given', 10], ok: [string, number] = ['Agreed to be contacted', 10];
    const neha = await lead(riya, 'Neha Kulkarni', 'neha@godavari-steel.example', 'Godavari Steel', 'Director', 'referral', 'new', true, [ref, sender, work, co, ph, ok], '+919811111101');
    await lead(riya, 'Rahul More', 'rahul@panchganga.example', 'Panchganga Dairy', 'Plant manager', 'website', 'contacted', true, [['Came from the website', 15], ['Manager job title', 15], work, co, ph, ok], '+919811111102');
    await lead(sameer, 'Divya Nair', 'divya@malabar.example', 'Malabar Spices', 'Founder', 'event', 'qualified', true, [['Met at an event', 20], sender, work, co, ph, ok], '+919811111103');
    await lead(sameer, 'Tom Dsouza', 'tom.dsouza@gmail.com', 'Dsouza Stores', 'Buyer', 'cold_call', 'new', false, [['Came from a cold call', 5], co, ph], '+919811111104');

    const act = (owner: string, type: string, subject: string, body: string, col: string, rec: string, due: number | null, ago: number) =>
      tx.query(`INSERT INTO activities (org_id, owner_id, type, subject, body, due_at, ${col}, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [org, owner, type, subject, body, due === null ? null : inDays(due), rec, inDays(-ago)]);
    await act(riya, 'call', 'Discussed delivery dates', 'Asha wants the cold room running before the mango season. She asked for a two-year warranty.', 'opportunity_id', cold, null, 4);
    await act(riya, 'note', 'Budget approved', 'Vikram confirmed the board approved the fleet budget. Final price is still open.', 'opportunity_id', fleet, null, 2);
    await act(riya, 'task', 'Send revised price to Deccan Motors', '', 'opportunity_id', fleet, 1, 2);
    await act(riya, 'task', 'Call Neha Kulkarni', '', 'lead_id', neha, -1, 3);

    const rule = (name: string, trigger: string, conditions: unknown, action: unknown, delay = 0) => tx.query('INSERT INTO automation_rules (org_id, name, trigger, conditions, action, delay_minutes) VALUES ($1,$2,$3,$4,$5,$6)', [org, name, trigger, JSON.stringify(conditions), JSON.stringify(action), delay]);
    await rule('Call strong new leads', 'lead.created', [{ field: 'score', op: 'gte', value: 60 }], { type: 'create_task', subject: 'Call {{name}} today', dueInDays: 1 });
    await rule('Thank the customer after a win', 'opportunity.won', [], { type: 'send_email', subject: 'Thank you for choosing us', body: 'Hello,\n\nThank you for your order. We will call you this week to plan the start.\n\nOrion Traders' });

    // A second, separate customer of the app: used to show that data never mixes.
    const other = await setup('zenith', 'Zenith Supplies');
    const zara = await user(other.org, null, 'Zara Admin', 'zenith', 'admin');
    await tx.query(`INSERT INTO leads (org_id, owner_id, name, email, company, source, score) VALUES ($1,$2,'Secret Zenith lead','secret@zenith.example','Hidden Co','website',50)`, [other.org, zara]);
  });
}

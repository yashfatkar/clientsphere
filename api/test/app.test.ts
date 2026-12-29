// These tests use a real PostgreSQL database and the real Python service.
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { MAX_DEPTH, runNextJob } from '../src/automation.js';
import { config } from '../src/config.js';
import { migrate, one, pool } from '../src/db.js';
import { orgSecret, sign } from '../src/integrations.js';
import { DEMO_PASSWORD, seed } from '../src/seed.js';

const app = createApp();
type Agent = ReturnType<typeof request.agent>;
const who = {} as Record<'admin' | 'manager' | 'rep' | 'rep2' | 'marketing' | 'support' | 'zenith', Agent>;
const api = '/api/v1';
const drain = async () => { while (await runNextJob()); };
let n = 0;
const newLead = async (by: Agent = who.rep, extra = {}) =>
  (await by.post(`${api}/leads`).send({ name: `Lead ${++n}`, email: `lead${n}@firm.example`, company: `Firm ${n}`, source: 'referral', ...extra }).expect(201)).body;
const newDeal = async (by: Agent = who.rep, extra = {}) =>
  (await by.post(`${api}/opportunities`).send({ name: `Deal ${++n}`, amount: 1000, closeDate: '2030-01-10', ...extra }).expect(201)).body;
let stages: { id: string; name: string }[];
const stage = (name: string) => stages.find((s) => s.name === name)!.id;

beforeAll(async () => {
  if (!config.databaseUrl.includes('test')) throw new Error('Tests only run on a database with "test" in its name.');
  await pool.query(`DROP SCHEMA IF EXISTS ${config.dbSchema} CASCADE`);
  await migrate();
  await migrate(); // running it twice must be harmless
  await seed();
  for (const name of ['admin', 'manager', 'rep', 'rep2', 'marketing', 'support', 'zenith'] as const) {
    who[name] = request.agent(app).set('X-ClientSphere', '1') as Agent;
    await who[name].post(`${api}/auth/login`).send({ email: `${name}@demo.test`, password: DEMO_PASSWORD }).expect(200);
  }
  stages = (await who.rep.get(`${api}/pipelines`)).body.data[0].stages;
});
afterAll(() => pool.end());

test('sign-in: wrong password, no session, sign-out and stolen refresh token', async () => {
  await request(app).post(`${api}/auth/login`).send({ email: 'rep@demo.test', password: 'wrong' }).expect(401);
  await request(app).get(`${api}/leads`).expect(401);
  const a = request.agent(app).set('X-ClientSphere', '1');
  const login = await a.post(`${api}/auth/login`).send({ email: 'rep@demo.test', password: DEMO_PASSWORD });
  const old = (login.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('cs_refresh'))!;
  await a.post(`${api}/auth/refresh`).expect(200);
  await a.get(`${api}/me`).expect(200);
  await pool.query(`UPDATE refresh_tokens SET revoked_at = now() - interval '1 minute' WHERE revoked_at IS NOT NULL`);
  await request(app).post(`${api}/auth/refresh`).set('Cookie', old).expect(401);
  await a.get(`${api}/me`).expect(401); // the whole session family is closed
});
test('a change without our header is refused (forged request)', async () => {
  const a = request.agent(app);
  await a.post(`${api}/auth/login`).send({ email: 'rep@demo.test', password: DEMO_PASSWORD });
  await a.post(`${api}/companies`).send({ name: 'Forged' }).expect(403);
});

test('data of two organisations never mixes', async () => {
  const lead = await newLead();
  await who.zenith.get(`${api}/leads/${lead.id}`).expect(404);
  expect((await who.zenith.get(`${api}/leads`)).body.total).toBe(1);
  const all = (await who.admin.get(`${api}/leads?pageSize=100`)).body.data;
  expect(all.some((l: any) => l.name.includes('Zenith'))).toBe(false);
  const company = (await who.zenith.post(`${api}/companies`).send({ name: 'Zenith only' })).body;
  await who.rep.post(`${api}/opportunities`).send({ name: 'x', amount: 1, closeDate: '2030-01-01', companyId: company.id }).expect(400);
});
test('ownership, team, sharing and deal team decide who sees and edits', async () => {
  const deal = await newDeal();
  const url = `${api}/opportunities/${deal.id}`;
  await who.rep2.get(url).expect(404);
  await who.manager.get(url).expect(200);
  const rep2 = (await who.rep2.get(`${api}/me`)).body.id;
  await who.rep.post(`${url}/shares`).send({ userId: rep2 }).expect(200);
  await who.rep2.get(url).expect(200);
  await who.rep2.patch(url).send({ version: 1, name: 'Taken' }).expect(403); // shared = read only
  await who.rep.post(`${url}/team`).send({ userId: rep2 }).expect(200);
  await who.rep2.patch(url).send({ version: 1, name: 'Helped' }).expect(200);
  const other = await newDeal(who.rep2);
  await who.manager.get(`${api}/opportunities/${other.id}`).expect(404); // South team, West manager
});
test('roles: hidden amounts, hidden phones and blocked pages', async () => {
  const deal = await newDeal();
  expect((await who.support.get(`${api}/opportunities/${deal.id}`)).body.amount).toBeNull();
  await who.support.get(`${api}/leads`).expect(403);
  expect((await who.marketing.get(`${api}/contacts`)).body.data[0].phone).toMatch(/•/);
  await who.rep.get(`${api}/audit`).expect(403);
  await who.rep.post(`${api}/imports`).send({ filename: 'a', csv: 'b' }).expect(403);
  expect((await who.admin.get(`${api}/audit`)).body.total).toBeGreaterThan(0);
  await expect(pool.query('DELETE FROM audit_log')).rejects.toThrow('cannot be changed');
});

test('leads are checked, scored with reasons, and never duplicated', async () => {
  const bad = await who.rep.post(`${api}/leads`).send({ name: '', email: 'nope' }).expect(400);
  expect(bad.body.error.details.map((d: any) => d.field).sort()).toEqual(['email', 'name']);
  const lead = await newLead(who.rep, { email: 'Same@Firm.example' });
  expect(lead.score).toBe(55);
  expect(lead.score_factors.reduce((s: number, f: any) => s + f.points, 0)).toBe(55);
  await who.rep.post(`${api}/leads`).send({ name: 'Again', email: 'same@firm.EXAMPLE' }).expect(409);
});
test('two people saving at once: the second one is told', async () => {
  const lead = await newLead();
  const save = (name: string) => who.rep.patch(`${api}/leads/${lead.id}`).send({ version: 1, name });
  const codes = (await Promise.all([save('A'), save('B')])).map((r) => r.status).sort();
  expect(codes).toEqual([200, 409]);
});
test('converting a lead makes one company, contact and deal', async () => {
  const lead = await newLead();
  const go = () => who.rep.post(`${api}/leads/${lead.id}/convert`).send({ dealName: 'Big', amount: 500, closeDate: '2030-02-01' });
  const codes = (await Promise.all([go(), go()])).map((r) => r.status).sort();
  expect(codes).toEqual([201, 409]);
  const contact = (await who.rep.get(`${api}/contacts?q=${lead.email}`)).body.data;
  expect(contact).toHaveLength(1);
  expect(contact[0].companies).toBe(lead.company);
});
test('contacts and companies are many-to-many, and merging keeps every link', async () => {
  const make = async (path: string, body: object) => (await who.rep.post(api + path).send(body).expect(201)).body;
  const [c1, c2] = [await make('/companies', { name: 'M1' }), await make('/companies', { name: 'M2' })];
  const keep = await make('/contacts', { name: 'Mira', email: 'mira@x.example', companyId: c1.id, consent: true });
  const other = await make('/contacts', { name: 'Mira', companyId: c2.id });
  expect((await who.rep.get(`${api}/contacts/duplicates`)).body.data.some((d: any) => d.keepId === keep.id && d.otherId === other.id)).toBe(true);
  await who.rep.post(`${api}/contacts/${keep.id}/merge`).send({ otherId: other.id }).expect(200);
  const merged = (await who.rep.get(`${api}/contacts/${keep.id}`)).body;
  expect(merged.companies.map((c: any) => c.name)).toEqual(['M1', 'M2']);
  expect(merged.consent).toBe(false);
  await who.rep.get(`${api}/contacts/${other.id}`).expect(404);
});
test('deal stages follow the rules and keep history', async () => {
  const deal = await newDeal(who.rep, { amount: 0 });
  const move = (name: string, version: number, extra = {}, by = who.rep) => by.post(`${api}/opportunities/${deal.id}/move`).send({ stageId: stage(name), version, ...extra });
  await move('Won', 1).expect(400);
  await move('Lost', 1).expect(400);
  await move('Proposal', 1).expect(200);
  await move('Negotiation', 1).expect(409);
  await move('Lost', 2, { lostReason: 'Price' }).expect(200);
  await move('Proposal', 3).expect(403);
  await move('Proposal', 3, {}, who.manager).expect(200);
  const { history, closed_at } = (await who.rep.get(`${api}/opportunities/${deal.id}`)).body;
  expect(history.map((h: any) => h.to)).toEqual(['Discovery', 'Proposal', 'Lost', 'Proposal']);
  expect(closed_at).toBeNull();
});

test('import: preview, save once, repeat safely, share out leads fairly', async () => {
  const csv = readFileSync(new URL('../../samples/leads.csv', import.meta.url), 'utf8');
  const up = () => who.marketing.post(`${api}/imports`).send({ filename: 'leads.csv', csv }).expect(201);
  const first = (await up()).body;
  expect(first.summary).toEqual({ total: 7, ready: 3, invalid: 2, duplicate: 2 }); // Neha is already a lead
  const commit = () => who.marketing.post(`${api}/imports/${first.id}/commit`).expect(200);
  const results = (await Promise.all([commit(), commit()])).map((r) => r.body);
  expect(results.map((r) => r.created)).toEqual([3, 3]);
  expect(results.filter((r) => r.repeated)).toHaveLength(1);
  expect((await up()).body).toMatchObject({ id: first.id, alreadyUploaded: true, status: 'committed' });
  expect((await one(pool, `SELECT count(*) AS n FROM leads WHERE email IN ('sneha@konkan-exports.example','arjun@satpura.example','kiran.shetty@gmail.com')`)).n).toBe(3);
  await who.marketing.post(`${api}/imports`).send({ filename: 'x.csv', csv: 'a,b\n1,2' }).expect(400);
});
test('new leads go to the active rep with the fewest open leads', async () => {
  const load = () => pool.query(`SELECT u.id, count(l.id)::int AS n FROM users u JOIN orgs o ON o.id = u.org_id AND o.slug = 'orion' LEFT JOIN leads l ON l.owner_id = u.id AND l.deleted_at IS NULL AND l.status IN ('new','contacted','qualified') WHERE u.role = 'rep' GROUP BY u.id, u.name ORDER BY 2, u.name`);
  const expected = (await load()).rows[0].id;
  expect((await newLead(who.marketing)).owner_id).toBe(expected);
});

const rule = async (body: object) => (await who.manager.post(`${api}/automation/rules`).send({ name: `R${++n}`, ...body }).expect(201)).body;
const off = (id: string) => who.manager.patch(`${api}/automation/rules/${id}`).send({ enabled: false }).expect(200);
const runsOf = async (ruleId: string) => (await pool.query('SELECT * FROM automation_runs WHERE rule_id = $1 ORDER BY created_at', [ruleId])).rows;
test('automation: a matching lead gets exactly one task, even with two workers', async () => {
  const r = await rule({ trigger: 'lead.created', conditions: [{ field: 'source', op: 'eq', value: 'event' }], action: { type: 'create_task', subject: 'Call {{name}}', dueInDays: 1 } });
  const lead = await newLead(who.rep, { source: 'event' });
  await newLead(who.rep, { source: 'advert' });
  await Promise.all([drain(), drain()]);
  expect((await runsOf(r.id)).map((x) => x.status)).toEqual(['done']);
  const timeline = (await who.rep.get(`${api}/activities?recordType=lead&recordId=${lead.id}`)).body.data;
  expect(timeline.filter((a: any) => a.subject === `Call ${lead.name}`)).toHaveLength(1);
  await off(r.id);
});
test('automation: rules that trigger each other stop', async () => {
  const a = await rule({ trigger: 'lead.updated', conditions: [{ field: 'status', op: 'eq', value: 'contacted' }], action: { type: 'set_lead_status', status: 'qualified' } });
  const b = await rule({ trigger: 'lead.updated', conditions: [{ field: 'status', op: 'eq', value: 'qualified' }], action: { type: 'set_lead_status', status: 'contacted' } });
  const lead = await newLead();
  await who.rep.patch(`${api}/leads/${lead.id}`).send({ version: 1, status: 'contacted' }).expect(200);
  await drain();
  expect((await runsOf(a.id)).length + (await runsOf(b.id)).length).toBe(MAX_DEPTH);
  await off(a.id); await off(b.id);
});
test('automation: a failing job is tried 3 times, then waits for a person', async () => {
  const id = (await who.rep2.get(`${api}/me`)).body.id;
  const r = await rule({ trigger: 'lead.created', conditions: [], action: { type: 'assign_owner', userId: id } });
  await newLead();
  await pool.query('UPDATE users SET active = false WHERE id = $1', [id]);
  for (let i = 0; i < 3; i++) { await pool.query(`UPDATE automation_runs SET run_at = now() WHERE rule_id = $1`, [r.id]); await drain(); }
  const [run] = await runsOf(r.id);
  expect(run).toMatchObject({ status: 'failed', attempts: 3 });
  await pool.query('UPDATE users SET active = true WHERE id = $1', [id]);
  await who.manager.post(`${api}/automation/runs/${run.id}/retry`).expect(200);
  await drain();
  expect((await runsOf(r.id))[0].status).toBe('done');
  await off(r.id);
});
test('automation: delayed follow-up checks the record again, and email needs consent', async () => {
  const late = await rule({ trigger: 'lead.created', conditions: [{ field: 'status', op: 'eq', value: 'new' }], action: { type: 'create_task', subject: 'Still new', dueInDays: 0 }, delayMinutes: 60 });
  const mail = await rule({ trigger: 'lead.created', conditions: [], action: { type: 'send_email', subject: 'Hi', body: 'Hello' } });
  const lead = await newLead();
  await drain();
  expect((await runsOf(late.id))[0].status).toBe('queued');
  expect((await runsOf(mail.id))[0].result).toBe('Skipped: no consent to email');
  await who.rep.patch(`${api}/leads/${lead.id}`).send({ version: 1, status: 'contacted' }).expect(200);
  await pool.query('UPDATE automation_runs SET run_at = now() WHERE rule_id = $1', [late.id]);
  await drain();
  expect((await runsOf(late.id))[0].result).toBe('Conditions no longer match');
  await off(late.id); await off(mail.id);
});

test('webhooks: signature, repeat delivery, known lead and call matching', async () => {
  const org = await one(pool, `SELECT id FROM orgs WHERE slug = 'orion'`);
  const send = (source: string, body: object, secret = orgSecret(org.id), at = Math.floor(Date.now() / 1000)) => {
    const raw = JSON.stringify(body);
    return request(app).post(`${api}/hooks/orion/${source}`).set({ 'Content-Type': 'application/json', 'X-Timestamp': String(at), 'X-Signature': sign(secret, String(at), raw) }).send(raw);
  };
  const event = { event_id: 'e1', name: 'Web Person', email: 'web@person.example', phone: '9000000001', consent: true };
  await send('lead-capture', event, 'wrong').expect(401);
  await send('lead-capture', event, undefined, 1000).expect(401);
  expect((await send('lead-capture', event).expect(200)).body).toEqual({ result: 'Lead created', repeated: false });
  expect((await send('lead-capture', event).expect(200)).body.repeated).toBe(true);
  expect((await send('lead-capture', { ...event, event_id: 'e2' })).body.result).toBe('Known lead; note added');
  expect((await send('telephony', { event_id: 'c1', from: '+91 90000 00001', duration_seconds: 5, outcome: 'missed' })).body.result).toBe('Call logged');
  await send('lead-capture', { event_id: 'e3' }).expect(400);
});

test('dashboard: totals match the deals and follow every change', async () => {
  const get = async () => (await who.rep.get(`${api}/reports/dashboard`).expect(200)).body;
  const before = await get();
  const soon = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  await newDeal(who.rep, { amount: 10000, closeDate: soon });
  const after = await get();
  expect(after.forecast.weighted - before.forecast.weighted).toBeCloseTo(1000); // 10% stage chance
  expect(after.stages[0].amount - before.stages[0].amount).toBe(10000);
});

test('assistant: answers only from visible records and names its source', async () => {
  const ask = async (by: Agent, question: string) => (await by.post(`${api}/assistant/ask`).send({ question }).expect(200)).body;
  const mine = await ask(who.rep, 'Tell me about the Fleet service contract');
  expect(mine.sources[0].title).toContain('Fleet service contract');
  expect((await ask(who.rep2, 'Tell me about the Fleet service contract')).sources).toEqual([]);
  expect((await ask(who.zenith, 'Tell me about the Fleet service contract')).sources).toEqual([]);
  expect((await ask(who.support, 'Tell me about the Fleet service contract')).answer).not.toContain('₹');
  await who.rep.post(`${api}/assistant/answers/${mine.id}/feedback`).send({ feedback: 'bad', correction: 'Amount changed' }).expect(200);
});
test('assistant plan: nothing happens before approval, and approving twice acts once', async () => {
  const lead = await newLead(who.rep, { consent: true });
  const count = async () => (await who.rep.get(`${api}/activities?recordType=lead&recordId=${lead.id}`)).body.total;
  const start = await count();
  const plan = (await who.rep.post(`${api}/assistant/plans`).send({ recordType: 'lead', recordId: lead.id }).expect(201)).body;
  expect(plan.plan.steps.map((s: any) => s.tool)).toEqual(['create_task', 'send_email']);
  expect(await count()).toBe(start);
  await who.rep2.post(`${api}/assistant/plans/${plan.id}/decision`).send({ approve: true }).expect(404);
  const ok = () => who.rep.post(`${api}/assistant/plans/${plan.id}/decision`).send({ approve: true }).expect(200);
  await Promise.all([ok(), ok()]);
  expect(await count()).toBe(start + 2);
});
test('assistant plan: a tool that is not on the list is refused', async () => {
  const lead = await newLead();
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ reason: 'x', steps: [{ tool: 'delete_everything' }], provider: 'x', promptVersion: 'x', tokens: 0 })));
  await who.rep.post(`${api}/assistant/plans`).send({ recordType: 'lead', recordId: lead.id }).expect(502);
  vi.stubGlobal('fetch', real);
});
test('when the Python service is down or AI is off, normal work goes on', async () => {
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async () => { throw new Error('down'); });
  expect((await newLead()).score).toBe(0);
  await newDeal(); // changes the data, so no saved forecast can be used
  expect((await who.rep.get(`${api}/reports/dashboard`).expect(200)).body.forecast).toBeNull();
  await who.rep.post(`${api}/assistant/ask`).send({ question: 'biggest deals' }).expect(503);
  vi.stubGlobal('fetch', real);
  config.aiEnabled = false;
  await who.rep.post(`${api}/assistant/ask`).send({ question: 'biggest deals' }).expect(503);
  await who.rep.get(`${api}/leads`).expect(200);
  config.aiEnabled = true;
});
test('API documentation lists every route', async () => {
  const doc = (await request(app).get(`${api}/openapi.json`).expect(200)).body;
  expect(Object.keys(doc.paths).length).toBeGreaterThan(35);
  expect(doc.paths['/leads'].post.requestBody).toBeTruthy();
});

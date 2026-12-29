import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { can, hidesAmounts, loadOwned, scope, type User } from './access.js';
import { activityScope } from './activities.js';
import { audit } from './audit.js';
import { config } from './config.js';
import { many, one, pool, transaction } from './db.js';
import { sendSandboxEmail } from './email.js';
import { AppError, conflict, notFound, route } from './http.js';
import { askPython } from './intelligence.js';
import { forecast } from './reports.js';

export const assistantRoutes = Router();
assistantRoutes.use('/assistant', (_req, _res, next) => {
  if (!config.aiEnabled) throw new AppError(503, 'AI_OFF', 'The assistant is switched off. Everything else still works.');
  next();
}, rateLimit({ windowMs: 60_000, limit: config.test ? 1000 : 20, keyGenerator: (req) => (req as Request).user.id, legacyHeaders: false,
  handler: () => { throw new AppError(429, 'TOO_MANY_QUESTIONS', 'Too many questions. Wait one minute.'); } }));

type Doc = { id: string; title: string; text: string; url: string };
const money = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

/**
 * Collects only what this person may already see. It is read fresh for every question, so deleted
 * records and removed access disappear at once. Phone numbers and emails are never included.
 */
export async function collectDocs(user: User, requestId: string): Promise<Doc[]> {
  const docs: Doc[] = [];
  const p1: unknown[] = [], p2: unknown[] = [], p3: unknown[] = [];
  const amounts = !hidesAmounts(user);
  const deals = await many(pool, `SELECT o.id, o.name, o.amount, o.close_date, s.name AS stage, s.kind, c.name AS company, u.name AS owner FROM opportunities o JOIN stages s ON s.id = o.stage_id
    LEFT JOIN companies c ON c.id = o.company_id JOIN users u ON u.id = o.owner_id WHERE ${scope(user, 'opportunity', 'o', p1)} ORDER BY o.updated_at DESC LIMIT 200`, p1);
  const leads = await many(pool, `SELECT l.id, l.name, l.company, l.job_title, l.status, l.score, l.source, u.name AS owner FROM leads l LEFT JOIN users u ON u.id = l.owner_id
    WHERE ${scope(user, 'lead', 'l', p2)} ORDER BY l.score DESC LIMIT 200`, p2);
  const open = deals.filter((d) => d.kind === 'open');
  const line = (d: any) => `${d.name}${amounts ? ` ${money(d.amount)}` : ''}, ${d.stage}, closes ${d.close_date}`;
  const list = (rows: string[]) => (rows.length ? rows.map((r) => `- ${r}`).join('\n') : 'None.');
  docs.push({ id: 'summary:closing', title: 'Open deals by closing date', url: '/pipeline', text: list([...open].sort((a, b) => (a.close_date < b.close_date ? -1 : 1)).slice(0, 5).map(line)) });
  if (amounts) docs.push({ id: 'summary:biggest', title: 'Biggest open deals by amount', url: '/pipeline', text: list([...open].sort((a, b) => b.amount - a.amount).slice(0, 5).map(line)) });
  if (can(user, 'lead.read')) docs.push({ id: 'summary:leads', title: 'Best leads to call first, by score', url: '/leads', text: list(leads.filter((l) => ['new', 'contacted', 'qualified'].includes(l.status)).slice(0, 5).map((l) => `${l.name}${l.company ? ` (${l.company})` : ''}, score ${l.score}, ${l.status}`)) });
  const tasks = await many(pool, `SELECT subject, due_at FROM activities a WHERE ${activityScope(user, p3)} AND a.type = 'task' AND a.done_at IS NULL AND a.owner_id = $${p3.push(user.id)} ORDER BY due_at LIMIT 10`, p3);
  docs.push({ id: 'summary:tasks', title: 'My open and overdue tasks', url: '/tasks', text: list(tasks.map((t) => `${t.subject}, due ${day(t.due_at)}${t.due_at < new Date() ? ' (overdue)' : ''}`)) });
  if (can(user, 'report.read')) {
    const f = await forecast(user, 3, requestId).catch(() => null);
    if (f) docs.push({ id: 'summary:forecast', title: 'Sales forecast for the next 3 months', url: '/', text: `Expected ${money(f.weighted)} (each open deal × its stage chance). Best case ${money(f.bestCase)}. Win rate ${f.winRate === null ? 'not known yet' : `${Math.round(f.winRate * 100)}%`}.` });
  }
  for (const d of deals) docs.push({ id: `opportunity:${d.id}`, title: d.name, url: `/deals/${d.id}`, text: `Deal${d.company ? ` with ${d.company}` : ''}. Stage ${d.stage}. ${amounts ? `Amount ${money(d.amount)}. ` : ''}Closes ${d.close_date}. Owner ${d.owner}.` });
  for (const l of leads) docs.push({ id: `lead:${l.id}`, title: l.name, url: `/leads/${l.id}`, text: `Lead${l.company ? ` from ${l.company}` : ''}${l.job_title ? `, ${l.job_title}` : ''}. Status ${l.status}. Score ${l.score}. Source ${l.source}. Owner ${l.owner ?? 'nobody'}.` });
  const p4: unknown[] = [];
  const notes = await many(pool, `SELECT a.id, a.type, a.subject, a.body, a.created_at, coalesce(a.opportunity_id, a.lead_id, a.contact_id, a.company_id) AS rid,
      CASE WHEN a.opportunity_id IS NOT NULL THEN 'deals' WHEN a.lead_id IS NOT NULL THEN 'leads' WHEN a.contact_id IS NOT NULL THEN 'contacts' ELSE 'companies' END AS page,
      coalesce(o.name, l.name, k.name, c.name) AS record FROM activities a LEFT JOIN opportunities o ON o.id = a.opportunity_id LEFT JOIN leads l ON l.id = a.lead_id LEFT JOIN contacts k ON k.id = a.contact_id LEFT JOIN companies c ON c.id = a.company_id
    WHERE ${activityScope(user, p4)} AND a.type <> 'task' AND (k.id IS NULL OR k.deleted_at IS NULL) AND (c.id IS NULL OR c.deleted_at IS NULL) ORDER BY a.created_at DESC LIMIT 200`, p4);
  for (const n of notes) docs.push({ id: `activity:${n.id}`, title: `${n.type} on ${n.record}`, url: `/${n.page}/${n.rid}`, text: `${day(n.created_at)}: ${n.subject}. ${n.body}`.slice(0, 1000).replace(/\S+@\S+/g, '[email]').replace(/\+?\d[\d\s-]{8,}\d/g, '[phone]') });
  return docs;
}

/** Records how each AI call went, never the question or answer text. */
async function tracked<T extends { provider?: string; promptVersion?: string; tokens?: number }>(req: Request, kind: string, work: () => Promise<T>) {
  const start = Date.now();
  const save = async (outcome: string, r?: T) => (await one(pool, `INSERT INTO ai_requests (org_id, user_id, request_id, kind, provider, prompt_version, latency_ms, tokens, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [req.user.orgId, req.user.id, req.requestId, kind, r?.provider ?? null, r?.promptVersion ?? null, Date.now() - start, r?.tokens ?? null, outcome])).id as string;
  try { const r = await work(); return { ...r, id: await save('ok', r) }; }
  catch (e: any) { await save(e.code ?? 'ERROR'); throw e; }
}

route(assistantRoutes, 'post', '/assistant/ask', { summary: 'Ask a question about your own CRM records', body: z.strictObject({ question: z.string().trim().min(2).max(500) }) }, async (req, b) => {
  const docs = await collectDocs(req.user, req.requestId);
  const r = await tracked(req, 'ask', async () => z.object({ answer: z.string().max(5000), sources: z.array(z.string()).max(5), confidence: z.enum(['high', 'low', 'none']), provider: z.string(), promptVersion: z.string(), tokens: z.number() })
    .parse(await askPython('/ai/answer', { question: b.question, docs }, req.requestId)));
  // Only sources we actually supplied can be shown, whatever the model says.
  const sources = r.sources.flatMap((id) => docs.filter((d) => d.id === id).map(({ title, url }) => ({ title, url })));
  return { id: r.id, answer: r.answer, confidence: r.confidence, provider: r.provider, sources };
});
route(assistantRoutes, 'post', '/assistant/answers/:id/feedback', { summary: 'Rate or correct an answer', body: z.strictObject({ feedback: z.enum(['good', 'bad']), correction: z.string().trim().max(1000).optional() }) }, async (req, b) => {
  const r = await one(pool, 'UPDATE ai_requests SET feedback = $3, correction = $4 WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, req.user.id, b.feedback, b.correction ?? null]);
  if (!r) throw notFound('Answer');
  return { saved: true };
});

// ───────────── Follow-up planner: it proposes, a person decides, then the app acts.
const step = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('create_task'), subject: z.string().trim().min(1).max(200), dueInDays: z.number().int().min(0).max(30) }),
  z.strictObject({ tool: z.literal('send_email'), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(3000) }),
]);
const plan = z.object({ reason: z.string().max(1000), steps: z.array(step).min(1).max(3) });
const planColumns = 'id, record_type AS "recordType", record_id AS "recordId", state, plan, created_at AS "createdAt"';

route(assistantRoutes, 'post', '/assistant/plans', { summary: 'Propose a follow-up plan; nothing happens until you approve it', permission: 'deal.write', status: 201,
  body: z.strictObject({ recordType: z.enum(['lead', 'opportunity']), recordId: z.uuid() }) }, async (req, b) => {
  const record = await loadOwned(pool, req.user, b.recordType, b.recordId, { write: true });
  const waiting = await one(pool, `SELECT ${planColumns} FROM agent_runs WHERE user_id = $1 AND record_id = $2 AND state = 'waiting_approval'`, [req.user.id, record.id]);
  if (waiting) return waiting;
  const to = await recipient(pool, b.recordType, record);
  const last = await one(pool, `SELECT type, subject, created_at FROM activities WHERE ${b.recordType}_id = $1 ORDER BY created_at DESC LIMIT 1`, [record.id]);
  const stage = record.stage_id ? (await one(pool, 'SELECT name, kind FROM stages WHERE id = $1', [record.stage_id])) : null;
  if (record.closed_at || record.status === 'converted') throw conflict('ALREADY_CLOSED', 'This record is closed, so there is nothing to follow up.');
  const r = await tracked(req, 'plan', async () => {
    const raw = await askPython('/ai/plan', { recordType: b.recordType, name: record.name, person: to?.name ?? null, status: stage?.name ?? record.status, canEmail: Boolean(to?.email && to.consent), lastActivity: last ? `${last.type}: ${last.subject}` : null,
      daysSinceActivity: last ? Math.floor((Date.now() - last.created_at.getTime()) / 86400_000) : null }, req.requestId);
    const safe = plan.safeParse(raw);
    if (!safe.success) throw new AppError(502, 'BAD_PLAN', 'The assistant gave an unusable plan. Nothing was changed.');
    return { ...safe.data, provider: raw.provider, promptVersion: raw.promptVersion, tokens: raw.tokens };
  });
  const run = await one(pool, `INSERT INTO agent_runs (org_id, user_id, record_type, record_id, state, plan) VALUES ($1,$2,$3,$4,'waiting_approval',$5) RETURNING ${planColumns}`,
    [req.user.orgId, req.user.id, b.recordType, record.id, JSON.stringify({ reason: r.reason, steps: r.steps })]);
  await audit(pool, req, 'plan.proposed', b.recordType, record.id, { planId: run.id, tools: r.steps.map((s) => s.tool) });
  return run;
});
const recipient = (db: any, type: string, record: any) => type === 'lead' ? record : one(db, 'SELECT name, email, consent FROM contacts WHERE id = $1 AND deleted_at IS NULL', [record.contact_id]);

route(assistantRoutes, 'post', '/assistant/plans/:id/decision', { summary: 'Approve or reject a plan (safe to repeat)', permission: 'deal.write', body: z.strictObject({ approve: z.boolean() }) }, async (req, b) =>
  transaction(async (tx) => {
    const run = await one(tx, 'SELECT * FROM agent_runs WHERE id = $1 AND user_id = $2 FOR UPDATE', [req.params.id, req.user.id]);
    if (!run) throw notFound('Plan');
    if (run.state !== 'waiting_approval') return { state: run.state, repeated: true };
    const state = b.approve ? 'completed' : 'rejected';
    const results: string[] = [];
    if (b.approve) {
      // Access and consent are checked again now, because they may have changed since the plan was made.
      const record = await loadOwned(tx, req.user, run.record_type, run.record_id, { write: true });
      const link = run.record_type === 'lead' ? 'lead_id' : 'opportunity_id';
      for (const [i, s] of plan.parse(run.plan).steps.entries()) {
        const key = `plan:${run.id}:${i}`;
        if (s.tool === 'create_task') {
          await tx.query(`INSERT INTO activities (org_id, owner_id, type, subject, due_at, ${link}, created_by, dedupe_key) VALUES ($1,$2,'task',$3, now() + make_interval(days => $4), $5, 'assistant', $6)`, [req.user.orgId, req.user.id, s.subject, s.dueInDays, record.id, key]);
          results.push('Task created');
        } else {
          const to = await recipient(tx, run.record_type, record);
          if (!to?.email || !to.consent) { results.push('Email skipped: no consent'); continue; }
          await sendSandboxEmail(tx, { orgId: req.user.orgId, ownerId: req.user.id, to: to.email, subject: s.subject, body: s.body, key, link, recordId: record.id, by: 'assistant' });
          results.push('Email sent (sandbox)');
        }
      }
    }
    await tx.query('UPDATE agent_runs SET state = $2, decided_by = $3, decided_at = now() WHERE id = $1', [run.id, state, req.user.id]);
    await audit(tx, req, `plan.${state}`, run.record_type, run.record_id, { planId: run.id, results });
    return { state, results };
  }));

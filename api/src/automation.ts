import { Router } from 'express';
import { z } from 'zod';
import { audit } from './audit.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, notFound, paging, route } from './http.js';
import { sendSandboxEmail } from './email.js';

/** A rule may trigger another rule, but only this many levels deep. This stops endless loops. */
export const MAX_DEPTH = 3;
const MAX_ATTEMPTS = 3;

const triggers = ['lead.created', 'lead.updated', 'opportunity.stage_changed', 'opportunity.won'] as const;
export type Trigger = (typeof triggers)[number];
const condition = z.strictObject({
  field: z.enum(['score', 'status', 'source', 'company', 'amount', 'stage', 'name']),
  op: z.enum(['eq', 'ne', 'gte', 'lte', 'contains']),
  value: z.union([z.string().max(200), z.number()]),
});
const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('create_task'), subject: z.string().trim().min(1).max(200), dueInDays: z.number().int().min(0).max(90) }),
  z.strictObject({ type: z.literal('send_email'), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000) }),
  z.strictObject({ type: z.literal('assign_owner'), userId: z.uuid() }),
  z.strictObject({ type: z.literal('set_lead_status'), status: z.enum(['new', 'contacted', 'qualified', 'unqualified']) }),
]);
const ruleBody = z.strictObject({
  name: z.string().trim().min(1).max(120), trigger: z.enum(triggers), conditions: z.array(condition).max(5).default([]), action,
  delayMinutes: z.number().int().min(0).max(43200).default(0), enabled: z.boolean().default(true),
}).refine((r) => r.action.type !== 'set_lead_status' || r.trigger.startsWith('lead.'), { path: ['action'], message: 'Lead status can only be set by a lead trigger.' });

export function matches(conditions: z.infer<typeof condition>[], record: Record<string, any>) {
  return conditions.every(({ field, op, value }) => {
    const actual = record[field];
    if (actual === null || actual === undefined) return op === 'ne';
    if (op === 'gte') return Number(actual) >= Number(value);
    if (op === 'lte') return Number(actual) <= Number(value);
    const [a, b] = [String(actual).toLowerCase(), String(value).toLowerCase()];
    return op === 'eq' ? a === b : op === 'ne' ? a !== b : a.includes(b);
  });
}

const loadRecord = (db: Db, orgId: string, type: string, id: string) => type === 'lead'
  ? one(db, 'SELECT * FROM leads WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL', [id, orgId])
  : one(db, `SELECT o.*, s.name AS stage, c.email, c.consent, co.name AS company FROM opportunities o JOIN stages s ON s.id = o.stage_id
      LEFT JOIN contacts c ON c.id = o.contact_id AND c.deleted_at IS NULL LEFT JOIN companies co ON co.id = o.company_id
      WHERE o.id = $1 AND o.org_id = $2 AND o.deleted_at IS NULL`, [id, orgId]);

/**
 * Call inside the transaction that changed the record. Matching rules are queued there,
 * so a saved change never loses its automation and a cancelled change never fires one.
 */
export async function emit(tx: Db, orgId: string, trigger: Trigger, recordId: string, eventKey: string, depth = 0) {
  if (depth >= MAX_DEPTH) return;
  const rules = await many(tx, 'SELECT * FROM automation_rules WHERE org_id = $1 AND trigger = $2 AND enabled', [orgId, trigger]);
  if (!rules.length) return;
  const type = trigger.startsWith('lead') ? 'lead' : 'opportunity';
  const record = await loadRecord(tx, orgId, type, recordId);
  for (const rule of rules) {
    if (!record || !matches(rule.conditions, record)) continue;
    await tx.query(`INSERT INTO automation_runs (org_id, rule_id, record_type, record_id, event_key, depth, run_at)
      VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(mins => $7)) ON CONFLICT (rule_id, event_key) DO NOTHING`,
      [orgId, rule.id, type, recordId, `${trigger}:${recordId}:${eventKey}`, depth, rule.delay_minutes]);
  }
}

const fill = (text: string, r: any) => text.replaceAll('{{name}}', r.name ?? '').replaceAll('{{company}}', r.company ?? 'your company');

async function perform(tx: Db, run: any, rule: any, record: any): Promise<string> {
  const link = run.record_type === 'lead' ? 'lead_id' : 'opportunity_id';
  const a = action.parse(rule.action);
  switch (a.type) {
    case 'create_task':
      await tx.query(`INSERT INTO activities (org_id, owner_id, type, subject, due_at, ${link}, created_by, dedupe_key)
        VALUES ($1,$2,'task',$3, now() + make_interval(days => $4), $5, 'automation', $6) ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
        [run.org_id, record.owner_id, fill(a.subject, record), a.dueInDays, record.id, `run:${run.id}`]);
      return 'Task created';
    case 'send_email':
      if (!record.email) return 'Skipped: no email address';
      if (!record.consent) return 'Skipped: no consent to email';
      await sendSandboxEmail(tx, { orgId: run.org_id, ownerId: record.owner_id, to: record.email, subject: fill(a.subject, record),
        body: fill(a.body, record), key: `run:${run.id}`, link, recordId: record.id, by: 'automation' });
      return 'Email sent (sandbox)';
    case 'assign_owner': {
      const owner = await one(tx, 'SELECT name FROM users WHERE id = $1 AND org_id = $2 AND active', [a.userId, run.org_id]);
      if (!owner) throw new Error('The chosen owner is no longer active');
      await tx.query(`UPDATE ${run.record_type === 'lead' ? 'leads' : 'opportunities'} SET owner_id = $2, version = version + 1, updated_at = now() WHERE id = $1`, [record.id, a.userId]);
      return `Assigned to ${owner.name}`;
    }
    case 'set_lead_status': {
      if (record.status === a.status || record.status === 'converted') return 'Skipped: nothing to change';
      const lead = await one(tx, 'UPDATE leads SET status = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING version', [record.id, a.status]);
      await emit(tx, run.org_id, 'lead.updated', record.id, `v${lead.version}`, run.depth + 1);
      return `Status set to ${a.status}`;
    }
  }
}

/** Runs one due job. Returns false when there is nothing to do. Safe with many workers at once. */
export async function runNextJob(): Promise<boolean> {
  return transaction(async (tx) => {
    const run = await one(tx, `SELECT * FROM automation_runs WHERE status = 'queued' AND run_at <= now()
      ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!run) return false;
    const finish = (status: string, result: string) =>
      tx.query('UPDATE automation_runs SET status = $2, result = $3, attempts = attempts + 1 WHERE id = $1', [run.id, status, result]);
    await tx.query('SAVEPOINT job');
    try {
      const rule = await one(tx, 'SELECT * FROM automation_rules WHERE id = $1', [run.rule_id]);
      const record = await loadRecord(tx, run.org_id, run.record_type, run.record_id);
      if (!rule.enabled) await finish('skipped', 'Rule was switched off');
      else if (!record) await finish('skipped', 'Record was deleted');
      else if (!matches(rule.conditions, record)) await finish('skipped', 'Conditions no longer match');
      else {
        const result = await perform(tx, run, rule, record);
        await finish(result.startsWith('Skipped') ? 'skipped' : 'done', result);
      }
    } catch (e: any) {
      await tx.query('ROLLBACK TO SAVEPOINT job');
      const attempts = run.attempts + 1;
      await tx.query(`UPDATE automation_runs SET attempts = $2, status = $3, result = $4, run_at = now() + make_interval(secs => $5) WHERE id = $1`,
        [run.id, attempts, attempts >= MAX_ATTEMPTS ? 'failed' : 'queued', String(e.message).slice(0, 300), 10 * 2 ** attempts]);
      console.error(JSON.stringify({ level: 'error', msg: 'automation failed', runId: run.id, attempts, error: e.message }));
    }
    return true;
  });
}

export function startWorker() {
  let stopping = false;
  const loop = (async () => {
    while (!stopping) {
      const worked = await runNextJob().catch((e) => { console.error(JSON.stringify({ level: 'error', msg: 'worker', error: e.message })); return false; });
      if (!worked) await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return async () => { stopping = true; await loop; };
}

export const automationRoutes = Router();
const columns = `id, name, trigger, conditions, action, delay_minutes AS "delayMinutes", enabled`;
async function checkAction(orgId: string, a: z.infer<typeof action>) {
  if (a.type === 'assign_owner' && !(await one(pool, 'SELECT 1 FROM users WHERE id = $1 AND org_id = $2 AND active', [a.userId, orgId])))
    throw new AppError(400, 'INVALID_OWNER', 'Choose an active person to assign to.');
}
route(automationRoutes, 'get', '/automation/rules', { summary: 'List automation rules', permission: 'automation.manage' }, async (req) => ({
  data: await many(pool, `SELECT ${columns} FROM automation_rules WHERE org_id = $1 ORDER BY created_at`, [req.user.orgId]),
}));
route(automationRoutes, 'post', '/automation/rules', { summary: 'Create an automation rule', permission: 'automation.manage', body: ruleBody, status: 201 }, async (req, b) => {
  await checkAction(req.user.orgId, b.action);
  return transaction(async (tx) => {
    const rule = await one(tx, `INSERT INTO automation_rules (org_id, name, trigger, conditions, action, delay_minutes, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${columns}`,
      [req.user.orgId, b.name, b.trigger, JSON.stringify(b.conditions), JSON.stringify(b.action), b.delayMinutes, b.enabled]);
    await audit(tx, req, 'rule.created', 'rule', rule.id, { name: b.name });
    return rule;
  });
});
route(automationRoutes, 'patch', '/automation/rules/:id', { summary: 'Switch a rule on or off', permission: 'automation.manage', body: z.strictObject({ enabled: z.boolean() }) }, async (req, b) =>
  transaction(async (tx) => {
    const rule = await one(tx, `UPDATE automation_rules SET enabled = $3 WHERE id = $1 AND org_id = $2 RETURNING ${columns}`, [req.params.id, req.user.orgId, b.enabled]);
    if (!rule) throw notFound('Rule');
    await audit(tx, req, b.enabled ? 'rule.enabled' : 'rule.disabled', 'rule', rule.id);
    return rule;
  }));
route(automationRoutes, 'get', '/automation/runs', { summary: 'Automation history', permission: 'automation.manage' }, async (req) => {
  const p = paging(req);
  return {
    data: await many(pool, `SELECT r.id, r.status, r.attempts, r.result, r.run_at AS "runAt", r.record_type AS "recordType", r.record_id AS "recordId", a.name AS rule,
        coalesce(l.name, o.name) AS record
      FROM automation_runs r JOIN automation_rules a ON a.id = r.rule_id LEFT JOIN leads l ON l.id = r.record_id LEFT JOIN opportunities o ON o.id = r.record_id
      WHERE r.org_id = $1 ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`, [req.user.orgId, p.pageSize, p.offset]),
    page: p.page, pageSize: p.pageSize, total: (await one(pool, 'SELECT count(*) AS n FROM automation_runs WHERE org_id = $1', [req.user.orgId])).n,
  };
});
route(automationRoutes, 'post', '/automation/runs/:id/retry', { summary: 'Try a failed run again', permission: 'automation.manage' }, async (req) =>
  transaction(async (tx) => {
    const run = await one(tx, `UPDATE automation_runs SET status = 'queued', attempts = 0, run_at = now() WHERE id = $1 AND org_id = $2 AND status = 'failed' RETURNING id, status`, [req.params.id, req.user.orgId]);
    if (!run) throw new AppError(409, 'NOT_FAILED', 'Only a failed run can be tried again.');
    await audit(tx, req, 'run.retried', 'run', run.id);
    return run;
  }));

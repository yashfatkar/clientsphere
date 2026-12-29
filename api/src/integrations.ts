import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from './audit.js';
import { config } from './config.js';
import { email, insertLead, leadSources, nextOwner, normalizePhone, phone, text } from './crm.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, notFound, route } from './http.js';
import { scoreLead } from './intelligence.js';

/** Each organisation has its own signing secret, so one customer cannot send events as another. */
export const orgSecret = (orgId: string) => createHmac('sha256', config.webhookSecret).update(orgId).digest('hex');
export const sign = (secret: string, timestamp: string, raw: string | Buffer) => createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');

const eventId = z.string().trim().min(1).max(100);
const leadEvent = z.object({ event_id: eventId, name: text(), email, phone, company: z.string().trim().max(200).nullish().transform((v) => v || null),
  job_title: z.string().trim().max(200).nullish().transform((v) => v || null), source: z.enum(leadSources).default('website'), consent: z.boolean().default(false) });
const callEvent = z.object({ event_id: eventId, from: z.string().regex(/^[+\d\s()-]{8,25}$/), duration_seconds: z.number().int().min(0).max(86400), outcome: z.enum(['answered', 'missed', 'voicemail']) });
type Source = 'lead-capture' | 'telephony';

/** The event ID is saved in the same transaction as its effect, so a repeated delivery does nothing. */
async function once(orgId: string, source: Source, id: string, work: (tx: Db) => Promise<string>) {
  return transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`hook:${orgId}:${source}:${id}`]);
    const seen = await one(tx, 'SELECT result FROM webhook_events WHERE org_id = $1 AND source = $2 AND event_id = $3', [orgId, source, id]);
    if (seen) return { result: seen.result, repeated: true };
    const result = await work(tx);
    await tx.query('INSERT INTO webhook_events (org_id, source, event_id, result) VALUES ($1,$2,$3,$4)', [orgId, source, id, result]);
    return { result, repeated: false };
  });
}
async function handle(orgId: string, source: Source, body: unknown) {
  if (source === 'lead-capture') {
    const e = leadEvent.parse(body);
    const scored = await scoreLead(e);
    return once(orgId, source, e.event_id, async (tx) => {
      const lead = await insertLead(tx, orgId, e, scored, await nextOwner(tx, orgId));
      if (lead) return 'Lead created';
      const known = await one(tx, 'SELECT id, owner_id FROM leads WHERE org_id = $1 AND lower(email) = $2 AND deleted_at IS NULL', [orgId, e.email]);
      await tx.query(`INSERT INTO activities (org_id, owner_id, type, subject, lead_id, created_by) VALUES ($1,$2,'note','Filled in the website form again',$3,'integration')`, [orgId, known.owner_id, known.id]);
      return 'Known lead; note added';
    });
  }
  const e = callEvent.parse(body);
  return once(orgId, source, e.event_id, async (tx) => {
    const number = normalizePhone(e.from);
    const lead = await one(tx, `SELECT id, owner_id FROM leads WHERE org_id = $1 AND phone = $2 AND deleted_at IS NULL AND status <> 'converted' ORDER BY created_at DESC LIMIT 1`, [orgId, number]);
    const contact = lead ? null : await one(tx, 'SELECT id, owner_id FROM contacts WHERE org_id = $1 AND phone = $2 AND deleted_at IS NULL ORDER BY created_at LIMIT 1', [orgId, number]);
    const match = lead ?? contact;
    if (!match) return 'No lead or contact has this number';
    await tx.query(`INSERT INTO activities (org_id, owner_id, type, subject, done_at, ${lead ? 'lead_id' : 'contact_id'}, created_by) VALUES ($1,$2,'call',$3,now(),$4,'integration')`,
      [orgId, match.owner_id, `Incoming call: ${e.outcome}, ${e.duration_seconds} seconds`, match.id]);
    return 'Call logged';
  });
}

export const hookRoutes = Router();
for (const source of ['lead-capture', 'telephony'] as const)
  route(hookRoutes, 'post', `/hooks/:org/${source}`, { summary: `Signed ${source} webhook (X-Timestamp, X-Signature)`, public: true, body: undefined }, async (req) => {
    const org = await one(pool, 'SELECT id FROM orgs WHERE slug = $1', [req.params.org]);
    const timestamp = req.get('x-timestamp') ?? '';
    const given = Buffer.from(req.get('x-signature') ?? '');
    const wanted = Buffer.from(sign(orgSecret(org?.id ?? 'unknown'), timestamp, req.rawBody ?? ''));
    const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
    if (!org || !fresh || given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new AppError(401, 'BAD_SIGNATURE', 'The signature is missing, wrong or too old.');
    return handle(org.id, source, req.body);
  });

export const integrationRoutes = Router();
route(integrationRoutes, 'get', '/integrations', { summary: 'Status of each integration', permission: 'integration.manage' }, async (req) => {
  const { orgId } = req.user;
  const org = await one(pool, 'SELECT slug FROM orgs WHERE id = $1', [orgId]);
  const events = await many(pool, 'SELECT source, event_id AS "eventId", result, received_at AS "receivedAt" FROM webhook_events WHERE org_id = $1 ORDER BY received_at DESC LIMIT 20', [orgId]);
  const emails = await many(pool, 'SELECT id, to_email AS "to", subject, created_at AS "at" FROM sandbox_emails WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20', [orgId]);
  return { orgSlug: org.slug, signingSecret: orgSecret(orgId), events, emails };
});
route(integrationRoutes, 'post', '/integrations/:source/test', { summary: 'Send a sample event to yourself', permission: 'integration.manage' }, async (req) => {
  const { orgId } = req.user;
  await audit(pool, req, 'integration.tested', undefined, undefined, { source: req.params.source });
  if (req.params.source === 'lead-capture') {
    const n = randomUUID().slice(0, 6);
    return handle(orgId, 'lead-capture', { event_id: `test-${n}`, name: `Website visitor ${n}`, email: `visitor.${n}@example.com`, company: 'Sample Company', job_title: 'Manager', consent: true });
  }
  if (req.params.source === 'telephony') {
    const lead = await one(pool, `SELECT phone FROM leads WHERE org_id = $1 AND phone IS NOT NULL AND deleted_at IS NULL AND status <> 'converted' ORDER BY score DESC LIMIT 1`, [orgId]);
    return handle(orgId, 'telephony', { event_id: `test-${randomUUID()}`, from: lead?.phone ?? '+910000000000', duration_seconds: 95, outcome: 'answered' });
  }
  throw notFound('Integration');
});

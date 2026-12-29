import { Router } from 'express';
import { z } from 'zod';
import { loadOwned, scope, type User } from './access.js';
import { audit } from './audit.js';
import { text } from './crm.js';
import { many, one, pool, type Db } from './db.js';
import { AppError, notFound, paging, route } from './http.js';

export const activityRoutes = Router();
const kinds = ['lead', 'contact', 'company', 'opportunity'] as const;
type Kind = (typeof kinds)[number];

/** An activity is visible when its lead and deal (if it has them) are visible. */
export function activityScope(user: User, params: unknown[]) {
  const org = `$${params.push(user.orgId)}`;
  return `a.org_id = ${org}
    AND (a.lead_id IS NULL OR EXISTS (SELECT 1 FROM leads l WHERE l.id = a.lead_id AND ${scope(user, 'lead', 'l', params)}))
    AND (a.opportunity_id IS NULL OR EXISTS (SELECT 1 FROM opportunities o WHERE o.id = a.opportunity_id AND ${scope(user, 'opportunity', 'o', params)}))`;
}
async function checkRecord(db: Db, user: User, kind: Kind, id: string) {
  if (kind === 'lead' || kind === 'opportunity') return loadOwned(db, user, kind, id);
  const table = kind === 'contact' ? 'contacts' : 'companies';
  if (!(await one(db, `SELECT 1 FROM ${table} WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, user.orgId]))) throw notFound();
}
const columns = `a.id, a.type, a.subject, a.body, a.due_at AS "dueAt", a.done_at AS "doneAt", a.created_by AS "createdBy", a.created_at AS "createdAt", u.name AS owner,
  a.lead_id AS "leadId", a.contact_id AS "contactId", a.company_id AS "companyId", a.opportunity_id AS "opportunityId"`;

route(activityRoutes, 'get', '/activities', { summary: 'Timeline of a record (recordType, recordId, page)' }, async (req) => {
  const p = paging(req);
  const q = z.object({ recordType: z.enum(kinds), recordId: z.uuid() }).parse(req.query);
  await checkRecord(pool, req.user, q.recordType, q.recordId);
  const params: unknown[] = [];
  const where = `${activityScope(req.user, params)} AND a.${q.recordType}_id = $${params.push(q.recordId)}`;
  const total = (await one(pool, `SELECT count(*) AS n FROM activities a WHERE ${where}`, params)).n;
  return { data: await many(pool, `SELECT ${columns} FROM activities a LEFT JOIN users u ON u.id = a.owner_id WHERE ${where} ORDER BY a.created_at DESC, a.id LIMIT $${params.push(p.pageSize)} OFFSET $${params.push(p.offset)}`, params), page: p.page, pageSize: p.pageSize, total };
});
route(activityRoutes, 'get', '/tasks', { summary: 'My open tasks, most urgent first' }, async (req) => {
  const p = paging(req);
  const params: unknown[] = [];
  const where = `${activityScope(req.user, params)} AND a.type = 'task' AND a.done_at IS NULL AND a.owner_id = $${params.push(req.user.id)}`;
  const total = (await one(pool, `SELECT count(*) AS n FROM activities a WHERE ${where}`, params)).n;
  return {
    data: await many(pool, `SELECT ${columns}, coalesce(o.name, l.name, k.name, c.name) AS record FROM activities a LEFT JOIN users u ON u.id = a.owner_id
      LEFT JOIN opportunities o ON o.id = a.opportunity_id LEFT JOIN leads l ON l.id = a.lead_id LEFT JOIN contacts k ON k.id = a.contact_id LEFT JOIN companies c ON c.id = a.company_id
      WHERE ${where} ORDER BY a.due_at NULLS LAST, a.id LIMIT $${params.push(p.pageSize)} OFFSET $${params.push(p.offset)}`, params), page: p.page, pageSize: p.pageSize, total };
});
route(activityRoutes, 'post', '/activities', { summary: 'Add a task, call, meeting, note or logged email', status: 201,
  body: z.strictObject({ recordType: z.enum(kinds), recordId: z.uuid(), type: z.enum(['task', 'call', 'email', 'meeting', 'note']), subject: text(), body: z.string().trim().max(5000).default(''), dueAt: z.iso.datetime({ offset: true }).nullish() })
    .refine((a) => a.dueAt || !['task', 'meeting'].includes(a.type), { path: ['dueAt'], message: 'Choose a date and time.' }) }, async (req, b) => {
  await checkRecord(pool, req.user, b.recordType, b.recordId);
  const a = await one(pool, `INSERT INTO activities (org_id, owner_id, type, subject, body, due_at, ${b.recordType}_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, type, subject, due_at AS "dueAt"`,
    [req.user.orgId, req.user.id, b.type, b.subject, b.body, b.dueAt ?? null, b.recordId]);
  await audit(pool, req, 'activity.created', b.recordType, b.recordId, { type: b.type });
  return a;
});
async function visibleActivity(user: User, id: unknown) {
  const params: unknown[] = [id];
  const a = await one(pool, `SELECT a.* FROM activities a WHERE a.id = $1 AND ${activityScope(user, params)}`, params);
  if (!a) throw notFound('Activity');
  return a;
}
route(activityRoutes, 'patch', '/activities/:id', { summary: 'Mark a task done or not done', body: z.strictObject({ done: z.boolean() }) }, async (req, b) => {
  const a = await visibleActivity(req.user, req.params.id);
  if (a.type !== 'task') throw new AppError(400, 'NOT_A_TASK', 'Only tasks can be marked done.');
  if (a.owner_id !== req.user.id && !['manager', 'admin'].includes(req.user.role)) throw new AppError(403, 'FORBIDDEN', 'Only the task owner or a manager can do this.');
  return one(pool, `UPDATE activities SET done_at = CASE WHEN $2 THEN coalesce(done_at, now()) END WHERE id = $1 RETURNING id, done_at AS "doneAt"`, [a.id, b.done]);
});
route(activityRoutes, 'get', '/activities/:id/calendar', { summary: 'Calendar file (.ics) for a meeting or task' }, async (req, _b, res) => {
  const a = await visibleActivity(req.user, req.params.id);
  if (!a.due_at) throw new AppError(400, 'NO_DATE', 'This activity has no date.');
  const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
  const safe = (s: string) => s.replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
  res.type('text/calendar').attachment('clientsphere-event.ics').send(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ClientSphere//EN', 'BEGIN:VEVENT', `UID:${a.id}@clientsphere`, `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(a.due_at)}`, `DTEND:${stamp(new Date(a.due_at.getTime() + 30 * 60_000))}`, `SUMMARY:${safe(a.subject)}`, `DESCRIPTION:${safe(a.body)}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
});

import { Router } from 'express';
import { z } from 'zod';
import { checkOwner, hidesAmounts, loadOwned, scope, type User } from './access.js';
import { audit } from './audit.js';
import { emit } from './automation.js';
import { custom, editable, saveChanges, text, version } from './crm.js';
import { many, one, pool, transaction } from './db.js';
import { AppError, conflict, paging, route } from './http.js';

export const dealRoutes = Router();
const show = (user: User, { org_id, deleted_at, ...o }: any) => (hidesAmounts(user) ? { ...o, amount: null } : o);
const amount = z.number().min(0).max(1e11);

route(dealRoutes, 'get', '/pipelines', { summary: 'Pipelines with their stages', permission: 'deal.read' }, async (req) => ({
  data: await many(pool, `SELECT p.id, p.name, (SELECT json_agg(json_build_object('id', s.id, 'name', s.name, 'probability', s.probability, 'kind', s.kind) ORDER BY s.position) FROM stages s WHERE s.pipeline_id = p.id) AS stages
    FROM pipelines p WHERE p.org_id = $1 ORDER BY p.name`, [req.user.orgId]),
}));
route(dealRoutes, 'post', '/pipelines', { summary: 'Create a pipeline (won and lost stages are added for you)', permission: 'automation.manage', status: 201,
  body: z.strictObject({ name: text(80), stages: z.array(z.strictObject({ name: text(60), probability: z.number().int().min(0).max(99) })).min(1).max(10) }) }, async (req, b) =>
  transaction(async (tx) => {
    const p = await one(tx, 'INSERT INTO pipelines (org_id, name) VALUES ($1,$2) RETURNING id, name', [req.user.orgId, b.name]);
    const all = [...b.stages.map((s) => ({ ...s, kind: 'open' })), { name: 'Won', probability: 100, kind: 'won' }, { name: 'Lost', probability: 0, kind: 'lost' }];
    for (const [i, s] of all.entries())
      await tx.query('INSERT INTO stages (org_id, pipeline_id, name, position, probability, kind) VALUES ($1,$2,$3,$4,$5,$6)', [req.user.orgId, p.id, s.name, i + 1, s.probability, s.kind]);
    await audit(tx, req, 'pipeline.created', 'pipeline', p.id);
    return p;
  }));

route(dealRoutes, 'get', '/opportunities', { summary: 'List deals (q, stageId, page, pageSize)', permission: 'deal.read' }, async (req) => {
  const p = paging(req);
  const params: unknown[] = [];
  let where = scope(req.user, 'opportunity', 'o', params);
  if (p.q) where += ` AND o.name ILIKE $${params.push(p.like)}`;
  if (req.query.stageId) where += ` AND o.stage_id = $${params.push(z.uuid().parse(req.query.stageId))}`;
  const total = (await one(pool, `SELECT count(*) AS n FROM opportunities o WHERE ${where}`, params)).n;
  const rows = await many(pool, `SELECT o.*, s.name AS stage, s.kind, c.name AS company, u.name AS owner FROM opportunities o
    JOIN stages s ON s.id = o.stage_id LEFT JOIN companies c ON c.id = o.company_id JOIN users u ON u.id = o.owner_id
    WHERE ${where} ORDER BY o.close_date, o.id LIMIT $${params.push(p.pageSize)} OFFSET $${params.push(p.offset)}`, params);
  return { data: rows.map((o) => show(req.user, o)), page: p.page, pageSize: p.pageSize, total };
});

route(dealRoutes, 'post', '/opportunities', { summary: 'Create a deal in the first stage', permission: 'deal.write', status: 201,
  body: z.strictObject({ name: text(), amount, closeDate: z.iso.date(), companyId: z.uuid().nullish(), contactId: z.uuid().nullish(), pipelineId: z.uuid().optional(), ownerId: z.uuid().optional(), custom: custom.default({}) }) }, async (req, b) => {
  if (b.ownerId) await checkOwner(pool, req.user, b.ownerId);
  return transaction(async (tx) => {
    const stage = await one(tx, `SELECT id, pipeline_id FROM stages WHERE org_id = $1 AND kind = 'open' AND ($2::uuid IS NULL OR pipeline_id = $2) ORDER BY position LIMIT 1`, [req.user.orgId, b.pipelineId ?? null]);
    if (!stage) throw new AppError(400, 'INVALID_PIPELINE', 'Choose an existing pipeline.');
    for (const [table, id] of [['companies', b.companyId], ['contacts', b.contactId]])
      if (id && !(await one(tx, `SELECT 1 FROM ${table} WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, req.user.orgId]))) throw new AppError(400, 'INVALID_LINK', 'A linked record does not exist.');
    const o = await one(tx, `INSERT INTO opportunities (org_id, owner_id, company_id, contact_id, pipeline_id, stage_id, name, amount, close_date, custom)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [req.user.orgId, b.ownerId ?? req.user.id, b.companyId ?? null, b.contactId ?? null, stage.pipeline_id, stage.id, b.name, b.amount, b.closeDate, JSON.stringify(b.custom)]);
    await tx.query('INSERT INTO stage_history (org_id, opportunity_id, to_stage, user_id) VALUES ($1,$2,$3,$4)', [req.user.orgId, o.id, stage.id, req.user.id]);
    await audit(tx, req, 'opportunity.created', 'opportunity', o.id);
    return show(req.user, o);
  });
});

route(dealRoutes, 'get', '/opportunities/:id', { summary: 'One deal with team and stage history', permission: 'deal.read' }, async (req) => {
  const o = await loadOwned(pool, req.user, 'opportunity', req.params.id as string);
  await audit(pool, req, 'opportunity.viewed', 'opportunity', o.id);
  const names = await one(pool, `SELECT s.name AS stage, s.kind, u.name AS owner, c.name AS company, k.name AS contact FROM opportunities o JOIN stages s ON s.id = o.stage_id
    JOIN users u ON u.id = o.owner_id LEFT JOIN companies c ON c.id = o.company_id LEFT JOIN contacts k ON k.id = o.contact_id WHERE o.id = $1`, [o.id]);
  return {
    ...show(req.user, o), ...names, canEdit: await editable(req.user, 'opportunity', o.id),
    team: await many(pool, 'SELECT u.id, u.name FROM opportunity_team t JOIN users u ON u.id = t.user_id WHERE t.opportunity_id = $1 ORDER BY u.name', [o.id]),
    history: await many(pool, `SELECT h.id, f.name AS "from", t.name AS "to", u.name AS by, h.at FROM stage_history h LEFT JOIN stages f ON f.id = h.from_stage JOIN stages t ON t.id = h.to_stage
      LEFT JOIN users u ON u.id = h.user_id WHERE h.opportunity_id = $1 ORDER BY h.id`, [o.id]),
  };
});

route(dealRoutes, 'patch', '/opportunities/:id', { summary: 'Change a deal (send the version you loaded)', permission: 'deal.write',
  body: z.strictObject({ version, name: text().optional(), amount: amount.optional(), close_date: z.iso.date().optional(), owner_id: z.uuid().optional(), custom: custom.optional() }) }, async (req, { version: v, ...fields }) =>
  transaction(async (tx) => {
    const before = await loadOwned(tx, req.user, 'opportunity', req.params.id as string, { write: true });
    if (before.closed_at) throw conflict('DEAL_CLOSED', 'This deal is closed. A manager can reopen it by moving its stage.');
    if (fields.owner_id) await checkOwner(tx, req.user, fields.owner_id);
    const o = await saveChanges(tx, 'opportunities', req.user.orgId, before.id, v, fields);
    await audit(tx, req, 'opportunity.changed', 'opportunity', o.id, fields.amount !== undefined ? { amountFrom: before.amount, amountTo: fields.amount } : { fields: Object.keys(fields) });
    return show(req.user, o);
  }));

route(dealRoutes, 'post', '/opportunities/:id/move', { summary: 'Move a deal to another stage', permission: 'deal.write',
  body: z.strictObject({ stageId: z.uuid(), version, lostReason: z.string().trim().max(300).optional() }) }, async (req, b) =>
  transaction(async (tx) => {
    const o = await loadOwned(tx, req.user, 'opportunity', req.params.id as string, { write: true, lock: true });
    const to = await one(tx, 'SELECT * FROM stages WHERE id = $1 AND pipeline_id = $2', [b.stageId, o.pipeline_id]);
    if (!to) throw new AppError(400, 'INVALID_STAGE', 'That stage is not in this pipeline.');
    if (to.id === o.stage_id) throw conflict('SAME_STAGE', 'The deal is already in that stage.');
    if (o.closed_at && req.user.role === 'rep') throw new AppError(403, 'DEAL_CLOSED', 'Only a manager can reopen a closed deal.');
    if (to.kind === 'won' && o.amount <= 0) throw new AppError(400, 'AMOUNT_NEEDED', 'Enter the deal amount before marking it won.');
    if (to.kind === 'lost' && !b.lostReason) throw new AppError(400, 'REASON_NEEDED', 'Say why the deal was lost.');
    const saved = await saveChanges(tx, 'opportunities', req.user.orgId, o.id, b.version, {
      stage_id: to.id, closed_at: to.kind === 'open' ? null : new Date(), lost_reason: to.kind === 'lost' ? b.lostReason : null });
    await tx.query('INSERT INTO stage_history (org_id, opportunity_id, from_stage, to_stage, user_id) VALUES ($1,$2,$3,$4,$5)', [req.user.orgId, o.id, o.stage_id, to.id, req.user.id]);
    await audit(tx, req, 'opportunity.moved', 'opportunity', o.id, { to: to.name });
    await emit(tx, req.user.orgId, 'opportunity.stage_changed', o.id, `v${saved.version}`);
    if (to.kind === 'won') await emit(tx, req.user.orgId, 'opportunity.won', o.id, `v${saved.version}`);
    return { ...show(req.user, saved), stage: to.name };
  }));

route(dealRoutes, 'delete', '/opportunities/:id', { summary: 'Delete a deal', permission: 'deal.write' }, async (req) => {
  await transaction(async (tx) => {
    const o = await loadOwned(tx, req.user, 'opportunity', req.params.id as string, { write: true, lock: true });
    await tx.query('UPDATE opportunities SET deleted_at = now() WHERE id = $1', [o.id]);
    await audit(tx, req, 'opportunity.deleted', 'opportunity', o.id);
  });
});
route(dealRoutes, 'post', '/opportunities/:id/team', { summary: 'Add a team member who can work on this deal', permission: 'deal.write', body: z.strictObject({ userId: z.uuid() }) }, async (req, b) =>
  transaction(async (tx) => {
    const o = await loadOwned(tx, req.user, 'opportunity', req.params.id as string, { write: true });
    await tx.query('INSERT INTO opportunity_team (org_id, opportunity_id, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.user.orgId, o.id, b.userId]);
    await audit(tx, req, 'opportunity.team_added', 'opportunity', o.id, { userId: b.userId });
    return { added: true };
  }));

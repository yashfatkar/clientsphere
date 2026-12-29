import { Router } from 'express';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { scope, type User } from './access.js';
import { config } from './config.js';
import { many, one, pool } from './db.js';
import { paging, route } from './http.js';
import { askPython } from './intelligence.js';

export const redis = config.redisUrl ? new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false }) : null;
redis?.on('error', () => {}); // The cache is optional; the app works without it.

export async function dealFacts(user: User) {
  const params: unknown[] = [];
  return many(pool, `SELECT o.id, o.amount, o.close_date, s.name AS stage, s.kind, s.probability, o.created_at, o.closed_at, u.name AS owner
    FROM opportunities o JOIN stages s ON s.id = o.stage_id JOIN users u ON u.id = o.owner_id WHERE ${scope(user, 'opportunity', 'o', params)} ORDER BY o.id`, params);
}
/** The key includes a fingerprint of the data, so a changed deal always gives a fresh forecast. */
export async function forecast(user: User, months: number, requestId: string) {
  const params: unknown[] = [];
  const mark = await one(pool, `SELECT count(*) AS n, max(o.updated_at) AS at FROM opportunities o WHERE ${scope(user, 'opportunity', 'o', params)}`, params);
  const today = new Date().toISOString().slice(0, 10);
  const key = `forecast:${user.id}:${months}:${today}:${mark.n}:${mark.at?.getTime() ?? 0}`;
  const hit = await redis?.get(key).catch(() => null);
  if (hit) return JSON.parse(hit);
  const result = await askPython('/analytics/forecast', { today, months, deals: await dealFacts(user) }, requestId);
  await redis?.set(key, JSON.stringify(result), 'EX', 300).catch(() => {});
  return result;
}

export const reportRoutes = Router();
route(reportRoutes, 'get', '/reports/dashboard', { summary: 'Sales dashboard; totals still load when the forecast service is down', permission: 'report.read' }, async (req) => {
  const params: unknown[] = [];
  const where = scope(req.user, 'opportunity', 'o', params);
  const stages = await many(pool, `SELECT s.id, s.name, s.kind, count(o.id) AS deals, coalesce(sum(o.amount), 0) AS amount FROM stages s JOIN pipelines p ON p.id = s.pipeline_id
    LEFT JOIN opportunities o ON o.stage_id = s.id AND ${where} WHERE s.org_id = $1 AND s.pipeline_id = (SELECT id FROM pipelines WHERE org_id = $1 ORDER BY name LIMIT 1) GROUP BY s.id ORDER BY s.position`, params);
  const leadParams: unknown[] = [];
  const topLeads = await many(pool, `SELECT l.id, l.name, l.company, l.score FROM leads l WHERE ${scope(req.user, 'lead', 'l', leadParams)} AND l.status IN ('new','contacted','qualified') ORDER BY l.score DESC, l.id LIMIT 5`, leadParams);
  return { stages, topLeads, forecast: await forecast(req.user, 3, req.requestId).catch(() => null) };
});
route(reportRoutes, 'get', '/reports/forecast', { summary: 'Forecast with its assumptions (months = 1 to 12)', permission: 'report.read' }, async (req) =>
  forecast(req.user, z.coerce.number().int().min(1).max(12).default(3).parse(req.query.months), req.requestId));
route(reportRoutes, 'get', '/audit', { summary: 'Who did what', permission: 'audit.read' }, async (req) => {
  const p = paging(req);
  return {
    data: await many(pool, `SELECT a.id, a.action, a.record_type AS "recordType", a.record_id AS "recordId", a.detail, a.at, a.request_id AS "requestId", coalesce(u.name, 'System') AS "user" FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.org_id = $1 AND a.action ILIKE $2 ORDER BY a.id DESC LIMIT $3 OFFSET $4`, [req.user.orgId, p.like, p.pageSize, p.offset]),
    page: p.page, pageSize: p.pageSize, total: (await one(pool, 'SELECT count(*) AS n FROM audit_log WHERE org_id = $1 AND action ILIKE $2', [req.user.orgId, p.like])).n,
  };
});

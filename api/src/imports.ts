import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from './audit.js';
import { insertLead, nextOwner } from './crm.js';
import { many, one, pool, transaction } from './db.js';
import { notFound, route } from './http.js';
import { askPython } from './intelligence.js';

export const importRoutes = Router();
type Row = { line: number; status: 'ready' | 'invalid' | 'duplicate'; errors: string[]; lead: any; score: number; factors: any[] };
const columns = 'id, filename, status, rows, summary, created_at AS "createdAt"';
const count = (rows: Row[]) => ({ total: rows.length, ready: rows.filter((r) => r.status === 'ready').length, invalid: rows.filter((r) => r.status === 'invalid').length, duplicate: rows.filter((r) => r.status === 'duplicate').length });

route(importRoutes, 'post', '/imports', { summary: 'Upload a CSV of leads and preview it (nothing is saved as a lead yet)', permission: 'lead.import', status: 201,
  body: z.strictObject({ filename: z.string().trim().min(1).max(200), csv: z.string().min(1).max(1_500_000) }) }, async (req, b) => {
  const hash = createHash('sha256').update(b.csv).digest('hex');
  const find = () => one(pool, `SELECT ${columns} FROM imports WHERE org_id = $1 AND file_hash = $2`, [req.user.orgId, hash]);
  const earlier = await find();
  if (earlier) return { ...earlier, alreadyUploaded: true };
  const { rows } = await askPython<{ rows: Row[] }>('/leads/process', { csv: b.csv }, req.requestId);
  const known = new Set((await many(pool, 'SELECT lower(email) AS e FROM leads WHERE org_id = $1 AND deleted_at IS NULL AND lower(email) = ANY($2)', [req.user.orgId, rows.map((r) => r.lead.email)])).map((r) => r.e));
  for (const r of rows) if (r.status === 'ready' && known.has(r.lead.email)) { r.status = 'duplicate'; r.errors = ['This email is already a lead']; }
  const saved = await one(pool, `INSERT INTO imports (org_id, user_id, filename, file_hash, rows, summary) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, file_hash) DO NOTHING RETURNING ${columns}`,
    [req.user.orgId, req.user.id, b.filename, hash, JSON.stringify(rows), JSON.stringify(count(rows))]);
  return saved ?? { ...(await find()), alreadyUploaded: true };
});
route(importRoutes, 'get', '/imports', { summary: 'Earlier imports', permission: 'lead.import' }, async (req) => ({
  data: await many(pool, 'SELECT id, filename, status, summary, created_at AS "createdAt" FROM imports WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20', [req.user.orgId]),
}));
route(importRoutes, 'post', '/imports/:id/commit', { summary: 'Save the ready rows as leads (safe to repeat)', permission: 'lead.import' }, async (req) =>
  transaction(async (tx) => {
    const job = await one(tx, 'SELECT * FROM imports WHERE id = $1 AND org_id = $2 FOR UPDATE', [req.params.id, req.user.orgId]);
    if (!job) throw notFound('Import');
    if (job.status === 'committed') return { ...job.summary, repeated: true };
    let created = 0, skipped = 0;
    for (const r of (job.rows as Row[]).filter((x) => x.status === 'ready')) {
      const lead = await insertLead(tx, req.user.orgId, r.lead, { score: r.score, factors: r.factors }, await nextOwner(tx, req.user.orgId));
      lead ? created++ : skipped++;
    }
    const summary = { ...job.summary, created, skipped };
    await tx.query(`UPDATE imports SET status = 'committed', summary = $2 WHERE id = $1`, [job.id, JSON.stringify(summary)]);
    await audit(tx, req, 'import.committed', 'import', job.id, summary);
    return summary;
  }));

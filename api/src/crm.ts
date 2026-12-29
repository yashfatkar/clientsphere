import { Router } from 'express';
import { z } from 'zod';
import { can, checkOwner, hidesPhones, loadOwned, maskPhone, scope, type User } from './access.js';
import { audit } from './audit.js';
import { emit } from './automation.js';
import { many, one, pool, transaction, type Db } from './db.js';
import { AppError, conflict, notFound, paging, route } from './http.js';
import { scoreLead, type Scored } from './intelligence.js';

export const normalizePhone = (raw: string) => {
  const digits = raw.replace(/\D/g, '');
  return digits.length === 10 ? `+91${digits}` : `+${digits}`;
};
export const text = (max = 200) => z.string().trim().min(1).max(max);
const optionalText = (max = 200) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const email = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
export const phone = z.string().trim().nullish().transform((v) => v || null)
  .refine((v) => !v || (/^[+\d\s()-]+$/.test(v) && /^\d{8,15}$/.test(v.replace(/\D/g, ''))), 'Enter a phone number with 8 to 15 digits.')
  .transform((v) => (v ? normalizePhone(v) : null));
export const custom = z.record(z.string().max(50), z.union([z.string().max(500), z.number(), z.boolean()])).refine((c) => Object.keys(c).length <= 20, 'At most 20 custom fields.');
export const version = z.number().int().min(1);

/** Saves changed fields only if nobody else saved first (the version must still match). */
export async function saveChanges(tx: Db, table: string, orgId: string, id: string, expected: number, fields: Record<string, unknown>) {
  const names = Object.keys(fields).filter((k) => fields[k] !== undefined);
  const row = await one(tx, `UPDATE ${table} SET ${names.map((n, i) => `${n} = $${i + 4}, `).join('')} version = version + 1, updated_at = now()
    WHERE id = $1 AND org_id = $2 AND version = $3 AND deleted_at IS NULL RETURNING *`,
    [id, orgId, expected, ...names.map((n) => (n === 'custom' ? JSON.stringify(fields[n]) : fields[n]))]);
  if (!row) throw conflict('CHANGED_BY_SOMEONE', 'Someone else changed this record. Reload it and try again.');
  return row;
}

export const crmRoutes = Router();

// ───────────── Leads
export const leadSources = ['website', 'referral', 'event', 'advert', 'cold_call', 'import', 'other'] as const;
const leadFields = {
  name: text(), email, phone, company: optionalText(), job_title: optionalText(), source: z.enum(leadSources).default('other'),
  consent: z.boolean().default(false), custom: custom.default({}),
};
export type NewLead = { name: string; email: string; phone: string | null; company: string | null; job_title: string | null; source: string; consent: boolean; custom?: object };

/** Gives a new lead to the active sales rep who has the fewest open leads. */
export async function nextOwner(tx: Db, orgId: string): Promise<string | null> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`assign:${orgId}`]);
  const rep = await one(tx, `SELECT u.id FROM users u LEFT JOIN leads l ON l.owner_id = u.id AND l.deleted_at IS NULL AND l.status IN ('new','contacted','qualified')
    WHERE u.org_id = $1 AND u.role = 'rep' AND u.active GROUP BY u.id, u.name ORDER BY count(l.id), u.name LIMIT 1`, [orgId]);
  return rep?.id ?? null;
}

/** The one way a lead is created: by form, import or website capture. Returns undefined when the email already exists. */
export async function insertLead(tx: Db, orgId: string, lead: NewLead, scored: Scored, ownerId: string | null) {
  const row = await one(tx, `INSERT INTO leads (org_id, owner_id, name, email, phone, company, job_title, source, consent, custom, score, score_factors)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (org_id, lower(email)) WHERE deleted_at IS NULL DO NOTHING RETURNING *`,
    [orgId, ownerId, lead.name, lead.email, lead.phone, lead.company, lead.job_title, lead.source, lead.consent, JSON.stringify(lead.custom ?? {}), scored.score, JSON.stringify(scored.factors)]);
  if (row) await emit(tx, orgId, 'lead.created', row.id, 'v1');
  return row;
}

const showLead = (user: User, l: any) => {
  const { org_id, deleted_at, ...rest } = l;
  return hidesPhones(user) ? { ...rest, phone: maskPhone(l.phone) } : rest;
};

route(crmRoutes, 'get', '/leads', { summary: 'List leads (q, status, page, pageSize)', permission: 'lead.read' }, async (req) => {
  const p = paging(req);
  const status = z.enum(['new', 'contacted', 'qualified', 'unqualified', 'converted']).optional().parse(req.query.status || undefined);
  const params: unknown[] = [];
  let where = scope(req.user, 'lead', 'l', params);
  if (status) where += ` AND l.status = $${params.push(status)}`;
  if (p.q) { const n = params.push(p.like); where += ` AND (l.name ILIKE $${n} OR l.email ILIKE $${n} OR l.company ILIKE $${n})`; }
  const total = (await one(pool, `SELECT count(*) AS n FROM leads l WHERE ${where}`, params)).n;
  const rows = await many(pool, `SELECT l.*, u.name AS owner FROM leads l LEFT JOIN users u ON u.id = l.owner_id WHERE ${where}
    ORDER BY l.score DESC, l.created_at DESC, l.id LIMIT $${params.push(p.pageSize)} OFFSET $${params.push(p.offset)}`, params);
  return { data: rows.map((l) => showLead(req.user, l)), page: p.page, pageSize: p.pageSize, total };
});

route(crmRoutes, 'post', '/leads', { summary: 'Create a lead; it is scored and assigned', permission: 'lead.write', status: 201,
  body: z.strictObject({ ...leadFields, owner_id: z.uuid().nullish() }) }, async (req, b) => {
  if (b.owner_id) await checkOwner(pool, req.user, b.owner_id);
  const scored = await scoreLead(b, req.requestId);
  return transaction(async (tx) => {
    const owner = b.owner_id ?? (req.user.role === 'rep' ? req.user.id : await nextOwner(tx, req.user.orgId));
    const lead = await insertLead(tx, req.user.orgId, b, scored, owner);
    if (!lead) throw conflict('DUPLICATE_LEAD', 'A lead with this email already exists.');
    await audit(tx, req, 'lead.created', 'lead', lead.id);
    return showLead(req.user, lead);
  });
});

route(crmRoutes, 'get', '/leads/:id', { summary: 'One lead', permission: 'lead.read' }, async (req) => {
  const lead = await loadOwned(pool, req.user, 'lead', req.params.id as string);
  await audit(pool, req, 'lead.viewed', 'lead', lead.id);
  const owner = await one(pool, 'SELECT name FROM users WHERE id = $1', [lead.owner_id]);
  return { ...showLead(req.user, lead), owner: owner?.name ?? null, canEdit: await editable(req.user, 'lead', lead.id) };
});
export const editable = (user: User, type: 'lead' | 'opportunity', id: string) => loadOwned(pool, user, type, id, { write: true }).then(() => true, () => false);

route(crmRoutes, 'patch', '/leads/:id', { summary: 'Change a lead (send the version you loaded)', permission: 'lead.write',
  body: z.strictObject({ version, name: text().optional(), phone: phone.optional(), company: optionalText().optional(), job_title: optionalText().optional(),
    source: z.enum(leadSources).optional(), status: z.enum(['new', 'contacted', 'qualified', 'unqualified']).optional(), consent: z.boolean().optional(), custom: custom.optional(), owner_id: z.uuid().optional() }) },
async (req, { version: expected, ...raw }) => {
  // Keep only what was really sent, so an absent phone is not turned into an empty one.
  const fields = Object.fromEntries(Object.entries(raw).filter(([k]) => k in req.body)) as typeof raw;
  const before = await loadOwned(pool, req.user, 'lead', req.params.id as string, { write: true });
  if (before.status === 'converted') throw conflict('CONVERTED', 'This lead was already converted.');
  if (hidesPhones(req.user) && fields.phone?.includes('•')) delete fields.phone;
  if (fields.owner_id) await checkOwner(pool, req.user, fields.owner_id);
  const scored = await scoreLead({ ...before, ...fields }, req.requestId);
  return transaction(async (tx) => {
    const lead = await saveChanges(tx, 'leads', req.user.orgId, before.id, expected,
      { ...fields, ...(scored.factors.length && { score: scored.score, score_factors: JSON.stringify(scored.factors) }) });
    await audit(tx, req, 'lead.changed', 'lead', lead.id, { fields: Object.keys(fields) });
    await emit(tx, req.user.orgId, 'lead.updated', lead.id, `v${lead.version}`);
    return showLead(req.user, lead);
  });
});

route(crmRoutes, 'delete', '/leads/:id', { summary: 'Delete a lead', permission: 'lead.write' }, async (req) => {
  await transaction(async (tx) => {
    const lead = await loadOwned(tx, req.user, 'lead', req.params.id as string, { write: true, lock: true });
    await tx.query('UPDATE leads SET deleted_at = now() WHERE id = $1', [lead.id]);
    await audit(tx, req, 'lead.deleted', 'lead', lead.id);
  });
});

route(crmRoutes, 'post', '/leads/:id/convert', { summary: 'Turn a lead into a company, a contact and a deal', permission: 'deal.write', status: 201,
  body: z.strictObject({ dealName: text(), amount: z.number().min(0).max(1e11), closeDate: z.iso.date() }) }, async (req, b) =>
  transaction(async (tx) => {
    const { orgId } = req.user;
    const lead = await loadOwned(tx, req.user, 'lead', req.params.id as string, { write: true, lock: true });
    if (lead.status === 'converted') throw conflict('CONVERTED', 'This lead was already converted.', { opportunityId: lead.converted_opportunity_id });
    const owner = lead.owner_id ?? req.user.id;
    let companyId: string | null = null;
    if (lead.company) {
      await tx.query(`INSERT INTO companies (org_id, owner_id, name) VALUES ($1,$2,$3) ON CONFLICT (org_id, lower(name)) WHERE deleted_at IS NULL DO NOTHING`, [orgId, owner, lead.company]);
      companyId = (await one(tx, 'SELECT id FROM companies WHERE org_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL', [orgId, lead.company])).id;
    }
    // Reuses the contact when this email is already known, so converting never makes duplicates.
    await tx.query(`INSERT INTO contacts (org_id, owner_id, name, email, phone, consent) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (org_id, lower(email)) WHERE deleted_at IS NULL AND email IS NOT NULL DO NOTHING`, [orgId, owner, lead.name, lead.email, lead.phone, lead.consent]);
    const contactId = (await one(tx, 'SELECT id FROM contacts WHERE org_id = $1 AND lower(email) = lower($2) AND deleted_at IS NULL', [orgId, lead.email])).id;
    if (companyId) await tx.query('INSERT INTO contact_companies (org_id, contact_id, company_id, title) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [orgId, contactId, companyId, lead.job_title]);
    const stage = await one(tx, `SELECT s.id, s.pipeline_id FROM stages s WHERE s.org_id = $1 AND s.kind = 'open' ORDER BY s.position LIMIT 1`, [orgId]);
    const deal = await one(tx, `INSERT INTO opportunities (org_id, owner_id, company_id, contact_id, pipeline_id, stage_id, name, amount, close_date)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [orgId, owner, companyId, contactId, stage.pipeline_id, stage.id, b.dealName, b.amount, b.closeDate]);
    await tx.query('INSERT INTO stage_history (org_id, opportunity_id, to_stage, user_id) VALUES ($1,$2,$3,$4)', [orgId, deal.id, stage.id, req.user.id]);
    await tx.query(`UPDATE leads SET status = 'converted', converted_opportunity_id = $2, version = version + 1, updated_at = now() WHERE id = $1`, [lead.id, deal.id]);
    await audit(tx, req, 'lead.converted', 'lead', lead.id, { opportunityId: deal.id });
    return { opportunityId: deal.id, contactId, companyId };
  }));

for (const type of ['lead', 'opportunity'] as const) {
  const base = type === 'lead' ? '/leads' : '/opportunities';
  route(crmRoutes, 'post', `${base}/:id/shares`, { summary: `Let one more person see this ${type}`, permission: type === 'lead' ? 'lead.write' : 'deal.write', body: z.strictObject({ userId: z.uuid() }) }, async (req, b) => {
    const row = await loadOwned(pool, req.user, type, req.params.id as string, { write: true });
    await transaction(async (tx) => {
      await tx.query('INSERT INTO record_shares (org_id, record_type, record_id, user_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [req.user.orgId, type, row.id, b.userId]);
      await audit(tx, req, `${type}.shared`, type, row.id, { with: b.userId });
    });
    return { shared: true };
  });
}

// ───────────── Companies
const companyFields = { name: text(), domain: optionalText(), industry: optionalText(), city: optionalText(), custom: custom.default({}) };
route(crmRoutes, 'get', '/companies', { summary: 'List companies', permission: 'directory.read' }, async (req) => {
  const p = paging(req);
  const args = [req.user.orgId, p.like];
  const where = 'c.org_id = $1 AND c.deleted_at IS NULL AND (c.name ILIKE $2 OR c.industry ILIKE $2 OR c.city ILIKE $2)';
  return {
    data: await many(pool, `SELECT c.id, c.name, c.domain, c.industry, c.city, c.version, (SELECT count(*) FROM contact_companies cc JOIN contacts k ON k.id = cc.contact_id AND k.deleted_at IS NULL WHERE cc.company_id = c.id) AS contacts
      FROM companies c WHERE ${where} ORDER BY c.name, c.id LIMIT $3 OFFSET $4`, [...args, p.pageSize, p.offset]),
    page: p.page, pageSize: p.pageSize, total: (await one(pool, `SELECT count(*) AS n FROM companies c WHERE ${where}`, args)).n,
  };
});
route(crmRoutes, 'post', '/companies', { summary: 'Create a company', permission: 'directory.write', body: z.strictObject(companyFields), status: 201 }, async (req, b) =>
  transaction(async (tx) => {
    const c = await one(tx, `INSERT INTO companies (org_id, owner_id, name, domain, industry, city, custom) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (org_id, lower(name)) WHERE deleted_at IS NULL DO NOTHING RETURNING *`, [req.user.orgId, req.user.id, b.name, b.domain, b.industry, b.city, JSON.stringify(b.custom)]);
    if (!c) throw conflict('DUPLICATE_COMPANY', 'A company with this name already exists.');
    await audit(tx, req, 'company.created', 'company', c.id);
    return c;
  }));
route(crmRoutes, 'get', '/companies/:id', { summary: 'One company with its people and visible deals', permission: 'directory.read' }, async (req) => {
  const c = await one(pool, 'SELECT * FROM companies WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL', [req.params.id, req.user.orgId]);
  if (!c) throw notFound('Company');
  const params: unknown[] = [c.id];
  return {
    ...c, canEdit: can(req.user, 'directory.write'),
    contacts: await many(pool, `SELECT k.id, k.name, k.email, cc.title FROM contact_companies cc JOIN contacts k ON k.id = cc.contact_id AND k.deleted_at IS NULL WHERE cc.company_id = $1 ORDER BY k.name`, [c.id]),
    deals: await many(pool, `SELECT o.id, o.name, s.name AS stage FROM opportunities o JOIN stages s ON s.id = o.stage_id WHERE o.company_id = $1 AND ${scope(req.user, 'opportunity', 'o', params)} ORDER BY o.created_at DESC`, params),
  };
});
route(crmRoutes, 'patch', '/companies/:id', { summary: 'Change a company', permission: 'directory.write',
  body: z.strictObject({ version, name: text().optional(), domain: optionalText().optional(), industry: optionalText().optional(), city: optionalText().optional(), custom: custom.optional() }) }, async (req, { version: v, ...raw }) =>
  transaction(async (tx) => {
    const fields = Object.fromEntries(Object.entries(raw).filter(([k]) => k in req.body));
    if (!(await one(tx, 'SELECT 1 FROM companies WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL', [req.params.id, req.user.orgId]))) throw notFound('Company');
    const c = await saveChanges(tx, 'companies', req.user.orgId, req.params.id as string, v, fields);
    await audit(tx, req, 'company.changed', 'company', c.id, { fields: Object.keys(fields) });
    return c;
  }));
route(crmRoutes, 'delete', '/companies/:id', { summary: 'Delete a company that has no open deals', permission: 'directory.write' }, async (req) => {
  await transaction(async (tx) => {
    const c = await one(tx, 'SELECT id FROM companies WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.user.orgId]);
    if (!c) throw notFound('Company');
    if (await one(tx, `SELECT 1 FROM opportunities WHERE company_id = $1 AND deleted_at IS NULL AND closed_at IS NULL LIMIT 1`, [c.id])) throw conflict('HAS_OPEN_DEALS', 'Close or move the open deals first.');
    await tx.query('UPDATE companies SET deleted_at = now() WHERE id = $1', [c.id]);
    await audit(tx, req, 'company.deleted', 'company', c.id);
  });
});

// ───────────── Contacts
const contactFields = { name: text(), email: email.nullish(), phone, consent: z.boolean().default(false), custom: custom.default({}) };
const showContact = (user: User, c: any) => (hidesPhones(user) ? { ...c, phone: maskPhone(c.phone) } : c);
route(crmRoutes, 'get', '/contacts', { summary: 'List contacts', permission: 'directory.read' }, async (req) => {
  const p = paging(req);
  const args = [req.user.orgId, p.like];
  const where = 'k.org_id = $1 AND k.deleted_at IS NULL AND (k.name ILIKE $2 OR k.email ILIKE $2)';
  const rows = await many(pool, `SELECT k.id, k.name, k.email, k.phone, k.consent, k.version,
      (SELECT string_agg(c.name, ', ' ORDER BY c.name) FROM contact_companies cc JOIN companies c ON c.id = cc.company_id AND c.deleted_at IS NULL WHERE cc.contact_id = k.id) AS companies
    FROM contacts k WHERE ${where} ORDER BY k.name, k.id LIMIT $3 OFFSET $4`, [...args, p.pageSize, p.offset]);
  return { data: rows.map((c) => showContact(req.user, c)), page: p.page, pageSize: p.pageSize, total: (await one(pool, `SELECT count(*) AS n FROM contacts k WHERE ${where}`, args)).n };
});
route(crmRoutes, 'get', '/contacts/duplicates', { summary: 'Pairs of contacts that look like the same person', permission: 'directory.write' }, async (req) => ({
  data: await many(pool, `SELECT a.id AS "keepId", a.name AS "keepName", a.email AS "keepEmail", b.id AS "otherId", b.name AS "otherName", b.email AS "otherEmail",
      CASE WHEN a.phone = b.phone THEN 'Same phone number' ELSE 'Same name' END AS reason
    FROM contacts a JOIN contacts b ON b.org_id = a.org_id AND (a.created_at, a.id) < (b.created_at, b.id) AND (a.phone = b.phone OR lower(a.name) = lower(b.name))
    WHERE a.org_id = $1 AND a.deleted_at IS NULL AND b.deleted_at IS NULL ORDER BY a.name LIMIT 50`, [req.user.orgId]),
}));
route(crmRoutes, 'post', '/contacts', { summary: 'Create a contact', permission: 'directory.write', body: z.strictObject({ ...contactFields, companyId: z.uuid().nullish(), title: optionalText() }), status: 201 }, async (req, b) =>
  transaction(async (tx) => {
    const k = await one(tx, `INSERT INTO contacts (org_id, owner_id, name, email, phone, consent, custom) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (org_id, lower(email)) WHERE deleted_at IS NULL AND email IS NOT NULL DO NOTHING RETURNING *`, [req.user.orgId, req.user.id, b.name, b.email ?? null, b.phone, b.consent, JSON.stringify(b.custom)]);
    if (!k) throw conflict('DUPLICATE_CONTACT', 'A contact with this email already exists.');
    if (b.companyId) await tx.query('INSERT INTO contact_companies (org_id, contact_id, company_id, title) VALUES ($1,$2,$3,$4)', [req.user.orgId, k.id, b.companyId, b.title]);
    await audit(tx, req, 'contact.created', 'contact', k.id);
    return k;
  }));
const findContact = async (db: Db, orgId: string, id: unknown, lock = '') => {
  const k = await one(db, `SELECT * FROM contacts WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL ${lock}`, [id, orgId]);
  if (!k) throw notFound('Contact');
  return k;
};
route(crmRoutes, 'get', '/contacts/:id', { summary: 'One contact with companies and visible deals', permission: 'directory.read' }, async (req) => {
  const k = await findContact(pool, req.user.orgId, req.params.id);
  await audit(pool, req, 'contact.viewed', 'contact', k.id);
  const params: unknown[] = [k.id];
  return {
    ...showContact(req.user, k), canEdit: can(req.user, 'directory.write'),
    companies: await many(pool, `SELECT c.id, c.name, cc.title FROM contact_companies cc JOIN companies c ON c.id = cc.company_id AND c.deleted_at IS NULL WHERE cc.contact_id = $1 ORDER BY c.name`, [k.id]),
    deals: await many(pool, `SELECT o.id, o.name, s.name AS stage FROM opportunities o JOIN stages s ON s.id = o.stage_id WHERE o.contact_id = $1 AND ${scope(req.user, 'opportunity', 'o', params)}`, params),
  };
});
route(crmRoutes, 'patch', '/contacts/:id', { summary: 'Change a contact', permission: 'directory.write',
  body: z.strictObject({ version, name: text().optional(), email: email.nullish(), phone: phone.optional(), consent: z.boolean().optional(), custom: custom.optional() }) }, async (req, { version: v, ...raw }) =>
  transaction(async (tx) => {
    const fields = Object.fromEntries(Object.entries(raw).filter(([k]) => k in req.body));
    await findContact(tx, req.user.orgId, req.params.id);
    const k = await saveChanges(tx, 'contacts', req.user.orgId, req.params.id as string, v, fields);
    await audit(tx, req, 'contact.changed', 'contact', k.id, { fields: Object.keys(fields) });
    return k;
  }));
route(crmRoutes, 'delete', '/contacts/:id', { summary: 'Delete a contact', permission: 'directory.write' }, async (req) => {
  await transaction(async (tx) => {
    const k = await findContact(tx, req.user.orgId, req.params.id, 'FOR UPDATE');
    await tx.query('UPDATE contacts SET deleted_at = now() WHERE id = $1', [k.id]);
    await audit(tx, req, 'contact.deleted', 'contact', k.id);
  });
});
route(crmRoutes, 'put', '/contacts/:id/companies/:companyId', { summary: 'Link a contact to a company', permission: 'directory.write', body: z.strictObject({ title: optionalText() }) }, async (req, b) =>
  transaction(async (tx) => {
    await findContact(tx, req.user.orgId, req.params.id);
    if (!(await one(tx, 'SELECT 1 FROM companies WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL', [req.params.companyId, req.user.orgId]))) throw notFound('Company');
    await tx.query(`INSERT INTO contact_companies (org_id, contact_id, company_id, title) VALUES ($1,$2,$3,$4) ON CONFLICT (contact_id, company_id) DO UPDATE SET title = excluded.title`,
      [req.user.orgId, req.params.id, req.params.companyId, b.title]);
    await audit(tx, req, 'contact.linked', 'contact', req.params.id as string, { companyId: req.params.companyId });
    return { linked: true };
  }));
route(crmRoutes, 'delete', '/contacts/:id/companies/:companyId', { summary: 'Unlink a contact from a company', permission: 'directory.write' }, async (req) => {
  await findContact(pool, req.user.orgId, req.params.id);
  await pool.query('DELETE FROM contact_companies WHERE contact_id = $1 AND company_id = $2 AND org_id = $3', [req.params.id, req.params.companyId, req.user.orgId]);
});
route(crmRoutes, 'post', '/contacts/:id/merge', { summary: 'Merge a duplicate into this contact', permission: 'directory.write', body: z.strictObject({ otherId: z.uuid() }) }, async (req, b) => {
  if (req.params.id === b.otherId) throw new AppError(400, 'SAME_CONTACT', 'Choose two different contacts.');
  return transaction(async (tx) => {
    // Locked in a fixed order, so two merges at once cannot block each other forever.
    await tx.query('SELECT id FROM contacts WHERE org_id = $1 AND id = ANY($2) ORDER BY id FOR UPDATE', [req.user.orgId, [req.params.id, b.otherId]]);
    const keep = await findContact(tx, req.user.orgId, req.params.id);
    const other = await findContact(tx, req.user.orgId, b.otherId);
    await tx.query(`INSERT INTO contact_companies (org_id, contact_id, company_id, title) SELECT org_id, $1, company_id, title FROM contact_companies WHERE contact_id = $2 ON CONFLICT DO NOTHING`, [keep.id, other.id]);
    await tx.query('DELETE FROM contact_companies WHERE contact_id = $1', [other.id]);
    await tx.query('UPDATE activities SET contact_id = $1 WHERE contact_id = $2', [keep.id, other.id]);
    await tx.query('UPDATE opportunities SET contact_id = $1 WHERE contact_id = $2', [keep.id, other.id]);
    await tx.query('UPDATE contacts SET deleted_at = now() WHERE id = $1', [other.id]);
    // Consent survives only if both records had it: the safer choice for the customer.
    await tx.query('UPDATE contacts SET email = coalesce(email, $2), phone = coalesce(phone, $3), consent = consent AND $4, version = version + 1, updated_at = now() WHERE id = $1', [keep.id, other.email, other.phone, other.consent]);
    await audit(tx, req, 'contact.merged', 'contact', keep.id, { from: other.id });
    return { id: keep.id };
  });
});

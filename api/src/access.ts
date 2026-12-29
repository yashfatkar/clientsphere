import { type Db, one } from './db.js';
import { AppError, forbidden, notFound } from './http.js';

export type Role = 'rep' | 'manager' | 'marketing' | 'support' | 'admin';
export type User = { id: string; orgId: string; teamId: string | null; role: Role; name: string; email: string };

/** Who may do what. This table is the only place roles are listed. */
const permissions = {
  'lead.read': ['rep', 'manager', 'marketing', 'admin'],
  'lead.write': ['rep', 'manager', 'marketing', 'admin'],
  'directory.read': ['rep', 'manager', 'marketing', 'support', 'admin'],
  'directory.write': ['rep', 'manager', 'support', 'admin'],
  'deal.read': ['rep', 'manager', 'marketing', 'support', 'admin'],
  'deal.write': ['rep', 'manager', 'admin'],
  'record.assign': ['manager', 'marketing', 'admin'],
  'lead.import': ['manager', 'marketing', 'admin'],
  'automation.manage': ['manager', 'admin'],
  'report.read': ['rep', 'manager', 'admin'],
  'integration.manage': ['admin'],
  'audit.read': ['admin'],
} satisfies Record<string, Role[]>;
export type Permission = keyof typeof permissions;
export const can = (user: User, p: Permission) => (permissions[p] as Role[]).includes(user.role);
export const permissionsOf = (user: User) => (Object.keys(permissions) as Permission[]).filter((p) => can(user, p));

export type Owned = 'lead' | 'opportunity';
export const tableOf = { lead: 'leads', opportunity: 'opportunities' } as const;

/**
 * SQL condition for "rows this person may see" (or change, with write = true).
 * Lists, single records, reports and the assistant all use this one function.
 */
export function scope(user: User, type: Owned, alias: string, params: unknown[], write = false): string {
  if (!can(user, `${type === 'lead' ? 'lead' : 'deal'}.${write ? 'write' : 'read'}`)) return 'false';
  const p = (v: unknown) => `$${params.push(v)}`;
  const org = `${alias}.org_id = ${p(user.orgId)} AND ${alias}.deleted_at IS NULL`;
  if (user.role === 'admin' || user.role === 'marketing' || user.role === 'support') return org;
  const me = p(user.id);
  const rules = [`${alias}.owner_id = ${me}`];
  if (type === 'opportunity')
    rules.push(`EXISTS (SELECT 1 FROM opportunity_team ot WHERE ot.opportunity_id = ${alias}.id AND ot.user_id = ${me})`);
  if (!write)
    rules.push(`EXISTS (SELECT 1 FROM record_shares rs WHERE rs.record_type = '${type}' AND rs.record_id = ${alias}.id AND rs.user_id = ${me})`);
  if (user.role === 'manager')
    rules.push(`${alias}.owner_id IS NULL`, `${alias}.owner_id IN (SELECT id FROM users WHERE org_id = ${alias}.org_id AND team_id = ${p(user.teamId)})`);
  return `${org} AND (${rules.join(' OR ')})`;
}

/** Loads a lead or deal. Unseen records look missing (404); seen-but-read-only ones give 403. */
export async function loadOwned(db: Db, user: User, type: Owned, id: string, opts: { write?: boolean; lock?: boolean } = {}) {
  const load = (write: boolean) => {
    const params: unknown[] = [id];
    const where = scope(user, type, 't', params, write);
    return one(db, `SELECT t.* FROM ${tableOf[type]} t WHERE t.id = $1 AND ${where} ${opts.lock ? 'FOR UPDATE OF t' : ''}`, params);
  };
  const row = await load(Boolean(opts.write));
  if (row) return row;
  if (opts.write && (await load(false))) throw forbidden();
  throw notFound(type === 'lead' ? 'Lead' : 'Deal');
}

/** Checks that `ownerId` is somebody this user is allowed to hand records to. */
export async function checkOwner(db: Db, user: User, ownerId: string) {
  if (ownerId === user.id) return;
  if (!can(user, 'record.assign')) throw forbidden();
  const owner = await one(db, `SELECT team_id FROM users WHERE id = $1 AND org_id = $2 AND active AND role IN ('rep','manager','admin')`, [ownerId, user.orgId]);
  if (!owner) throw new AppError(400, 'INVALID_OWNER', 'Choose an active sales person as the owner.');
  if (user.role === 'manager' && owner.team_id !== user.teamId) throw new AppError(403, 'OTHER_TEAM', 'You can only assign to your own team.');
}

export const maskPhone = (phone: string | null) => (phone ? `${'•'.repeat(Math.max(phone.length - 3, 0))}${phone.slice(-3)}` : phone);
export const hidesAmounts = (user: User) => user.role === 'marketing' || user.role === 'support';
export const hidesPhones = (user: User) => user.role === 'marketing';

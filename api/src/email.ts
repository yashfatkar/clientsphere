import type { Db } from './db.js';
import { one } from './db.js';

type Email = {
  orgId: string; ownerId: string | null; to: string; subject: string; body: string; key: string;
  link: 'lead_id' | 'opportunity_id'; recordId: string; by: string;
};
/**
 * Email sandbox: nothing leaves the app. The message is stored and shown on the timeline.
 * To use a real provider, replace the first INSERT with a call to it. The key makes repeats harmless.
 */
export async function sendSandboxEmail(tx: Db, e: Email) {
  const sent = await one(tx, `INSERT INTO sandbox_emails (org_id, to_email, subject, body, dedupe_key) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (org_id, dedupe_key) DO NOTHING RETURNING id`, [e.orgId, e.to, e.subject, e.body, e.key]);
  if (!sent) return;
  await tx.query(`INSERT INTO activities (org_id, owner_id, type, subject, body, done_at, ${e.link}, created_by, dedupe_key)
    VALUES ($1,$2,'email',$3,$4,now(),$5,$6,$7)`, [e.orgId, e.ownerId, e.subject, e.body, e.recordId, e.by, `mail:${e.key}`]);
}

import { db } from '../config/db.js';

export interface AuditEntry {
  org_id?: string | null;
  actor_type: 'user' | 'agent' | 'system';
  actor_id?: string | null;
  action: string;
  target?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** Append-only audit write. Never updated or deleted (README §7.3). */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  await db
    .insertInto('audit_logs')
    .values({
      org_id: entry.org_id ?? null,
      actor_type: entry.actor_type,
      actor_id: entry.actor_id ?? null,
      action: entry.action,
      target: JSON.stringify(entry.target ?? {}),
      metadata: JSON.stringify(entry.metadata ?? {}),
    })
    .execute();
}

export async function queryAudit(orgId: string, opts: { limit?: number; action?: string } = {}) {
  let q = db
    .selectFrom('audit_logs')
    .selectAll()
    .where('org_id', '=', orgId)
    .orderBy('created_at', 'desc')
    .limit(Math.min(opts.limit ?? 100, 500));
  if (opts.action) q = q.where('action', '=', opts.action);
  return q.execute();
}

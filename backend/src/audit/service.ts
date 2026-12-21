import type { Kysely, Transaction } from 'kysely';
import { db } from '../config/db.js';
import type { Database } from '../db/types.js';

/** A Kysely instance or an open transaction — lets callers write audit rows
 *  inside the same transaction so FK targets created in that tx are visible. */
export type Executor = Kysely<Database> | Transaction<Database>;

export interface AuditEntry {
  org_id?: string | null;
  actor_type: 'user' | 'agent' | 'system';
  actor_id?: string | null;
  action: string;
  target?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** Append-only audit write. Never updated or deleted (docs/ARCHITECTURE.md §7.3). */
export async function writeAudit(entry: AuditEntry, executor: Executor = db): Promise<void> {
  await executor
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

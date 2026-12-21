import { db } from '../config/db.js';
import type { Role } from '@aiops/shared';

/**
 * Action policy evaluation (docs/ARCHITECTURE.md §7.2). A per-org matrix gates remediation by
 * role + action. Default deny: if no explicit allow row exists, the action is
 * denied. `shell` and anything not on the agent allowlist is never representable
 * regardless of policy.
 */
export async function isActionAllowed(orgId: string, role: Role, action: string): Promise<boolean> {
  if (role === 'owner') return true; // owner is unrestricted within its org
  const row = await db
    .selectFrom('action_policies')
    .select('allow')
    .where('org_id', '=', orgId)
    .where('role', '=', role)
    .where('action', '=', action)
    .executeTakeFirst();
  return row?.allow ?? false;
}

/**
 * Pre-approval lookup for auto-remediation (docs/ARCHITECTURE.md §7.4). A row that both
 * allows the action and marks it auto_approve lets the backend execute without
 * waiting for a click. The role on the row is recorded in the audit entry so
 * it is always visible which policy authorized the run.
 */
export async function autoApprovalFor(orgId: string, action: string) {
  return db
    .selectFrom('action_policies')
    .select(['id', 'role', 'action'])
    .where('org_id', '=', orgId)
    .where('action', '=', action)
    .where('allow', '=', true)
    .where('auto_approve', '=', true)
    .orderBy('role')
    .executeTakeFirst();
}

export async function listPolicies(orgId: string) {
  return db
    .selectFrom('action_policies')
    .select(['id', 'role', 'action', 'allow', 'auto_approve'])
    .where('org_id', '=', orgId)
    .orderBy('role')
    .orderBy('action')
    .execute();
}

export async function upsertPolicies(
  orgId: string,
  entries: Array<{ role: Role; action: string; allow: boolean; auto_approve?: boolean }>,
) {
  if (entries.length === 0) return listPolicies(orgId);
  await db
    .insertInto('action_policies')
    .values(
      entries.map((e) => ({
        org_id: orgId,
        role: e.role,
        action: e.action,
        allow: e.allow,
        // Auto-approval only means anything on an allowed action; storing the
        // two independently would let a denied row claim to pre-approve.
        auto_approve: e.allow ? (e.auto_approve ?? false) : false,
      })),
    )
    .onConflict((oc) =>
      oc.columns(['org_id', 'role', 'action']).doUpdateSet((eb) => ({
        allow: eb.ref('excluded.allow'),
        auto_approve: eb.ref('excluded.auto_approve'),
      })),
    )
    .execute();
  return listPolicies(orgId);
}

import { db } from '../config/db.js';
import type { Role } from '@aiops/shared';

/**
 * Action policy evaluation (README §7.2). A per-org matrix gates remediation by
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

export async function listPolicies(orgId: string) {
  return db
    .selectFrom('action_policies')
    .select(['id', 'role', 'action', 'allow'])
    .where('org_id', '=', orgId)
    .orderBy('role')
    .orderBy('action')
    .execute();
}

export async function upsertPolicies(
  orgId: string,
  entries: Array<{ role: Role; action: string; allow: boolean }>,
) {
  if (entries.length === 0) return listPolicies(orgId);
  await db
    .insertInto('action_policies')
    .values(entries.map((e) => ({ org_id: orgId, role: e.role, action: e.action, allow: e.allow })))
    .onConflict((oc) => oc.columns(['org_id', 'role', 'action']).doUpdateSet((eb) => ({ allow: eb.ref('excluded.allow') })))
    .execute();
  return listPolicies(orgId);
}

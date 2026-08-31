import { db } from '../config/db.js';
import { isMutatingAction, type ActionName } from '@aiops/shared';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { writeAudit } from '../audit/service.js';
import { isActionAllowed } from '../policies/service.js';
import { agentGateway } from '../agents/gateway.js';
import { physicalServerId } from '../servers/service.js';
import type { AuthContext } from '../middleware/types.js';

export async function listPending(orgId: string) {
  return db
    .selectFrom('remediation_proposals')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('status', '=', 'pending')
    .orderBy('created_at', 'desc')
    .execute();
}

export async function listActions(orgId: string) {
  return db
    .selectFrom('remediation_proposals')
    .selectAll()
    .where('org_id', '=', orgId)
    .orderBy('created_at', 'desc')
    .limit(200)
    .execute();
}

async function loadPending(orgId: string, id: string) {
  const proposal = await db
    .selectFrom('remediation_proposals')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!proposal) throw notFound('Proposal not found');
  if (proposal.status !== 'pending') throw badRequest(`Proposal is ${proposal.status}, not pending`);
  return proposal;
}

/**
 * The execution guarantee (README §7.4): a mutating action only reaches a server
 * after (a) a stored proposal, (b) a passing policy check, and (c) an explicit
 * human approval recorded in the audit log.
 */
export async function approve(auth: AuthContext, id: string) {
  const proposal = await loadPending(auth.orgId, id);

  if (!isMutatingAction(proposal.action)) throw badRequest('Action is not a mutating proposal');
  if (!(await isActionAllowed(auth.orgId, auth.role, proposal.action))) {
    throw forbidden(`Policy denies ${auth.role} -> ${proposal.action}`);
  }

  const target = proposal.target as { server_id?: string };
  const serverId = target.server_id;
  if (!serverId) throw badRequest('Proposal target missing server_id');

  await db.updateTable('remediation_proposals').set({ status: 'approved' }).where('id', '=', id).execute();
  await writeAudit({
    org_id: auth.orgId,
    actor_type: 'user',
    actor_id: auth.userId,
    action: 'proposal.approved',
    target: { proposal_id: id, server_id: serverId },
    metadata: { action: proposal.action },
  });

  const exec = await db
    .insertInto('action_executions')
    .values({ proposal_id: id, executed_by: auth.userId, server_id: serverId, status: 'started' })
    .returning(['id'])
    .executeTakeFirstOrThrow();

  try {
    const { action, ...args } = proposal.target as Record<string, unknown>;
    void action;
    const target = await physicalServerId(serverId);
    const result = await agentGateway.dispatch(target, proposal.action as ActionName, args);
    await db
      .updateTable('action_executions')
      .set({ status: result.ok ? 'succeeded' : 'failed', result: JSON.stringify(result), finished_at: new Date() })
      .where('id', '=', exec.id)
      .execute();
    await db
      .updateTable('remediation_proposals')
      .set({ status: result.ok ? 'executed' : 'failed' })
      .where('id', '=', id)
      .execute();
    await writeAudit({
      org_id: auth.orgId,
      actor_type: 'user',
      actor_id: auth.userId,
      action: 'action.executed',
      target: { proposal_id: id, server_id: serverId },
      metadata: { ok: result.ok },
    });
    return { status: result.ok ? 'executed' : 'failed', result };
  } catch (err) {
    await db
      .updateTable('action_executions')
      .set({ status: 'failed', result: JSON.stringify({ error: String(err) }), finished_at: new Date() })
      .where('id', '=', exec.id)
      .execute();
    await db.updateTable('remediation_proposals').set({ status: 'failed' }).where('id', '=', id).execute();
    throw err;
  }
}

export async function reject(auth: AuthContext, id: string) {
  await loadPending(auth.orgId, id);
  await db.updateTable('remediation_proposals').set({ status: 'rejected' }).where('id', '=', id).execute();
  await writeAudit({
    org_id: auth.orgId,
    actor_type: 'user',
    actor_id: auth.userId,
    action: 'proposal.rejected',
    target: { proposal_id: id },
  });
  return { status: 'rejected' };
}

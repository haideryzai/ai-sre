import { db } from '../config/db.js';
import { isMutatingAction, type ActionName } from '@aiops/shared';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { writeAudit } from '../audit/service.js';
import { isActionAllowed, autoApprovalFor } from '../policies/service.js';
import { agentGateway } from '../agents/gateway.js';
import { physicalServerId } from '../servers/service.js';
import { logger } from '../config/logger.js';
import { beginVerification, scheduleVerification, skipVerification } from './verification.js';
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

/** Execution history, newest first, joined to the proposal that authorized it. */
export async function listExecutions(orgId: string) {
  return db
    .selectFrom('action_executions')
    .innerJoin('remediation_proposals', 'remediation_proposals.id', 'action_executions.proposal_id')
    .leftJoin('users', 'users.id', 'action_executions.executed_by')
    .leftJoin('action_verifications', 'action_verifications.execution_id', 'action_executions.id')
    .select([
      'action_executions.id',
      'action_executions.proposal_id',
      'action_executions.server_id',
      'action_executions.status',
      'action_executions.result',
      'action_executions.started_at',
      'action_executions.finished_at',
      'remediation_proposals.action',
      'users.email as executed_by_email',
      'action_verifications.status as verification_status',
      'action_verifications.verdict as verification_verdict',
      'action_verifications.summary as verification_summary',
      'action_verifications.before as verification_before',
      'action_verifications.after as verification_after',
      'action_verifications.settle_seconds as verification_settle_seconds',
    ])
    .where('remediation_proposals.org_id', '=', orgId)
    .orderBy('action_executions.started_at', 'desc')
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

type PendingProposal = Awaited<ReturnType<typeof loadPending>>;

/** Who authorized an execution: a person who clicked, or a pre-approval policy. */
type Approver =
  | { kind: 'user'; userId: string }
  | { kind: 'policy'; policyId: string };

/**
 * The execution guarantee (docs/ARCHITECTURE.md §7.4): a mutating action only reaches a server
 * after (a) a stored proposal, (b) a passing policy check, and (c) an explicit
 * human approval recorded in the audit log.
 */
export async function approve(auth: AuthContext, id: string) {
  const proposal = await loadPending(auth.orgId, id);

  if (!isMutatingAction(proposal.action)) throw badRequest('Action is not a mutating proposal');
  if (!(await isActionAllowed(auth.orgId, auth.role, proposal.action))) {
    throw forbidden(`Policy denies ${auth.role} -> ${proposal.action}`);
  }
  return executeProposal(proposal, { kind: 'user', userId: auth.userId });
}

/**
 * Opt-in auto-remediation (docs/ARCHITECTURE.md §7.4). This is a pre-approval policy, not a
 * bypass: the proposal is stored first, the policy is still evaluated, the
 * execution is still dispatched through this one path, and the audit log
 * records that a policy — not a person — authorized it.
 *
 * Failures here are swallowed on purpose: the proposal stays visible in the
 * approval panel, so an auto-remediation that could not run degrades into the
 * ordinary human-approval flow rather than failing the investigation stream.
 */
export async function maybeAutoExecute(orgId: string, proposalId: string): Promise<void> {
  try {
    const proposal = await db
      .selectFrom('remediation_proposals')
      .selectAll()
      .where('org_id', '=', orgId)
      .where('id', '=', proposalId)
      .executeTakeFirst();
    if (!proposal || proposal.status !== 'pending') return;
    if (!isMutatingAction(proposal.action)) return;

    const policy = await autoApprovalFor(orgId, proposal.action);
    if (!policy) return;

    logger.info({ proposalId, action: proposal.action }, 'auto-remediation policy matched');
    await executeProposal(proposal, { kind: 'policy', policyId: policy.id });
  } catch (err) {
    logger.warn({ err, proposalId }, 'auto-remediation failed; proposal left pending');
  }
}

/**
 * Mark approved, record the execution, dispatch to the Remote Agent, record the
 * outcome. Every mutating action that ever reaches a server goes through here.
 */
async function executeProposal(proposal: PendingProposal, approver: Approver) {
  const orgId = proposal.org_id;
  const id = proposal.id;
  const actorId = approver.kind === 'user' ? approver.userId : null;
  const actorType = approver.kind === 'user' ? ('user' as const) : ('system' as const);

  const target = proposal.target as { server_id?: string };
  const serverId = target.server_id;
  if (!serverId) throw badRequest('Proposal target missing server_id');
  // Re-check at execution time: never rely only on validation at creation.
  const owned = await db
    .selectFrom('servers')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', '=', serverId)
    .executeTakeFirst();
  if (!owned) throw forbidden('Proposal target is not in this organization');

  await db.updateTable('remediation_proposals').set({ status: 'approved' }).where('id', '=', id).execute();
  await writeAudit({
    org_id: orgId,
    actor_type: actorType,
    actor_id: actorId,
    action: approver.kind === 'user' ? 'proposal.approved' : 'proposal.auto_approved',
    target: { proposal_id: id, server_id: serverId },
    metadata:
      approver.kind === 'user'
        ? { action: proposal.action }
        : { action: proposal.action, policy_id: approver.policyId },
  });

  const exec = await db
    .insertInto('action_executions')
    .values({ proposal_id: id, executed_by: actorId, server_id: serverId, status: 'started' })
    .returning(['id'])
    .executeTakeFirstOrThrow();

  // Snapshot telemetry BEFORE the action so recovery can be measured, not assumed.
  const verificationId = await beginVerification({
    executionId: exec.id,
    proposalId: id,
    orgId,
    serverId,
  });

  try {
    const { action, ...args } = proposal.target as Record<string, unknown>;
    void action;
    const physical = await physicalServerId(serverId);
    const result = await agentGateway.dispatch(physical, proposal.action as ActionName, args);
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
      org_id: orgId,
      actor_type: actorType,
      actor_id: actorId,
      action: 'action.executed',
      target: { proposal_id: id, server_id: serverId },
      metadata: { ok: result.ok, auto: approver.kind === 'policy' },
    });
    if (result.ok) {
      // "ok" only means the agent ran it. Whether the problem is gone is decided
      // later, from fresh telemetry.
      scheduleVerification(verificationId);
    } else {
      await skipVerification(
        verificationId,
        'The agent reported that the action failed, so nothing was verified. The original evidence is preserved in the investigation; no alternative action was taken.',
      );
    }
    return { status: result.ok ? 'executed' : 'failed', result, verification_id: verificationId };
  } catch (err) {
    await db
      .updateTable('action_executions')
      .set({ status: 'failed', result: JSON.stringify({ error: String(err) }), finished_at: new Date() })
      .where('id', '=', exec.id)
      .execute();
    await db.updateTable('remediation_proposals').set({ status: 'failed' }).where('id', '=', id).execute();
    await skipVerification(
      verificationId,
      'The action could not be dispatched (agent unreachable or error), so nothing was verified. No alternative action was taken.',
    );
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

import { db } from '../config/db.js';
import { notFound } from '../lib/errors.js';
import { writeAudit } from '../audit/service.js';
import { isMutatingAction, type InvestigationStatus } from '@aiops/shared';

export async function createInvestigation(
  orgId: string,
  userId: string,
  input: { question: string; scope?: Record<string, unknown> },
) {
  const inv = await db
    .insertInto('investigations')
    .values({
      org_id: orgId,
      user_id: userId,
      question: input.question,
      scope: JSON.stringify(input.scope ?? {}),
    })
    .returning(['id', 'question', 'scope', 'status', 'created_at'])
    .executeTakeFirstOrThrow();
  await writeAudit({
    org_id: orgId,
    actor_type: 'user',
    actor_id: userId,
    action: 'investigation.started',
    target: { investigation_id: inv.id },
    metadata: { question: input.question },
  });
  return inv;
}

export async function listInvestigations(orgId: string) {
  return db
    .selectFrom('investigations')
    .select(['id', 'question', 'status', 'summary', 'created_at'])
    .where('org_id', '=', orgId)
    .orderBy('created_at', 'desc')
    .limit(100)
    .execute();
}

export async function getInvestigation(orgId: string, id: string) {
  const inv = await db
    .selectFrom('investigations')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!inv) throw notFound('Investigation not found');
  const steps = await db
    .selectFrom('investigation_steps')
    .select(['id', 'type', 'content', 'created_at'])
    .where('investigation_id', '=', id)
    .orderBy('created_at', 'asc')
    .execute();
  return { ...inv, steps };
}

export async function persistStep(
  investigationId: string,
  type: string,
  content: unknown,
): Promise<void> {
  await db
    .insertInto('investigation_steps')
    .values({ investigation_id: investigationId, type, content: JSON.stringify(content ?? {}) })
    .execute();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The engine's output is model-generated, so a proposal is untrusted input: the
 * action must be an allowlisted mutation and the target server must belong to
 * the investigation's org. Returns a reason string when it does not.
 */
export async function proposalProblem(
  orgId: string,
  proposal: { action: string; target?: Record<string, unknown> },
): Promise<string | null> {
  if (!isMutatingAction(proposal.action)) return `'${proposal.action}' is not an allowlisted mutating action`;
  const serverId = proposal.target?.server_id;
  if (typeof serverId !== 'string' || !UUID_RE.test(serverId)) return 'target.server_id missing or malformed';
  const server = await db
    .selectFrom('servers')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', '=', serverId)
    .executeTakeFirst();
  return server ? null : 'target server is not in this organization';
}

/** Stores a proposal, or returns null (and audits) if it fails validation. */
export async function persistProposal(
  orgId: string,
  investigationId: string,
  proposal: { action: string; target: Record<string, unknown>; confidence?: number; rationale?: string },
): Promise<string | null> {
  const problem = await proposalProblem(orgId, proposal);
  if (problem) {
    await writeAudit({
      org_id: orgId,
      actor_type: 'agent',
      action: 'proposal.invalid',
      target: { investigation_id: investigationId },
      metadata: { action: proposal.action, reason: problem },
    });
    return null;
  }
  const row = await db
    .insertInto('remediation_proposals')
    .values({
      org_id: orgId,
      investigation_id: investigationId,
      action: proposal.action,
      target: JSON.stringify(proposal.target ?? {}),
      confidence: proposal.confidence ?? null,
      rationale: proposal.rationale ?? null,
    })
    .returning(['id'])
    .executeTakeFirstOrThrow();
  await writeAudit({
    org_id: orgId,
    actor_type: 'agent',
    action: 'proposal.created',
    target: { proposal_id: row.id, investigation_id: investigationId },
    metadata: { action: proposal.action },
  });
  return row.id;
}

export async function finalizeInvestigation(
  id: string,
  status: InvestigationStatus,
  summary?: string,
): Promise<void> {
  await db
    .updateTable('investigations')
    .set({ status, summary: summary ?? null })
    .where('id', '=', id)
    .execute();
}

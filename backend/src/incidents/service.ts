import { db } from '../config/db.js';
import { notFound } from '../lib/errors.js';
import { writeAudit } from '../audit/service.js';
import type { IncidentDraft, IncidentSeverity, IncidentStatus } from '@aiops/shared';

export interface IncidentFilter {
  status?: IncidentStatus;
  severity?: IncidentSeverity;
  limit?: number;
}

export async function listIncidents(orgId: string, filter: IncidentFilter = {}) {
  let q = db
    .selectFrom('incidents')
    .leftJoin('servers', 'servers.id', 'incidents.server_id')
    .select([
      'incidents.id',
      'incidents.title',
      'incidents.severity',
      'incidents.status',
      'incidents.root_cause',
      'incidents.summary',
      'incidents.server_id',
      'incidents.investigation_id',
      'incidents.resolved_at',
      'incidents.created_at',
      'servers.name as server_name',
    ])
    .where('incidents.org_id', '=', orgId)
    .orderBy('incidents.created_at', 'desc')
    .limit(Math.min(filter.limit ?? 100, 500));
  if (filter.status) q = q.where('incidents.status', '=', filter.status);
  if (filter.severity) q = q.where('incidents.severity', '=', filter.severity);
  return q.execute();
}

export async function countOpen(orgId: string): Promise<number> {
  const row = await db
    .selectFrom('incidents')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('org_id', '=', orgId)
    .where('status', 'in', ['open', 'investigating'])
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

/**
 * Incident detail, joined to the investigation that produced it (docs/ARCHITECTURE.md §4.1:
 * "linked to the investigation that produced it") plus any proposals that came
 * out of that investigation.
 */
export async function getIncident(orgId: string, id: string) {
  const incident = await db
    .selectFrom('incidents')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!incident) throw notFound('Incident not found');

  const investigation = incident.investigation_id
    ? ((await db
        .selectFrom('investigations')
        .select(['id', 'question', 'status', 'summary', 'created_at'])
        .where('id', '=', incident.investigation_id)
        .executeTakeFirst()) ?? null)
    : null;

  const proposals = incident.investigation_id
    ? await db
        .selectFrom('remediation_proposals')
        .select(['id', 'action', 'target', 'confidence', 'rationale', 'status', 'created_at'])
        .where('investigation_id', '=', incident.investigation_id)
        .orderBy('created_at', 'desc')
        .execute()
    : [];

  // The events around the incident are what makes the root cause legible.
  // created_at is a Date at runtime; the column is declared Generated<Timestamp>,
  // which Kysely's Selectable does not unwrap all the way back to Date.
  const openedAt = incident.created_at as unknown as Date;
  const events = await db
    .selectFrom('platform_events')
    .select(['id', 'kind', 'title', 'server_id', 'metadata', 'occurred_at'])
    .where('org_id', '=', orgId)
    .where('occurred_at', '<=', openedAt)
    .orderBy('occurred_at', 'desc')
    .limit(20)
    .execute();

  return { ...incident, investigation, proposals, events };
}

export async function createIncident(
  orgId: string,
  actorId: string | null,
  input: {
    title: string;
    severity?: IncidentSeverity;
    status?: IncidentStatus;
    root_cause?: string;
    summary?: string;
    server_id?: string;
    investigation_id?: string;
  },
) {
  const incident = await db
    .insertInto('incidents')
    .values({
      org_id: orgId,
      title: input.title,
      severity: input.severity ?? 'info',
      status: input.status ?? 'open',
      root_cause: input.root_cause ?? null,
      summary: input.summary ?? null,
      server_id: input.server_id ?? null,
      investigation_id: input.investigation_id ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await writeAudit({
    org_id: orgId,
    actor_type: actorId ? 'user' : 'agent',
    actor_id: actorId,
    action: 'incident.created',
    target: { incident_id: incident.id, investigation_id: input.investigation_id },
    metadata: { severity: incident.severity },
  });
  return incident;
}

/**
 * Create the incident an investigation concluded on. Idempotent: the SSE relay
 * can be re-run on the same investigation, and a unique index keeps one
 * incident per investigation, so a repeat returns the existing row.
 */
export async function createFromInvestigation(
  orgId: string,
  investigationId: string,
  draft: IncidentDraft,
  serverId?: string,
) {
  const existing = await db
    .selectFrom('incidents')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('investigation_id', '=', investigationId)
    .executeTakeFirst();
  if (existing) {
    // A re-run can sharpen the diagnosis; keep the row, refresh the finding.
    if (draft.root_cause && draft.root_cause !== existing.root_cause) {
      await db
        .updateTable('incidents')
        .set({ root_cause: draft.root_cause, severity: draft.severity })
        .where('id', '=', existing.id)
        .execute();
    }
    return existing;
  }
  return createIncident(orgId, null, {
    title: draft.title,
    severity: draft.severity,
    root_cause: draft.root_cause,
    investigation_id: investigationId,
    server_id: serverId,
  });
}

export async function updateIncident(
  orgId: string,
  actorId: string,
  id: string,
  patch: {
    title?: string;
    severity?: IncidentSeverity;
    status?: IncidentStatus;
    root_cause?: string;
    summary?: string;
  },
) {
  const current = await db
    .selectFrom('incidents')
    .select(['id', 'status'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!current) throw notFound('Incident not found');

  // Closing an incident stamps the resolution time; reopening clears it.
  const resolvedAt =
    patch.status === 'resolved'
      ? current.status === 'resolved'
        ? undefined
        : new Date()
      : patch.status
        ? null
        : undefined;

  const updated = await db
    .updateTable('incidents')
    .set({ ...patch, ...(resolvedAt === undefined ? {} : { resolved_at: resolvedAt }) })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow();

  await writeAudit({
    org_id: orgId,
    actor_type: 'user',
    actor_id: actorId,
    action: 'incident.updated',
    target: { incident_id: id },
    metadata: patch as Record<string, unknown>,
  });
  return updated;
}

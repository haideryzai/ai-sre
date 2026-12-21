import { db } from '../config/db.js';
import { writeAudit } from '../audit/service.js';
import type { EventKind } from '@aiops/shared';

/**
 * The deploy / config-change / scale timeline (docs/ARCHITECTURE.md §9, phase 2). CI pipelines
 * POST here; the Root-cause agent reads it back to correlate "what changed"
 * against the metric and log evidence.
 */
export interface EventInput {
  kind: EventKind;
  title: string;
  server_id?: string | null;
  metadata?: Record<string, unknown>;
  occurred_at?: string | Date;
}

export async function recordEvent(
  orgId: string,
  actor: { type: 'user' | 'agent' | 'system'; id?: string | null },
  input: EventInput,
) {
  const row = await db
    .insertInto('platform_events')
    .values({
      org_id: orgId,
      server_id: input.server_id ?? null,
      kind: input.kind,
      title: input.title,
      metadata: JSON.stringify(input.metadata ?? {}),
      occurred_at: input.occurred_at ? new Date(input.occurred_at) : new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await writeAudit({
    org_id: orgId,
    actor_type: actor.type,
    actor_id: actor.id ?? null,
    action: 'event.recorded',
    target: { event_id: row.id, server_id: input.server_id },
    metadata: { kind: input.kind, title: input.title },
  });
  return row;
}

export interface EventQuery {
  server_id?: string;
  kind?: EventKind;
  /** Only events at or after this instant. */
  since?: Date;
  limit?: number;
}

/**
 * Every server row that describes the same physical machine: the row itself,
 * its primary, and every other org's mirror of that primary. An event logged
 * against any of them belongs on all of their timelines.
 */
async function relatedServerIds(serverId: string): Promise<string[]> {
  const row = await db
    .selectFrom('servers')
    .select(['id', 'agent_ref'])
    .where('id', '=', serverId)
    .executeTakeFirst();
  if (!row) return [serverId];
  const primary = row.agent_ref ?? row.id;
  const mirrors = await db
    .selectFrom('servers')
    .select(['id'])
    .where('agent_ref', '=', primary)
    .execute();
  return [...new Set([serverId, primary, ...mirrors.map((m) => m.id)])];
}

export async function listEvents(orgId: string, q: EventQuery = {}) {
  const serverIds = q.server_id ? await relatedServerIds(q.server_id) : null;
  let sel = db
    .selectFrom('platform_events')
    .select(['id', 'kind', 'title', 'server_id', 'metadata', 'occurred_at'])
    .where('org_id', '=', orgId)
    .orderBy('occurred_at', 'desc')
    .limit(Math.min(q.limit ?? 50, 500));
  if (serverIds) sel = sel.where('server_id', 'in', serverIds);
  if (q.kind) sel = sel.where('kind', '=', q.kind);
  if (q.since) sel = sel.where('occurred_at', '>=', q.since);
  return sel.execute();
}

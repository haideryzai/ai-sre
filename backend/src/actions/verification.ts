import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { writeAudit } from '../audit/service.js';
import { physicalServerId } from '../servers/service.js';
import { scopePromQL } from '../metrics/scope.js';
import { computeVerdict, type MetricName, type Snapshot, type Verdict } from './verdict.js';

/**
 * Closed-loop verification (docs/ARCHITECTURE.md §7.4). An action that "ran" is not
 * an action that "worked": after execution we re-measure the server and record
 * what fresh telemetry says. Nothing here can execute anything — it only reads
 * Prometheus and writes a verdict.
 */

// Rates use a short window so the "after" reading reflects the post-action
// state rather than averaging in the minutes before it.
const QUERIES: Record<MetricName, string> = {
  cpu: '100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[30s])) * 100)',
  memory: '100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)',
  // Mounts that are host-shared folders report the host's disk, not the folder.
  disk:
    'max(100 * (1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs|fakeowner|virtiofs|fuse.grpcfuse|9p|osxfs"}' +
    ' / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs|fakeowner|virtiofs|fuse.grpcfuse|9p|osxfs"}))',
};
const UP_QUERY = 'aiops_agent_up';

async function instant(promql: string, seriesId: string): Promise<number | null> {
  const params = new URLSearchParams({ query: scopePromQL(promql, seriesId) });
  const resp = await fetch(`${env.PROMETHEUS_URL}/api/v1/query?${params}`, {
    signal: AbortSignal.timeout(8_000),
  });
  if (!resp.ok) throw new Error(`Prometheus ${resp.status}`);
  const body = (await resp.json()) as { data?: { result?: { value?: [number, string] }[] } };
  const values = (body.data?.result ?? [])
    .map((r) => Number(r.value?.[1]))
    .filter((n) => Number.isFinite(n));
  return values.length ? Math.max(...values) : null;
}

/** Read the server's current CPU / memory / disk and whether its agent reports. */
export async function takeSnapshot(serverId: string): Promise<Snapshot> {
  // Series are labelled with the physical server id; mirror rows borrow it.
  const seriesId = await physicalServerId(serverId);
  const snap: Snapshot = {
    taken_at: new Date().toISOString(),
    metrics: { cpu: null, memory: null, disk: null },
    agent_up: null,
    errors: [],
  };
  for (const [name, q] of Object.entries(QUERIES) as [MetricName, string][]) {
    try {
      snap.metrics[name] = await instant(q, seriesId);
    } catch (err) {
      snap.errors.push(`${name}: ${(err as Error).message}`);
    }
  }
  try {
    snap.agent_up = await instant(UP_QUERY, seriesId);
  } catch (err) {
    snap.errors.push(`agent_up: ${(err as Error).message}`);
  }
  return snap;
}

/** Called just before an approved action is dispatched. */
export async function beginVerification(args: {
  executionId: string;
  proposalId: string;
  orgId: string;
  serverId: string;
}): Promise<string | null> {
  try {
    const before = await takeSnapshot(args.serverId);
    const row = await db
      .insertInto('action_verifications')
      .values({
        execution_id: args.executionId,
        proposal_id: args.proposalId,
        org_id: args.orgId,
        server_id: args.serverId,
        before: JSON.stringify(before),
        settle_seconds: env.VERIFY_SETTLE_SECONDS,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  } catch (err) {
    // Verification must never block or fail the action it observes.
    logger.warn({ err, executionId: args.executionId }, 'could not record a pre-action snapshot');
    return null;
  }
}

/** The action did not run to completion: nothing to verify, evidence is kept. */
export async function skipVerification(verificationId: string | null, reason: string): Promise<void> {
  if (!verificationId) return;
  await db
    .updateTable('action_verifications')
    .set({ status: 'complete', verdict: 'not_run', summary: reason, completed_at: new Date() })
    .where('id', '=', verificationId)
    .execute();
}

/** Re-measure after the settle period, decide, record, and audit. */
export async function completeVerification(verificationId: string): Promise<Verdict | null> {
  const row = await db
    .selectFrom('action_verifications')
    .selectAll()
    .where('id', '=', verificationId)
    .executeTakeFirst();
  if (!row || row.status !== 'pending') return null;

  const before = row.before as Snapshot;
  const after = await takeSnapshot(row.server_id);
  const result = computeVerdict(before, after);

  await db
    .updateTable('action_verifications')
    .set({
      status: 'complete',
      verdict: result.verdict,
      after: JSON.stringify(after),
      summary: result.summary,
      completed_at: new Date(),
    })
    .where('id', '=', verificationId)
    .where('status', '=', 'pending')
    .execute();

  await writeAudit({
    org_id: row.org_id,
    actor_type: 'system',
    action: 'action.verified',
    target: { proposal_id: row.proposal_id, server_id: row.server_id },
    metadata: { verdict: result.verdict, summary: result.summary },
  });

  // A verified recovery moves a linked incident to "mitigated". Closing it as
  // "resolved" stays a human decision.
  if (result.verdict === 'resolved') {
    const proposal = await db
      .selectFrom('remediation_proposals')
      .select('investigation_id')
      .where('id', '=', row.proposal_id)
      .executeTakeFirst();
    if (proposal) {
      const updated = await db
        .updateTable('incidents')
        .set({ status: 'mitigated' })
        .where('org_id', '=', row.org_id)
        .where('investigation_id', '=', proposal.investigation_id)
        .where('status', 'in', ['open', 'investigating'])
        .returning('id')
        .execute();
      for (const inc of updated) {
        await writeAudit({
          org_id: row.org_id,
          actor_type: 'system',
          action: 'incident.mitigated',
          target: { incident_id: inc.id },
          metadata: { reason: 'verified recovery', proposal_id: row.proposal_id },
        });
      }
    }
  }
  return result.verdict;
}

/** Run completeVerification once the settle period has passed. */
export function scheduleVerification(verificationId: string | null, settleSeconds = env.VERIFY_SETTLE_SECONDS): void {
  if (!verificationId) return;
  const timer = setTimeout(() => {
    completeVerification(verificationId).catch((err) =>
      logger.error({ err, verificationId }, 'verification failed'),
    );
  }, settleSeconds * 1000);
  timer.unref();
}

/**
 * After a restart, verifications whose timer was lost are still pending. Finish
 * them with a fresh reading rather than leaving them forever "pending".
 */
export async function resumePendingVerifications(): Promise<number> {
  const pending = await db
    .selectFrom('action_verifications')
    .select(['id', 'created_at', 'settle_seconds'])
    .where('status', '=', 'pending')
    .execute();
  for (const p of pending) {
    const dueMs = new Date(p.created_at as unknown as string).getTime() + p.settle_seconds * 1000 - Date.now();
    scheduleVerification(p.id, Math.max(dueMs, 0) / 1000);
  }
  return pending.length;
}

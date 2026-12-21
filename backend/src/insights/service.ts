import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * Cost / capacity insights (docs/ARCHITECTURE.md §9, phase 5). Deliberately a read-model over
 * Prometheus rather than a new store: the data is already being scraped, and
 * the only thing missing is the arithmetic that turns utilisation into a
 * headroom verdict.
 *
 * A server's monthly cost is whatever the operator recorded on the server row
 * (`labels.monthly_cost`). Without it, the verdict is still useful — only the
 * money column goes missing.
 */

const WINDOW = '7d';

// Utilisation bands. Below `idle` a box is paying for capacity it never uses;
// above `hot` it has no room left for a traffic spike.
const IDLE_PCT = 15;
const HOT_PCT = 80;

export type Verdict = 'over_provisioned' | 'healthy' | 'at_risk' | 'unknown';

export interface ServerInsight {
  server_id: string;
  name: string;
  cpu_avg_pct: number | null;
  cpu_peak_pct: number | null;
  memory_avg_pct: number | null;
  disk_pct: number | null;
  monthly_cost: number | null;
  /** What could be saved by right-sizing an over-provisioned box (rough). */
  potential_saving: number | null;
  verdict: Verdict;
  recommendation: string;
}

async function promScalar(query: string): Promise<number | null> {
  try {
    const params = new URLSearchParams({ query });
    const resp = await fetch(`${env.PROMETHEUS_URL}/api/v1/query?${params}`);
    if (!resp.ok) return null;
    const body = (await resp.json()) as {
      data?: { result?: Array<{ value?: [number, string] }> };
    };
    const raw = body.data?.result?.[0]?.value?.[1];
    if (raw === undefined) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
  } catch (err) {
    logger.warn({ err, query }, 'capacity query failed');
    return null;
  }
}

function verdictFor(cpuAvg: number | null, memAvg: number | null, cpuPeak: number | null): Verdict {
  if (cpuAvg === null && memAvg === null) return 'unknown';
  const peak = cpuPeak ?? cpuAvg ?? 0;
  if (peak >= HOT_PCT || (memAvg ?? 0) >= HOT_PCT) return 'at_risk';
  if ((cpuAvg ?? 100) < IDLE_PCT && (memAvg ?? 100) < IDLE_PCT * 2) return 'over_provisioned';
  return 'healthy';
}

function recommend(v: Verdict, i: Pick<ServerInsight, 'cpu_avg_pct' | 'memory_avg_pct' | 'disk_pct'>): string {
  if ((i.disk_pct ?? 0) >= 85) {
    return `Disk is ${i.disk_pct}% full — reclaim space or grow the volume before it fills.`;
  }
  switch (v) {
    case 'over_provisioned':
      return `Averaging ${i.cpu_avg_pct ?? '—'}% CPU and ${i.memory_avg_pct ?? '—'}% memory over ${WINDOW}. A smaller instance would carry this load.`;
    case 'at_risk':
      return `Peaks are close to saturation (${i.cpu_avg_pct ?? '—'}% avg CPU, ${i.memory_avg_pct ?? '—'}% memory). Scale up or spread the load before the next spike.`;
    case 'healthy':
      return 'Utilisation sits in a comfortable band. No change recommended.';
    default:
      return 'Not enough telemetry yet — the agent needs a full window of samples.';
  }
}

export async function capacityInsights(orgId: string): Promise<{
  window: string;
  servers: ServerInsight[];
  monthly_cost: number;
  potential_saving: number;
}> {
  const servers = await db
    .selectFrom('servers')
    .select(['id', 'name', 'labels', 'agent_ref'])
    .where('org_id', '=', orgId)
    .execute();

  const insights = await Promise.all(
    servers.map(async (s): Promise<ServerInsight> => {
      // Mirror rows carry no series of their own; the physical row's id is the
      // label every sample is tagged with.
      const seriesId = s.agent_ref ?? s.id;
      const sel = `{server_id="${seriesId}"}`;
      const [cpuAvg, cpuPeak, memAvg, disk] = await Promise.all([
        promScalar(`avg_over_time((100 - (avg(rate(node_cpu_seconds_total{mode="idle",server_id="${seriesId}"}[5m])) * 100))[${WINDOW}:5m])`),
        promScalar(`max_over_time((100 - (avg(rate(node_cpu_seconds_total{mode="idle",server_id="${seriesId}"}[5m])) * 100))[${WINDOW}:5m])`),
        promScalar(`avg_over_time((100 * (1 - node_memory_MemAvailable_bytes${sel} / node_memory_MemTotal_bytes${sel}))[${WINDOW}:5m])`),
        promScalar(`max(100 * (1 - node_filesystem_avail_bytes${sel} / node_filesystem_size_bytes${sel}))`),
      ]);

      const labels = (s.labels ?? {}) as { monthly_cost?: number | string };
      const cost = labels.monthly_cost === undefined ? null : Number(labels.monthly_cost);
      const monthlyCost = cost !== null && Number.isFinite(cost) ? cost : null;
      const verdict = verdictFor(cpuAvg, memAvg, cpuPeak);
      // Right-sizing an idle box typically halves it; treat that as the ceiling
      // of what is worth claiming rather than a promise.
      const saving = verdict === 'over_provisioned' && monthlyCost !== null ? Math.round(monthlyCost * 0.5) : null;

      return {
        server_id: s.id,
        name: s.name,
        cpu_avg_pct: cpuAvg,
        cpu_peak_pct: cpuPeak,
        memory_avg_pct: memAvg,
        disk_pct: disk,
        monthly_cost: monthlyCost,
        potential_saving: saving,
        verdict,
        recommendation: recommend(verdict, { cpu_avg_pct: cpuAvg, memory_avg_pct: memAvg, disk_pct: disk }),
      };
    }),
  );

  return {
    window: WINDOW,
    servers: insights,
    monthly_cost: insights.reduce((sum, i) => sum + (i.monthly_cost ?? 0), 0),
    potential_saving: insights.reduce((sum, i) => sum + (i.potential_saving ?? 0), 0),
  };
}

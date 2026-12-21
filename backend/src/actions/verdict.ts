/**
 * Verdict logic for closed-loop verification. Pure: takes two telemetry
 * snapshots, returns what they say about the problem. No I/O, no model.
 *
 * Principle: an action "succeeded" only if telemetry says the abnormal signal is
 * gone. A zero exit code, or an agent saying "ok", is recorded separately and
 * never counts here.
 */
export const WARNING_PCT = 70;
/** A change smaller than this is noise, not recovery or regression. */
export const MATERIAL_DELTA = 5;

export const METRICS = ['cpu', 'memory', 'disk'] as const;
export type MetricName = (typeof METRICS)[number];

export interface Snapshot {
  taken_at: string;
  /** Percent used, or null when it could not be measured. */
  metrics: Record<MetricName, number | null>;
  /** 1 when the server's agent is reporting, 0 when it is not, null if unknown. */
  agent_up: number | null;
  errors: string[];
}

export type Verdict =
  | 'resolved'
  | 'improved'
  | 'unchanged'
  | 'worse'
  | 'inconclusive'
  | 'unavailable'
  | 'not_run';

export interface VerdictResult {
  verdict: Verdict;
  summary: string;
  /** Per-metric before/after, for display. */
  changes: { metric: MetricName; before: number | null; after: number | null; delta: number | null }[];
}

const fmt = (v: number | null) => (v === null ? 'n/a' : `${v.toFixed(1)}%`);

export function computeVerdict(before: Snapshot, after: Snapshot): VerdictResult {
  const changes = METRICS.map((metric) => {
    const b = before.metrics[metric];
    const a = after.metrics[metric];
    return { metric, before: b, after: a, delta: b !== null && a !== null ? a - b : null };
  });
  const table = changes.map((c) => `${c.metric} ${fmt(c.before)} → ${fmt(c.after)}`).join(', ');

  if (after.agent_up !== 1) {
    return {
      verdict: 'unavailable',
      summary: `The server was not reporting telemetry after the action, so recovery cannot be confirmed (${table}).`,
      changes,
    };
  }

  const measurable = changes.filter((c) => c.after !== null);
  if (measurable.length === 0) {
    return { verdict: 'unavailable', summary: 'No metric could be read after the action.', changes };
  }

  // What was wrong before the action?
  const abnormal = changes.filter((c) => c.before !== null && c.before >= WARNING_PCT);
  // Anything that was fine before and is not now is a regression regardless.
  const newlyAbnormal = changes.filter(
    (c) => c.before !== null && c.before < WARNING_PCT && c.after !== null && c.after >= WARNING_PCT,
  );

  if (abnormal.length === 0) {
    if (newlyAbnormal.length > 0) {
      return {
        verdict: 'worse',
        summary: `Nothing was abnormal before, but ${newlyAbnormal.map((c) => c.metric).join(', ')} is above ${WARNING_PCT}% after the action (${table}).`,
        changes,
      };
    }
    return {
      verdict: 'inconclusive',
      summary: `No measured signal was abnormal before the action (${table}), so telemetry cannot show whether it helped.`,
      changes,
    };
  }

  const stillAbnormal = abnormal.filter((c) => c.after === null || c.after >= WARNING_PCT);
  const worsened = [...abnormal, ...newlyAbnormal].filter((c) => c.delta !== null && c.delta >= MATERIAL_DELTA);
  const improved = abnormal.filter((c) => c.delta !== null && c.delta <= -MATERIAL_DELTA);

  if (worsened.length > 0 || newlyAbnormal.length > 0) {
    return {
      verdict: 'worse',
      summary: `Telemetry got worse after the action (${table}).`,
      changes,
    };
  }
  if (stillAbnormal.length === 0) {
    return {
      verdict: 'resolved',
      summary: `${abnormal.map((c) => c.metric).join(', ')} returned below ${WARNING_PCT}% (${table}).`,
      changes,
    };
  }
  if (improved.length > 0) {
    return {
      verdict: 'improved',
      summary: `Improved but still at or above ${WARNING_PCT}%: ${stillAbnormal.map((c) => c.metric).join(', ')} (${table}).`,
      changes,
    };
  }
  return {
    verdict: 'unchanged',
    summary: `The abnormal signal did not change (${table}).`,
    changes,
  };
}

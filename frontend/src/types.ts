// Mirrors shared/src/index.ts contracts. Kept local to avoid cross-package
// build wiring; keep in sync with the backend/agent-engine event shapes.

export type Role = 'owner' | 'admin' | 'engineer' | 'viewer';

export interface AuthResponse {
  access_token: string;
  refresh_token: string;
  user: { id: string; email: string };
  org: { id: string; role: Role };
}

export type AgentNode =
  | 'planner'
  | 'monitoring'
  | 'logs'
  | 'database'
  | 'hypotheses'
  | 'root_cause'
  | 'remediation';

export interface RemediationProposal {
  action: string;
  target: Record<string, unknown>;
  confidence: number;
  rationale: string;
}

export type IncidentSeverity = 'info' | 'minor' | 'major' | 'critical';
export type IncidentStatus = 'open' | 'investigating' | 'mitigated' | 'resolved';

export interface IncidentDraft {
  title: string;
  severity: IncidentSeverity;
  root_cause?: string;
}


export type EvidenceSignal = 'elevated' | 'normal' | 'info' | 'unavailable';

/** One observation the investigation actually made. Observations are written by
 * code from tool output; the model can cite an item but not author one. */
export interface Evidence {
  id: string; // E1, E2, …
  source: 'prometheus' | 'loki' | 'timeline' | 'database' | string;
  server_id: string;
  service?: string | null;
  time_range: { at?: string; window?: string; until?: string };
  query?: string | null;
  observation: string;
  signal: EvidenceSignal;
  status: 'observed' | 'unavailable';
  limitations?: string[];
  metric?: string;
  stream?: string;
}

export type ConfidenceLabel = 'high' | 'medium' | 'low' | 'unsupported';

export interface Hypothesis {
  id: string; // H1, H2, …
  statement: string;
  kind: 'problem' | 'healthy';
  supporting: string[]; // evidence ids
  contradicting: string[];
  /** Heuristic estimate derived from the cited evidence; not a calibrated probability. */
  confidence: { label: ConfidenceLabel; estimate: number; basis: string };
  to_confirm: string;
  notes: string[];
}

export interface HypothesesPayload {
  hypotheses: Hypothesis[];
  limitations: string[];
  note: string;
}

export type StreamEvent =
  | { event: 'step'; data: { node: AgentNode; status: 'running' | 'done' } }
  | { event: 'tool_call'; data: { tool: string; args: Record<string, unknown> } }
  | { event: 'tool_result'; data: { tool: string; ms: number; ok: boolean } }
  | { event: 'token'; data: { text: string } }
  | { event: 'evidence'; data: Evidence }
  | { event: 'hypotheses'; data: HypothesesPayload }
  | { event: 'proposal'; data: RemediationProposal }
  | { event: 'incident'; data: IncidentDraft }
  | { event: 'done'; data: { summary: string } }
  | { event: 'error'; data: { message: string } };

export interface Server {
  id: string;
  name: string;
  hostname?: string | null;
  status?: 'pending' | 'healthy' | 'warning' | 'critical' | 'offline';
  last_seen_at?: string | null;
  // The self-hosted agent labels its own server row { local: true }.
  labels?: { local?: boolean; [k: string]: unknown };
  created_at?: string;
}

export interface Investigation {
  id: string;
  question: string;
  scope: Record<string, unknown>;
  status: 'running' | 'completed' | 'failed';
  summary?: string;
  created_at: string;
}

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';

export interface Proposal {
  id: string;
  investigation_id: string;
  action: string;
  target: Record<string, unknown>;
  confidence: number | null;
  rationale: string | null;
  status: ProposalStatus;
  created_at: string;
}

export type VerificationVerdict =
  | 'resolved' | 'improved' | 'unchanged' | 'worse' | 'inconclusive' | 'unavailable' | 'not_run';

export interface Execution {
  verification_status?: 'pending' | 'complete' | null;
  verification_verdict?: VerificationVerdict | null;
  verification_summary?: string | null;
  verification_settle_seconds?: number | null;
  id: string;
  proposal_id: string;
  server_id: string;
  action: string;
  status: string;
  result: unknown;
  started_at: string;
  finished_at: string | null;
  executed_by_email: string | null;
}

export interface Incident {
  id: string;
  title: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  root_cause: string | null;
  summary: string | null;
  server_id: string | null;
  server_name?: string | null;
  investigation_id: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface IncidentDetail extends Incident {
  investigation: Pick<Investigation, 'id' | 'question' | 'status' | 'summary' | 'created_at'> | null;
  proposals: Proposal[];
  events: PlatformEvent[];
}

export type EventKind = 'deploy' | 'config_change' | 'scale' | 'restart' | 'alert' | 'custom';

export interface PlatformEvent {
  id: string;
  kind: EventKind;
  title: string;
  server_id: string | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
}

export interface Policy {
  id: string;
  role: Role;
  action: string;
  allow: boolean;
  auto_approve: boolean;
}

export interface AuditEntry {
  id: string;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target: Record<string, unknown>;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Member {
  id: string;
  email: string;
  role: Role;
  created_at: string;
}

export interface DbConnection {
  id: string;
  name: string;
  engine: string;
  created_at: string;
}

export interface CapacityInsight {
  server_id: string;
  name: string;
  cpu_avg_pct: number | null;
  cpu_peak_pct: number | null;
  memory_avg_pct: number | null;
  disk_pct: number | null;
  monthly_cost: number | null;
  potential_saving: number | null;
  verdict: 'over_provisioned' | 'healthy' | 'at_risk' | 'unknown';
  recommendation: string;
}

export interface CapacityReport {
  window: string;
  servers: CapacityInsight[];
  monthly_cost: number;
  potential_saving: number;
}

/** Prometheus query response, as returned through the backend proxy. */
export interface PromResponse {
  status: string;
  data: {
    resultType: string;
    result: Array<{
      metric: Record<string, string>;
      value?: [number, string];
      values?: Array<[number, string]>;
    }>;
  };
}

/** Loki query response, as returned through the backend proxy. */
export interface LokiResponse {
  status: string;
  data: {
    resultType: string;
    result: Array<{ stream: Record<string, string>; values: Array<[string, string]> }>;
  };
}

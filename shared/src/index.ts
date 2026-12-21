/**
 * Shared contracts between Backend, Agent Engine, and Frontend.
 * The Agent Engine (Python) mirrors these shapes in agent-engine/app/contracts.py —
 * keep the two in sync.
 */

// ---------------------------------------------------------------------------
// Roles & RBAC
// ---------------------------------------------------------------------------

export const ROLES = ['owner', 'admin', 'engineer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

// ---------------------------------------------------------------------------
// Action allowlist (the ONLY actions a Remote Agent can ever run).
// `kind` separates read tools (auto-run) from mutating tools (proposal+approval).
// ---------------------------------------------------------------------------

export const ACTIONS = {
  // read, on-demand
  get_processes: { kind: 'read' },
  tail_logs: { kind: 'read' },
  // read, on-demand (Kubernetes)
  k8s_get_pods: { kind: 'read' },
  // mutating -> require proposal + approval
  restart_container: { kind: 'mutate' },
  restart_nginx: { kind: 'mutate' },
  clear_temp_files: { kind: 'mutate' },
  scale_service: { kind: 'mutate' },
  kill_process: { kind: 'mutate' },
  // mutating (Kubernetes)
  k8s_rollout_restart: { kind: 'mutate' },
  k8s_scale_deployment: { kind: 'mutate' },
} as const;

export type ActionName = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as ActionName[];

export function isMutatingAction(action: string): action is ActionName {
  return action in ACTIONS && ACTIONS[action as ActionName].kind === 'mutate';
}
export function isReadAction(action: string): action is ActionName {
  return action in ACTIONS && ACTIONS[action as ActionName].kind === 'read';
}

// ---------------------------------------------------------------------------
// Investigation streaming contract (SSE).
// Agent Engine emits these; Backend relays + persists them.
// ---------------------------------------------------------------------------

export type AgentNode =
  | 'planner'
  | 'monitoring'
  | 'logs'
  | 'database'
  | 'hypotheses'
  | 'root_cause'
  | 'remediation';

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

/**
 * An incident the Root-cause agent decided is worth recording. The Backend
 * creates the row and links it to the investigation that produced it.
 */
export interface IncidentDraft {
  title: string;
  severity: IncidentSeverity;
  root_cause?: string;
}

export interface RemediationProposal {
  action: ActionName;
  target: { server_id: string; [k: string]: unknown };
  confidence: number;
  rationale: string;
}

// ---------------------------------------------------------------------------
// Remote Agent command-channel frames (Backend <-> Remote Agent over WS).
// ---------------------------------------------------------------------------

export type CommandFrame = {
  type: 'command';
  id: string; // correlation id
  action: ActionName;
  args: Record<string, unknown>;
};

export type ResultFrame =
  | { type: 'chunk'; id: string; data: string }
  | { type: 'result'; id: string; ok: boolean; data: unknown }
  | { type: 'done'; id: string }
  | { type: 'error'; id: string; message: string };

export type AgentFrame = CommandFrame | ResultFrame | { type: 'ping' } | { type: 'pong' };

// ---------------------------------------------------------------------------
// Platform event timeline (deploys, config changes, scaling) — correlated by
// the Root-cause agent against the metric/log evidence.
// ---------------------------------------------------------------------------

export const EVENT_KINDS = ['deploy', 'config_change', 'scale', 'restart', 'alert', 'custom'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface PlatformEvent {
  id: string;
  kind: EventKind;
  title: string;
  server_id: string | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
}

// Status enums shared with the DB layer
export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
export type IncidentSeverity = 'info' | 'minor' | 'major' | 'critical';
export type IncidentStatus = 'open' | 'investigating' | 'mitigated' | 'resolved';
export const INCIDENT_SEVERITIES: IncidentSeverity[] = ['info', 'minor', 'major', 'critical'];
export const INCIDENT_STATUSES: IncidentStatus[] = ['open', 'investigating', 'mitigated', 'resolved'];
export type InvestigationStatus = 'running' | 'completed' | 'failed';
export type ServerStatus = 'pending' | 'healthy' | 'warning' | 'critical' | 'offline';

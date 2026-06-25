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
  // mutating -> require proposal + approval
  restart_container: { kind: 'mutate' },
  restart_nginx: { kind: 'mutate' },
  clear_temp_files: { kind: 'mutate' },
  scale_service: { kind: 'mutate' },
  kill_process: { kind: 'mutate' },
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
  | 'root_cause'
  | 'remediation';

export type StreamEvent =
  | { event: 'step'; data: { node: AgentNode; status: 'running' | 'done' } }
  | { event: 'tool_call'; data: { tool: string; args: Record<string, unknown> } }
  | { event: 'tool_result'; data: { tool: string; ms: number; ok: boolean } }
  | { event: 'token'; data: { text: string } }
  | { event: 'proposal'; data: RemediationProposal }
  | { event: 'done'; data: { summary: string } }
  | { event: 'error'; data: { message: string } };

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

// Status enums shared with the DB layer
export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
export type InvestigationStatus = 'running' | 'completed' | 'failed';
export type ServerStatus = 'pending' | 'healthy' | 'warning' | 'critical' | 'offline';

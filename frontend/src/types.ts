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
  | 'root_cause'
  | 'remediation';

export interface RemediationProposal {
  action: string;
  target: Record<string, unknown>;
  confidence: number;
  rationale: string;
}

export type StreamEvent =
  | { event: 'step'; data: { node: AgentNode; status: 'running' | 'done' } }
  | { event: 'tool_call'; data: { tool: string; args: Record<string, unknown> } }
  | { event: 'tool_result'; data: { tool: string; ms: number; ok: boolean } }
  | { event: 'token'; data: { text: string } }
  | { event: 'proposal'; data: RemediationProposal }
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

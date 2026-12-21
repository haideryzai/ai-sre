import type { ColumnType, Generated } from 'kysely';
import type {
  Role,
  ProposalStatus,
  InvestigationStatus,
  ServerStatus,
  IncidentSeverity,
  IncidentStatus,
  EventKind,
} from '@aiops/shared';

/**
 * Kysely database interface. Mirrors infra migrations in src/db/migrations.
 * `Generated<T>` = DB-populated on insert; `ColumnType<Select, Insert, Update>`
 * marks created_at as read-only after insert.
 */

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = ColumnType<any, string, string>;

export interface OrganizationsTable {
  id: Generated<string>;
  name: string;
  created_at: Generated<Timestamp>;
}

export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  created_at: Generated<Timestamp>;
}

export interface MembershipsTable {
  id: Generated<string>;
  org_id: string;
  user_id: string;
  role: Role;
  created_at: Generated<Timestamp>;
}

export interface ServersTable {
  id: Generated<string>;
  org_id: string;
  name: string;
  hostname: string | null;
  status: ColumnType<ServerStatus, ServerStatus | undefined, ServerStatus>;
  last_seen_at: Timestamp | null;
  labels: Json;
  // Set on rows that mirror another org's view of the same physical machine.
  // The referenced row owns the agent credentials and the WebSocket.
  agent_ref: string | null;
  created_at: Generated<Timestamp>;
}

export interface AgentCredentialsTable {
  id: Generated<string>;
  server_id: string;
  client_id: string;
  secret_hash: string;
  enrollment_token_hash: string | null;
  enrolled_at: Timestamp | null;
  revoked_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}

export interface InvestigationsTable {
  id: Generated<string>;
  org_id: string;
  user_id: string;
  question: string;
  scope: Json;
  status: ColumnType<InvestigationStatus, InvestigationStatus | undefined, InvestigationStatus>;
  summary: string | null;
  created_at: Generated<Timestamp>;
}

export interface InvestigationStepsTable {
  id: Generated<string>;
  investigation_id: string;
  type: string;
  content: Json;
  created_at: Generated<Timestamp>;
}

export interface ToolCallsTable {
  id: Generated<string>;
  investigation_id: string;
  tool: string;
  args: Json;
  result: Json | null;
  ms: number | null;
  created_at: Generated<Timestamp>;
}

export interface IncidentsTable {
  id: Generated<string>;
  org_id: string;
  title: string;
  severity: ColumnType<IncidentSeverity, IncidentSeverity | undefined, IncidentSeverity>;
  status: ColumnType<IncidentStatus, IncidentStatus | undefined, IncidentStatus>;
  root_cause: string | null;
  summary: string | null;
  server_id: string | null;
  investigation_id: string | null;
  resolved_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}

export interface PlatformEventsTable {
  id: Generated<string>;
  org_id: string;
  server_id: string | null;
  kind: EventKind;
  title: string;
  metadata: Json;
  occurred_at: ColumnType<Date, Date | string | undefined, Date | string>;
  created_at: Generated<Timestamp>;
}

/** Read-only credentials for a customer's own database (docs/ARCHITECTURE.md §3.3). */
export interface DbConnectionsTable {
  id: Generated<string>;
  org_id: string;
  name: string;
  engine: ColumnType<'postgres', 'postgres' | undefined, 'postgres'>;
  dsn: string;
  created_at: Generated<Timestamp>;
  revoked_at: Timestamp | null;
}

export interface RemediationProposalsTable {
  id: Generated<string>;
  org_id: string;
  investigation_id: string;
  action: string;
  target: Json;
  confidence: number | null;
  rationale: string | null;
  status: ColumnType<ProposalStatus, ProposalStatus | undefined, ProposalStatus>;
  created_at: Generated<Timestamp>;
}

export interface ActionExecutionsTable {
  id: Generated<string>;
  proposal_id: string;
  executed_by: string | null;
  server_id: string;
  result: Json | null;
  status: string;
  started_at: Generated<Timestamp>;
  finished_at: Timestamp | null;
}

export type VerificationVerdict =
  | 'resolved' | 'improved' | 'unchanged' | 'worse' | 'inconclusive' | 'unavailable' | 'not_run';

export interface ActionVerificationsTable {
  id: Generated<string>;
  execution_id: string;
  proposal_id: string;
  org_id: string;
  server_id: string;
  status: ColumnType<'pending' | 'complete', 'pending' | 'complete' | undefined, 'pending' | 'complete'>;
  verdict: VerificationVerdict | null;
  before: ColumnType<unknown, string | null | undefined, string | null>;
  after: ColumnType<unknown, string | null | undefined, string | null>;
  summary: string | null;
  settle_seconds: number;
  created_at: Generated<Timestamp>;
  completed_at: Timestamp | null;
}

export interface ActionPoliciesTable {
  id: Generated<string>;
  org_id: string;
  role: Role;
  action: string;
  allow: boolean;
  // Pre-approval (docs/ARCHITECTURE.md §7.4): an allowed action may execute without a human
  // click. Still proposed, still policy-checked, still audited.
  auto_approve: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: Generated<Timestamp>;
}

export interface AuditLogsTable {
  id: Generated<string>;
  org_id: string | null;
  actor_type: string; // user | agent | system
  actor_id: string | null;
  action: string;
  target: Json;
  metadata: Json;
  created_at: Generated<Timestamp>;
}

export interface ApiKeysTable {
  id: Generated<string>;
  org_id: string;
  name: string;
  key_hash: string;
  scopes: Json;
  created_at: Generated<Timestamp>;
  revoked_at: Timestamp | null;
}

export interface RefreshTokensTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}

export interface Database {
  organizations: OrganizationsTable;
  users: UsersTable;
  memberships: MembershipsTable;
  servers: ServersTable;
  agent_credentials: AgentCredentialsTable;
  investigations: InvestigationsTable;
  investigation_steps: InvestigationStepsTable;
  tool_calls: ToolCallsTable;
  incidents: IncidentsTable;
  platform_events: PlatformEventsTable;
  db_connections: DbConnectionsTable;
  remediation_proposals: RemediationProposalsTable;
  action_executions: ActionExecutionsTable;
  action_verifications: ActionVerificationsTable;
  action_policies: ActionPoliciesTable;
  audit_logs: AuditLogsTable;
  api_keys: ApiKeysTable;
  refresh_tokens: RefreshTokensTable;
}

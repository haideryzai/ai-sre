-- Phase 1 schema. gen_random_uuid() is built into PostgreSQL 13+.

CREATE TABLE IF NOT EXISTS organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE,
  password_hash  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner','admin','engineer','viewer')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS servers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name          text NOT NULL,
  hostname      text,
  status        text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','healthy','warning','critical','offline')),
  last_seen_at  timestamptz,
  labels        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_servers_org ON servers(org_id);

CREATE TABLE IF NOT EXISTS agent_credentials (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id              uuid NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  client_id              text NOT NULL UNIQUE,
  secret_hash            text NOT NULL,
  enrollment_token_hash  text,
  enrolled_at            timestamptz,
  revoked_at             timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_creds_server ON agent_credentials(server_id);

CREATE TABLE IF NOT EXISTS investigations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question    text NOT NULL,
  scope       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'running'
                CHECK (status IN ('running','completed','failed')),
  summary     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_investigations_org ON investigations(org_id);

CREATE TABLE IF NOT EXISTS investigation_steps (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id  uuid NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
  type              text NOT NULL,
  content           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_inv_steps_inv ON investigation_steps(investigation_id);

CREATE TABLE IF NOT EXISTS tool_calls (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id  uuid NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
  tool              text NOT NULL,
  args              jsonb NOT NULL DEFAULT '{}'::jsonb,
  result            jsonb,
  ms                integer,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_inv ON tool_calls(investigation_id);

CREATE TABLE IF NOT EXISTS incidents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title             text NOT NULL,
  severity          text NOT NULL DEFAULT 'info',
  status            text NOT NULL DEFAULT 'open',
  root_cause        text,
  investigation_id  uuid REFERENCES investigations(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_incidents_org ON incidents(org_id);

CREATE TABLE IF NOT EXISTS remediation_proposals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  investigation_id  uuid NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
  action            text NOT NULL,
  target            jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence        real,
  rationale         text,
  status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','approved','rejected','executed','failed')),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_proposals_org ON remediation_proposals(org_id);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON remediation_proposals(status);

CREATE TABLE IF NOT EXISTS action_executions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id   uuid NOT NULL REFERENCES remediation_proposals(id) ON DELETE CASCADE,
  executed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  server_id     uuid NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  result        jsonb,
  status        text NOT NULL DEFAULT 'started',
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);

CREATE TABLE IF NOT EXISTS action_policies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner','admin','engineer','viewer')),
  action      text NOT NULL,
  allow       boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, role, action)
);

-- Append-only. No UPDATE/DELETE in app code.
CREATE TABLE IF NOT EXISTS audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES organizations(id) ON DELETE SET NULL,
  actor_type  text NOT NULL,
  actor_id    text,
  action      text NOT NULL,
  target      jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_logs(org_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS api_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL,
  key_hash    text NOT NULL,
  scopes      jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

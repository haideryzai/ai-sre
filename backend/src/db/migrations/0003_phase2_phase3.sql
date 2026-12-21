-- Phase 2/3/4 schema.
--
-- 1. platform_events  — the deploy/config/scale timeline the Root-cause agent
--    correlates against metrics and logs.
-- 2. db_connections   — read-only credentials for a customer's own databases,
--    queried by the Database agent. Stored here, never in the Agent Engine:
--    the backend stays the only holder of customer credentials.
-- 3. action_policies.auto_approve — opt-in auto-remediation (docs/ARCHITECTURE.md §7.4). It
--    is a pre-approval policy, not a bypass: the proposal, the policy check and
--    the audit trail all still happen.
-- 4. incidents severity/status are constrained to the shared enums.

CREATE TABLE IF NOT EXISTS platform_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  server_id    uuid REFERENCES servers(id) ON DELETE SET NULL,
  kind         text NOT NULL
                 CHECK (kind IN ('deploy','config_change','scale','restart','alert','custom')),
  title        text NOT NULL,
  metadata     jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_events_org_time ON platform_events(org_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_server ON platform_events(server_id);

CREATE TABLE IF NOT EXISTS db_connections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL,
  engine      text NOT NULL DEFAULT 'postgres' CHECK (engine IN ('postgres')),
  dsn         text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  UNIQUE (org_id, name)
);
CREATE INDEX IF NOT EXISTS idx_db_connections_org ON db_connections(org_id);

ALTER TABLE action_policies ADD COLUMN IF NOT EXISTS auto_approve boolean NOT NULL DEFAULT false;

-- Incidents gained a lifecycle; align the existing free-text columns with the
-- enums in shared/src/index.ts.
UPDATE incidents SET severity = 'info' WHERE severity NOT IN ('info','minor','major','critical');
UPDATE incidents SET status = 'open' WHERE status NOT IN ('open','investigating','mitigated','resolved');
ALTER TABLE incidents
  DROP CONSTRAINT IF EXISTS incidents_severity_check,
  DROP CONSTRAINT IF EXISTS incidents_status_check,
  ADD CONSTRAINT incidents_severity_check CHECK (severity IN ('info','minor','major','critical')),
  ADD CONSTRAINT incidents_status_check CHECK (status IN ('open','investigating','mitigated','resolved'));
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS server_id uuid REFERENCES servers(id) ON DELETE SET NULL;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS summary text;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(org_id, status);

-- One incident per investigation: the relay is at-least-once, so re-running a
-- stream must not fan out duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_investigation ON incidents(investigation_id)
  WHERE investigation_id IS NOT NULL;

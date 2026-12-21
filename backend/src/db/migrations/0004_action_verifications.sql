-- Closed-loop verification: after an approved action runs, re-measure the
-- server's telemetry and record whether the problem actually went away.
-- "The command exited 0" is stored on action_executions; this table records
-- what fresh telemetry says. Idempotent like the other migrations.

CREATE TABLE IF NOT EXISTS action_verifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id    uuid NOT NULL UNIQUE REFERENCES action_executions(id) ON DELETE CASCADE,
  proposal_id     uuid NOT NULL REFERENCES remediation_proposals(id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  server_id       uuid NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','complete')),
  verdict         text CHECK (verdict IN ('resolved','improved','unchanged','worse','inconclusive','unavailable','not_run')),
  before          jsonb,
  after           jsonb,
  summary         text,
  settle_seconds  integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_action_verifications_org ON action_verifications(org_id);
CREATE INDEX IF NOT EXISTS idx_action_verifications_pending ON action_verifications(status) WHERE status = 'pending';

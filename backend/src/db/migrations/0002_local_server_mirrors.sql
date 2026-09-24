-- A self-hosted install exposes the box it runs on to every organization in the
-- database. One row per org is required because servers are org-scoped, but only
-- one of them owns the agent connection and its credentials: the others mirror
-- it via agent_ref. Dispatch and telemetry resolve a mirror to its primary.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS agent_ref uuid REFERENCES servers(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_servers_agent_ref ON servers(agent_ref);

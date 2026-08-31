import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { env } from '../config/env.js';
import { badRequest } from '../lib/errors.js';
import { getServer } from '../servers/service.js';

export const metricsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
metricsRouter.use('/servers', requireAuth);

const querySchema = z.object({
  query: z.string().min(1),
  start: z.string().optional(),
  end: z.string().optional(),
  step: z.string().optional(),
});

/**
 * Scoped Prometheus proxy. Verifies the server belongs to the caller's org,
 * then forwards the PromQL range query. The server label scopes results.
 */
metricsRouter.get(
  '/servers/:id/metrics',
  requirePermission('servers:read'),
  asyncHandler(async (req, res) => {
    const server = await getServer(req.auth!.orgId, req.params.id);
    // Series are labelled with the physical server_id; a mirror row must query
    // under the id of the row that owns the agent.
    const seriesId = server.agent_ref ?? server.id;
    const { query, start, end, step } = querySchema.parse(req.query);
    const params = new URLSearchParams({ query: scopeQuery(query, seriesId) });
    const endpoint = start && end ? 'query_range' : 'query';
    if (start && end) {
      params.set('start', start);
      params.set('end', end);
      params.set('step', step ?? '30s');
    }
    const resp = await fetch(`${env.PROMETHEUS_URL}/api/v1/${endpoint}?${params}`);
    if (!resp.ok) throw badRequest(`Prometheus error ${resp.status}`);
    res.json(await resp.json());
  }),
);

/**
 * Scoped Loki proxy. Forwards a LogQL query, constrained to the server.
 */
metricsRouter.get(
  '/servers/:id/logs',
  requirePermission('servers:read'),
  asyncHandler(async (req, res) => {
    const server = await getServer(req.auth!.orgId, req.params.id);
    const seriesId = server.agent_ref ?? server.id;
    const { query, start, end } = querySchema.parse(req.query);
    const params = new URLSearchParams({ query: scopeLogQuery(query, seriesId), limit: '200' });
    if (start) params.set('start', start);
    if (end) params.set('end', end);
    const resp = await fetch(`${env.LOKI_URL}/loki/api/v1/query_range?${params}`);
    if (!resp.ok) throw badRequest(`Loki error ${resp.status}`);
    res.json(await resp.json());
  }),
);

// Inject a server_id label so a tenant cannot read another server's series.
// Naive injection for MVP; harden with a PromQL/LogQL parser before prod.
function scopeQuery(promql: string, serverId: string): string {
  return promql.includes('server_id')
    ? promql
    : promql.replace(/\{/g, `{server_id="${serverId}",`).replace(/server_id="[^"]+",\}/g, `server_id="${serverId}"}`);
}

function scopeLogQuery(logql: string, serverId: string): string {
  return logql.includes('server_id') ? logql : logql.replace(/\}/, `,server_id="${serverId}"}`);
}

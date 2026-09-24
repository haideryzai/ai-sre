import { Router } from 'express';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { env } from '../config/env.js';

export const settingsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
settingsRouter.use('/settings', requireAuth);

/**
 * Which LLM the Agent Engine is actually using. Read from the engine rather
 * than from this service's own config, because the engine falls back to the
 * mock provider when a key is missing and the truth of that only exists there.
 * Keys are never returned — only the provider name and the model.
 */
settingsRouter.get(
  '/settings/llm',
  requirePermission('policies:read'),
  asyncHandler(async (_req, res) => {
    try {
      const resp = await fetch(`${env.AGENT_ENGINE_URL}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!resp.ok) throw new Error(`engine responded ${resp.status}`);
      const body = (await resp.json()) as { provider?: string; status?: string };
      res.json({ reachable: true, provider: body.provider ?? 'unknown', status: body.status });
    } catch (err) {
      res.json({ reachable: false, error: err instanceof Error ? err.message : String(err) });
    }
  }),
);

/** What the deployment supports, so the UI does not have to guess. */
settingsRouter.get(
  '/settings/platform',
  requirePermission('policies:read'),
  asyncHandler(async (_req, res) => {
    res.json({
      multi_instance: !!env.REDIS_URL,
      mtls_required: env.AGENT_MTLS_REQUIRED,
      prometheus_url: env.PROMETHEUS_URL,
      loki_url: env.LOKI_URL,
    });
  }),
);

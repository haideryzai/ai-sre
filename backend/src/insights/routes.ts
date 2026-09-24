import { Router } from 'express';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { capacityInsights } from './service.js';

export const insightsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
insightsRouter.use('/insights', requireAuth);

insightsRouter.get(
  '/insights/capacity',
  requirePermission('servers:read'),
  asyncHandler(async (req, res) => {
    res.json(await capacityInsights(req.auth!.orgId));
  }),
);

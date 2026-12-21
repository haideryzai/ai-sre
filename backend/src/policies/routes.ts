import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { writeAudit } from '../audit/service.js';
import { listPolicies, upsertPolicies } from './service.js';

export const policiesRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
policiesRouter.use('/policies', requireAuth);

policiesRouter.get(
  '/policies',
  requirePermission('policies:read'),
  asyncHandler(async (req, res) => {
    res.json(await listPolicies(req.auth!.orgId));
  }),
);

const putSchema = z.object({
  policies: z.array(
    z.object({
      role: z.enum(['owner', 'admin', 'engineer', 'viewer']),
      action: z.string().min(1),
      allow: z.boolean(),
      // Opt-in pre-approval; ignored unless allow is true (docs/ARCHITECTURE.md §7.4).
      auto_approve: z.boolean().optional(),
    }),
  ),
});

policiesRouter.put(
  '/policies',
  requirePermission('policies:write'),
  asyncHandler(async (req, res) => {
    const { policies } = putSchema.parse(req.body);
    const updated = await upsertPolicies(req.auth!.orgId, policies);
    await writeAudit({
      org_id: req.auth!.orgId,
      actor_type: 'user',
      actor_id: req.auth!.userId,
      action: 'policy.updated',
      target: {},
      metadata: { count: policies.length },
    });
    res.json(updated);
  }),
);

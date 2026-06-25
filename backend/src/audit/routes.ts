import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { queryAudit } from './service.js';

export const auditRouter = Router();

auditRouter.use(requireAuth);

const querySchema = z.object({
  limit: z.coerce.number().min(1).max(500).optional(),
  action: z.string().optional(),
});

auditRouter.get(
  '/audit',
  requirePermission('audit:read'),
  asyncHandler(async (req, res) => {
    const { limit, action } = querySchema.parse(req.query);
    res.json(await queryAudit(req.auth!.orgId, { limit, action }));
  }),
);

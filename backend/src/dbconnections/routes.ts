import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import * as svc from './service.js';

export const dbConnectionsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
dbConnectionsRouter.use('/db-connections', requireAuth);

const createSchema = z.object({ name: z.string().min(1), dsn: z.string().min(1) });

// DSNs are write-only over the API: they go in, they never come back out.
dbConnectionsRouter.get(
  '/db-connections',
  requirePermission('policies:read'),
  asyncHandler(async (req, res) => {
    res.json(await svc.listConnections(req.auth!.orgId));
  }),
);

dbConnectionsRouter.post(
  '/db-connections',
  requirePermission('policies:write'),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    res.status(201).json(await svc.createConnection(req.auth!.orgId, req.auth!.userId, body));
  }),
);

dbConnectionsRouter.delete(
  '/db-connections/:id',
  requirePermission('policies:write'),
  asyncHandler(async (req, res) => {
    res.json(await svc.revokeConnection(req.auth!.orgId, req.auth!.userId, req.params.id));
  }),
);

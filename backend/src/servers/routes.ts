import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import * as servers from './service.js';

export const serversRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
serversRouter.use('/servers', requireAuth);

serversRouter.get(
  '/servers',
  requirePermission('servers:read'),
  asyncHandler(async (req, res) => {
    res.json(await servers.listServers(req.auth!.orgId));
  }),
);

const createSchema = z.object({
  name: z.string().min(1),
  hostname: z.string().optional(),
  labels: z.record(z.unknown()).optional(),
});

serversRouter.post(
  '/servers',
  requirePermission('servers:write'),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    res.status(201).json(await servers.createServer(req.auth!.orgId, req.auth!.userId, body));
  }),
);

serversRouter.get(
  '/servers/:id',
  requirePermission('servers:read'),
  asyncHandler(async (req, res) => {
    res.json(await servers.getServer(req.auth!.orgId, req.params.id));
  }),
);

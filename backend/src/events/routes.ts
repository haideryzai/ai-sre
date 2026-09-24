import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import * as svc from './service.js';

export const eventsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
eventsRouter.use('/events', requireAuth);

const kind = z.enum(['deploy', 'config_change', 'scale', 'restart', 'alert', 'custom']);

const createSchema = z.object({
  kind: kind.default('deploy'),
  title: z.string().min(1),
  server_id: z.string().uuid().optional(),
  metadata: z.record(z.unknown()).optional(),
  occurred_at: z.string().datetime().optional(),
});

const listSchema = z.object({
  server_id: z.string().uuid().optional(),
  kind: kind.optional(),
  since: z.string().datetime().optional(),
  limit: z.coerce.number().int().positive().optional(),
});

eventsRouter.get(
  '/events',
  requirePermission('incidents:read'),
  asyncHandler(async (req, res) => {
    const q = listSchema.parse(req.query);
    res.json(
      await svc.listEvents(req.auth!.orgId, {
        server_id: q.server_id,
        kind: q.kind,
        since: q.since ? new Date(q.since) : undefined,
        limit: q.limit,
      }),
    );
  }),
);

// Deploy notifications come from CI, so this is the one write an `engineer`
// role is expected to automate against.
eventsRouter.post(
  '/events',
  requirePermission('incidents:write'),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    const row = await svc.recordEvent(
      req.auth!.orgId,
      { type: 'user', id: req.auth!.userId },
      body,
    );
    res.status(201).json(row);
  }),
);

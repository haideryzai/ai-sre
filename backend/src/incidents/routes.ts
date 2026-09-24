import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import * as svc from './service.js';

export const incidentsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
incidentsRouter.use('/incidents', requireAuth);

const severity = z.enum(['info', 'minor', 'major', 'critical']);
const status = z.enum(['open', 'investigating', 'mitigated', 'resolved']);

const listSchema = z.object({
  status: status.optional(),
  severity: severity.optional(),
  limit: z.coerce.number().int().positive().optional(),
});

const createSchema = z.object({
  title: z.string().min(1),
  severity: severity.optional(),
  status: status.optional(),
  root_cause: z.string().optional(),
  summary: z.string().optional(),
  server_id: z.string().uuid().optional(),
  investigation_id: z.string().uuid().optional(),
});

const patchSchema = createSchema
  .pick({ title: true, severity: true, status: true, root_cause: true, summary: true })
  .partial();

incidentsRouter.get(
  '/incidents',
  requirePermission('incidents:read'),
  asyncHandler(async (req, res) => {
    res.json(await svc.listIncidents(req.auth!.orgId, listSchema.parse(req.query)));
  }),
);

incidentsRouter.post(
  '/incidents',
  requirePermission('incidents:write'),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    res.status(201).json(await svc.createIncident(req.auth!.orgId, req.auth!.userId, body));
  }),
);

incidentsRouter.get(
  '/incidents/:id',
  requirePermission('incidents:read'),
  asyncHandler(async (req, res) => {
    res.json(await svc.getIncident(req.auth!.orgId, req.params.id));
  }),
);

incidentsRouter.patch(
  '/incidents/:id',
  requirePermission('incidents:write'),
  asyncHandler(async (req, res) => {
    const patch = patchSchema.parse(req.body);
    res.json(await svc.updateIncident(req.auth!.orgId, req.auth!.userId, req.params.id, patch));
  }),
);

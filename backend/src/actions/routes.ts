import { Router } from 'express';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import * as actions from './service.js';

export const actionsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
actionsRouter.use('/actions', requireAuth);

actionsRouter.get(
  '/actions/pending',
  requirePermission('actions:read'),
  asyncHandler(async (req, res) => {
    res.json(await actions.listPending(req.auth!.orgId));
  }),
);

actionsRouter.get(
  '/actions',
  requirePermission('actions:read'),
  asyncHandler(async (req, res) => {
    res.json(await actions.listActions(req.auth!.orgId));
  }),
);

actionsRouter.get(
  '/actions/executions',
  requirePermission('actions:read'),
  asyncHandler(async (req, res) => {
    res.json(await actions.listExecutions(req.auth!.orgId));
  }),
);

actionsRouter.post(
  '/actions/:id/approve',
  requirePermission('actions:approve'),
  asyncHandler(async (req, res) => {
    res.json(await actions.approve(req.auth!, req.params.id));
  }),
);

actionsRouter.post(
  '/actions/:id/reject',
  requirePermission('actions:approve'),
  asyncHandler(async (req, res) => {
    res.json(await actions.reject(req.auth!, req.params.id));
  }),
);

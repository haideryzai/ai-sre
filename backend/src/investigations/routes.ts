import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { initSse, sendSse } from '../lib/sse.js';
import { logger } from '../config/logger.js';
import { investigate } from './agentClient.js';
import * as svc from './service.js';
import { maybeAutoExecute } from '../actions/service.js';
import { createFromInvestigation } from '../incidents/service.js';
import type { IncidentDraft, RemediationProposal } from '@aiops/shared';

export const investigationsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
investigationsRouter.use('/investigations', requireAuth);

const createSchema = z.object({
  question: z.string().min(1),
  scope: z.record(z.unknown()).optional(),
});

investigationsRouter.post(
  '/investigations',
  requirePermission('investigations:write'),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    const inv = await svc.createInvestigation(req.auth!.orgId, req.auth!.userId, body);
    res.status(201).json(inv);
  }),
);

investigationsRouter.get(
  '/investigations',
  requirePermission('investigations:read'),
  asyncHandler(async (req, res) => {
    res.json(await svc.listInvestigations(req.auth!.orgId));
  }),
);

investigationsRouter.get(
  '/investigations/:id',
  requirePermission('investigations:read'),
  asyncHandler(async (req, res) => {
    res.json(await svc.getInvestigation(req.auth!.orgId, req.params.id));
  }),
);

/**
 * SSE relay: opens a stream to the client, drives the Agent Engine investigation,
 * forwards each typed event, and persists steps/proposals as they arrive.
 */
investigationsRouter.get(
  '/investigations/:id/stream',
  requirePermission('investigations:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.orgId;
    const inv = await svc.getInvestigation(orgId, req.params.id);

    initSse(res);
    const abort = new AbortController();
    req.on('close', () => abort.abort());

    try {
      for await (const evt of investigate(
        {
          investigation_id: inv.id,
          org_id: orgId,
          question: inv.question,
          scope: (inv.scope as Record<string, unknown>) ?? {},
        },
        abort.signal,
      )) {
        sendSse(res, evt.event, evt.data);

        // Persist as we relay.
        if (evt.event === 'proposal') {
          const proposalId = await svc.persistProposal(orgId, inv.id, evt.data as RemediationProposal);
          // Nothing executes here unless the org opted into a pre-approval
          // policy for this action; otherwise it waits in the approval panel.
          if (proposalId) await maybeAutoExecute(orgId, proposalId);
        } else if (evt.event === 'incident') {
          const draft = evt.data as IncidentDraft;
          const scope = (inv.scope as { server_id?: string }) ?? {};
          await createFromInvestigation(orgId, inv.id, draft, scope.server_id);
          await svc.persistStep(inv.id, evt.event, evt.data);
        } else if (evt.event === 'done') {
          const summary = (evt.data as { summary?: string })?.summary ?? '';
          await svc.finalizeInvestigation(inv.id, 'completed', summary);
        } else if (evt.event !== 'token') {
          // persist structural steps (skip noisy token deltas)
          await svc.persistStep(inv.id, evt.event, evt.data);
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        logger.error({ err, investigationId: inv.id }, 'investigation stream failed');
        sendSse(res, 'error', { message: 'Investigation failed' });
        await svc.finalizeInvestigation(inv.id, 'failed');
      }
    } finally {
      res.end();
    }
  }),
);

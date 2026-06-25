import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireInternal } from '../middleware/internalAuth.js';
import { isReadAction, ACTION_NAMES, type ActionName } from '@aiops/shared';
import { badRequest, forbidden } from '../lib/errors.js';
import { agentGateway } from '../agents/gateway.js';
import { persistStep } from '../investigations/service.js';
import { writeAudit } from '../audit/service.js';

export const internalRouter = Router();

internalRouter.use(requireInternal);

const dispatchSchema = z.object({
  server_id: z.string().min(1),
  tool: z.enum(ACTION_NAMES as [ActionName, ...ActionName[]]),
  args: z.record(z.unknown()).default({}),
  investigation_id: z.string().optional(),
});

/**
 * Active-tool dispatch for the Agent Engine. Structurally read-only: mutating
 * tools are rejected here — they can only flow through the proposal + approval
 * path (README §3.3). This is enforced in code, not by prompt.
 */
internalRouter.post(
  '/internal/tools/dispatch',
  asyncHandler(async (req, res) => {
    const { server_id, tool, args, investigation_id } = dispatchSchema.parse(req.body);
    if (!isReadAction(tool)) {
      throw forbidden(`'${tool}' is mutating; route it through a remediation proposal`);
    }
    const result = await agentGateway.dispatch(server_id, tool, args);
    await writeAudit({
      actor_type: 'agent',
      action: 'tool.dispatched',
      target: { server_id, tool },
      metadata: { investigation_id },
    });
    res.json(result);
  }),
);

const stepSchema = z.object({
  type: z.string().min(1),
  content: z.unknown(),
});

/** The Agent Engine may persist reasoning steps directly (alt to SSE relay). */
internalRouter.post(
  '/internal/investigations/:id/steps',
  asyncHandler(async (req, res) => {
    const { type, content } = stepSchema.parse(req.body);
    if (!req.params.id) throw badRequest('Missing investigation id');
    await persistStep(req.params.id, type, content);
    res.status(201).json({ ok: true });
  }),
);

import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireInternal } from '../middleware/internalAuth.js';
import { isReadAction, ACTION_NAMES, type ActionName } from '@aiops/shared';
import { badRequest, forbidden } from '../lib/errors.js';
import { agentGateway } from '../agents/gateway.js';
import * as servers from '../servers/service.js';
import { persistStep } from '../investigations/service.js';
import { writeAudit } from '../audit/service.js';
import * as events from '../events/service.js';
import * as dbConnections from '../dbconnections/service.js';

export const internalRouter = Router();

// requireInternal is attached per route, not with router.use(): this router is
// mounted at '/', so router-level middleware would run for every request that
// reaches it — including the user-facing routes mounted after it.

const dispatchSchema = z.object({
  org_id: z.string().uuid(),
  server_id: z.string().min(1),
  tool: z.enum(ACTION_NAMES as [ActionName, ...ActionName[]]),
  args: z.record(z.unknown()).default({}),
  investigation_id: z.string().optional(),
});

/**
 * Active-tool dispatch for the Agent Engine. Structurally read-only: mutating
 * tools are rejected here — they can only flow through the proposal + approval
 * path (docs/ARCHITECTURE.md §3.3). This is enforced in code, not by prompt.
 */
internalRouter.post(
  '/internal/tools/dispatch',
  requireInternal,
  asyncHandler(async (req, res) => {
    const { org_id, server_id, tool, args, investigation_id } = dispatchSchema.parse(req.body);
    // The engine acts for one org; it may only reach that org's servers.
    await servers.getServer(org_id, server_id);
    if (!isReadAction(tool)) {
      throw forbidden(`'${tool}' is mutating; route it through a remediation proposal`);
    }
    // A mirror row has no socket of its own — dispatch to the row that owns the
    // agent connection.
    const target = await servers.physicalServerId(server_id);
    const result = await agentGateway.dispatch(target, tool, args);
    await writeAudit({
      org_id,
      actor_type: 'agent',
      action: 'tool.dispatched',
      target: { server_id, tool },
      metadata: { investigation_id },
    });
    res.json(result);
  }),
);

const bootstrapSchema = z.object({
  name: z.string().min(1),
  hostname: z.string().optional(),
});

/**
 * Self-hosted agent bootstrap. The agent bundled in docker-compose.yml runs on
 * the same host as the backend and holds INTERNAL_API_SECRET, so it can claim
 * the local server row without an operator pasting an enrollment token.
 * Agents on *other* servers still go through POST /agents/enroll.
 */
internalRouter.post(
  '/internal/agents/bootstrap',
  requireInternal,
  asyncHandler(async (req, res) => {
    const body = bootstrapSchema.parse(req.body);
    res.status(201).json(await servers.bootstrapLocal(body));
  }),
);

const stepSchema = z.object({
  type: z.string().min(1),
  content: z.unknown(),
});

/** The Agent Engine may persist reasoning steps directly (alt to SSE relay). */
internalRouter.post(
  '/internal/investigations/:id/steps',
  requireInternal,
  asyncHandler(async (req, res) => {
    const { type, content } = stepSchema.parse(req.body);
    if (!req.params.id) throw badRequest('Missing investigation id');
    await persistStep(req.params.id, type, content);
    res.status(201).json({ ok: true });
  }),
);

// ---------------------------------------------------------------------------
// Phase-2 evidence sources. Both are read-only and org-scoped by an explicit
// org_id, because the Agent Engine authenticates as a service, not as a user.
// ---------------------------------------------------------------------------

const eventsSchema = z.object({
  org_id: z.string().uuid(),
  server_id: z.string().uuid().optional(),
  since: z.string().datetime().optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
});

/** Deploy / config / scale timeline for the Root-cause agent to correlate. */
internalRouter.get(
  '/internal/events',
  requireInternal,
  asyncHandler(async (req, res) => {
    const q = eventsSchema.parse(req.query);
    res.json(
      await events.listEvents(q.org_id, {
        server_id: q.server_id,
        since: q.since ? new Date(q.since) : undefined,
        limit: q.limit,
      }),
    );
  }),
);

/** Customer databases the Database agent may read from. Never returns a DSN. */
internalRouter.get(
  '/internal/db/connections',
  requireInternal,
  asyncHandler(async (req, res) => {
    const { org_id } = z.object({ org_id: z.string().uuid() }).parse(req.query);
    res.json(await dbConnections.listConnections(org_id));
  }),
);

const dbQuerySchema = z.object({
  org_id: z.string().uuid(),
  connection_id: z.string().uuid(),
  sql: z.string().min(1),
  investigation_id: z.string().optional(),
});

/**
 * Read-only query against a customer database. The backend holds the
 * credentials and enforces the SELECT-only / READ ONLY / row-cap guardrails —
 * the engine only ever sees rows.
 */
internalRouter.post(
  '/internal/db/query',
  requireInternal,
  asyncHandler(async (req, res) => {
    const body = dbQuerySchema.parse(req.body);
    res.json(
      await dbConnections.runQuery(body.org_id, body.connection_id, body.sql, body.investigation_id),
    );
  }),
);

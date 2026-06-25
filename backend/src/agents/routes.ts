import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { signAgent } from '../auth/jwt.js';
import * as servers from '../servers/service.js';

export const agentsRouter = Router();

const enrollLimit = rateLimit({ windowMs: 60_000, max: 20 });

const enrollSchema = z.object({ enrollment_token: z.string().min(1) });

/** Remote Agent exchanges a one-time enrollment token for durable creds + JWT. */
agentsRouter.post(
  '/agents/enroll',
  enrollLimit,
  asyncHandler(async (req, res) => {
    const { enrollment_token } = enrollSchema.parse(req.body);
    const creds = await servers.enroll(enrollment_token);
    const token = signAgent({
      sub: creds.server_id,
      client_id: creds.client_id,
      org_id: creds.org_id,
    });
    res.status(201).json({ ...creds, agent_jwt: token });
  }),
);

const tokenSchema = z.object({ client_id: z.string().min(1), client_secret: z.string().min(1) });

/** Refresh a scoped agent JWT using durable client credentials. */
agentsRouter.post(
  '/agents/token',
  enrollLimit,
  asyncHandler(async (req, res) => {
    const { client_id, client_secret } = tokenSchema.parse(req.body);
    const v = await servers.verifyClient(client_id, client_secret);
    const token = signAgent({ sub: v.server_id, client_id: v.client_id, org_id: v.org_id });
    res.json({ agent_jwt: token, server_id: v.server_id });
  }),
);

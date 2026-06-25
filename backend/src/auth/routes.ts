import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { rateLimit } from '../middleware/rateLimit.js';
import * as auth from './service.js';

export const authRouter = Router();

const loginLimit = rateLimit({ windowMs: 60_000, max: 10 });

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  orgName: z.string().min(1),
});

authRouter.post(
  '/auth/register',
  loginLimit,
  asyncHandler(async (req, res) => {
    const body = registerSchema.parse(req.body);
    res.status(201).json(await auth.register(body));
  }),
);

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

authRouter.post(
  '/auth/login',
  loginLimit,
  asyncHandler(async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    res.json(await auth.login(email, password));
  }),
);

const refreshSchema = z.object({ refresh_token: z.string().min(1) });

authRouter.post(
  '/auth/refresh',
  asyncHandler(async (req, res) => {
    const { refresh_token } = refreshSchema.parse(req.body);
    res.json(await auth.refresh(refresh_token));
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await auth.me(req.auth!.userId, req.auth!.orgId));
  }),
);

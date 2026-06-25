import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { unauthorized } from '../lib/errors.js';

/**
 * Service-to-service auth for /internal/* routes (Agent Engine only).
 * Not internet-exposed; gated by a shared secret header.
 */
export function requireInternal(req: Request, _res: Response, next: NextFunction): void {
  const secret = req.headers['x-internal-secret'];
  if (secret !== env.INTERNAL_API_SECRET) return next(unauthorized('Invalid internal secret'));
  next();
}

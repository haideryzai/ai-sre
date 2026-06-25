import type { NextFunction, Request, Response } from 'express';
import { verifyAccess } from '../auth/jwt.js';
import { unauthorized } from '../lib/errors.js';
import './types.js';

/** Require a valid user access token; attach req.auth. */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(unauthorized('Missing bearer token'));
  try {
    const claims = verifyAccess(header.slice(7));
    req.auth = { userId: claims.sub, orgId: claims.org_id, role: claims.role };
    next();
  } catch {
    next(unauthorized('Invalid or expired token'));
  }
}

import type { NextFunction, Request, Response } from 'express';
import { forbidden, unauthorized } from '../lib/errors.js';
import { can, type Permission } from '../rbac/permissions.js';
import './types.js';

/** Require a route-level permission. Must run after requireAuth. */
export function requirePermission(perm: Permission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(unauthorized());
    if (!can(req.auth.role, perm)) return next(forbidden(`Missing permission: ${perm}`));
    next();
  };
}

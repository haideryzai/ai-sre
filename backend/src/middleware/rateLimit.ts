import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../lib/errors.js';

/**
 * In-memory fixed-window rate limiter. Sufficient for MVP / single instance.
 * Swap for a Redis token bucket when the backend scales horizontally (phase 4).
 */
export function rateLimit(opts: { windowMs: number; max: number; key?: (req: Request) => string }) {
  const { windowMs, max } = opts;
  const keyFn = opts.key ?? ((req) => req.ip ?? 'unknown');
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = keyFn(req);
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
    } else {
      entry.count++;
      if (entry.count > max) {
        res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
        return next(new HttpError(429, 'rate_limited', 'Too many requests'));
      }
    }
    next();
  };
}

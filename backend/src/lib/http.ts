import type { NextFunction, Request, Response } from 'express';

/** Wrap an async route handler so thrown/rejected errors hit the error middleware. */
export function asyncHandler<
  P = Request['params'],
  ResBody = unknown,
  ReqBody = unknown,
>(fn: (req: Request<P, ResBody, ReqBody>, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request<P, ResBody, ReqBody>, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

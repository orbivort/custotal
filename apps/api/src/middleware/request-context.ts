// Establishes the AsyncLocalStorage request context and binds the actor to it.
// Both run inside the fixed middleware order in app.ts: `requestContext` directly
// after `requestId` (so the correlation id exists), `bindActor` directly after
// `sessionLoader` under /api (so the authenticated user exists).
import type { NextFunction, Request, Response } from 'express';
import { runWithRequestContext, setRequestActor } from '../lib/request-context.ts';

export function requestContext(req: Request, _res: Response, next: NextFunction): void {
  // pino-http types the request id as `string | number`; the audit trail only
  // ever stores the correlation string set by `requestId`.
  const requestId = typeof req.id === 'string' ? req.id : null;
  runWithRequestContext({ requestId, ip: req.ip || null, actor: null }, next);
}

/** Copies the session user onto the context; a no-op for anonymous requests. */
export function bindActor(req: Request, _res: Response, next: NextFunction): void {
  const user = req.user;
  setRequestActor(user ? { id: user.id, name: user.name, email: user.email, type: 'user' } : null);
  next();
}

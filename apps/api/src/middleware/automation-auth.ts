// Authentication and authorization for the dedicated automation API. These
// routes never consult the session cookie; only a Bearer access token works.
import type { NextFunction, Request, Response } from 'express';
import { errors } from '../lib/errors.ts';
import { setRequestActor } from '../lib/request-context.ts';
import type { AutomationScope } from '@custotal/contracts/automation';
import { authenticateAutomationBearer } from '../services/automation-auth-service.ts';

export function rejectBrowserAutomation(req: Request, _res: Response, next: NextFunction): void {
  if (req.headers.origin || req.headers.referer) {
    next(errors.forbidden('Browser requests are not allowed on automation endpoints.'));
    return;
  }
  next();
}

export async function automationBearer(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header) : null;
  if (!match) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="custotal-automation"');
    next(errors.unauthorized('Authentication required.'));
    return;
  }
  try {
    const principal = await authenticateAutomationBearer(match[1]!);
    if (!principal) {
      res.setHeader(
        'WWW-Authenticate',
        'Bearer realm="custotal-automation", error="invalid_token"',
      );
      next(errors.unauthorized('Invalid or expired access token.'));
      return;
    }
    req.automation = principal;
    setRequestActor({
      id: principal.clientId,
      name: principal.clientName,
      type: 'automation',
      credentialId: principal.tokenId,
    });
    next();
  } catch (error) {
    next(error);
  }
}

export function requireAutomationScope(scope: AutomationScope) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const principal = req.automation;
    if (!principal) {
      next(errors.unauthorized('Authentication required.'));
      return;
    }
    if (!principal.scopes.includes(scope)) {
      res.setHeader(
        'WWW-Authenticate',
        `Bearer realm="custotal-automation", error="insufficient_scope", scope="${scope}"`,
      );
      next(errors.forbidden('Access token does not have the required scope.'));
      return;
    }
    next();
  };
}

export function authedAutomation(req: Request) {
  if (!req.automation) throw errors.unauthorized('Authentication required.');
  return req.automation;
}

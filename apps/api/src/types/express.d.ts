import type { User } from '@custotal/contracts/domain';
import type { AutomationPrincipal } from '../lib/automation-principal.ts';

declare global {
  namespace Express {
    interface Request {
      /** Correlation id set by the request-id middleware. */
      id?: string;
      /** Authenticated session user, set by the session middleware. */
      user?: User;
      /** Active Session row id (when authenticated). */
      sessionId?: string;
      /** Machine principal set by the automation bearer middleware. */
      automation?: AutomationPrincipal;
    }
  }
}

export {};

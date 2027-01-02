// The authenticated machine principal. It is intentionally separate from the
// session user: a bearer token never populates req.user, and the audit actor is
// the automation client, not its human owner.
import type { AutomationAccessMode, AutomationScope } from '@custotal/contracts/automation';
import type { User } from '@custotal/contracts/domain';

export interface AutomationPrincipal {
  tokenId: string;
  clientId: string;
  publicClientId: string;
  clientName: string;
  ownerId: string;
  ownerName: string;
  accessMode: AutomationAccessMode;
  scopes: AutomationScope[];
  /** Policy actor passed only to existing domain ownership checks. */
  policyUser: User;
}

export function policyUserFor(principal: {
  ownerId: string;
  ownerName: string;
  accessMode: AutomationAccessMode;
}): User {
  return {
    id: principal.ownerId,
    name: principal.ownerName,
    email: '',
    role: principal.accessMode === 'workspace' ? 'manager' : 'rep',
    authMethod: 'local',
  };
}

export function hasAutomationScope(
  principal: AutomationPrincipal,
  scope: AutomationScope,
): boolean {
  return principal.scopes.includes(scope);
}

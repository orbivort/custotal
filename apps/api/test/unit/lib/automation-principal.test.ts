// Unit tests for the automation principal helpers (pure functions).
import { describe, expect, it } from 'vitest';
import { hasAutomationScope, policyUserFor } from '../../../src/lib/automation-principal.ts';
import type { AutomationPrincipal } from '../../../src/lib/automation-principal.ts';

function principal(overrides: Partial<AutomationPrincipal> = {}): AutomationPrincipal {
  return {
    tokenId: 'token-1',
    clientId: 'client-1',
    publicClientId: 'ctc_abc',
    clientName: 'n8n',
    ownerId: 'user-1',
    ownerName: 'Alice',
    accessMode: 'assigned',
    scopes: ['accounts:read', 'accounts:write'],
    policyUser: {
      id: 'user-1',
      name: 'Alice',
      email: '',
      role: 'rep',
      authMethod: 'local',
    },
    ...overrides,
  };
}

describe('policyUserFor', () => {
  it('maps a workspace client to a manager policy user', () => {
    const user = policyUserFor({ ownerId: 'u9', ownerName: 'Ora', accessMode: 'workspace' });
    expect(user).toEqual({
      id: 'u9',
      name: 'Ora',
      email: '',
      role: 'manager',
      authMethod: 'local',
    });
  });

  it('maps an assigned client to a rep policy user', () => {
    const user = policyUserFor({ ownerId: 'u9', ownerName: 'Ora', accessMode: 'assigned' });
    expect(user.role).toBe('rep');
  });
});

describe('hasAutomationScope', () => {
  it('returns true for a granted scope', () => {
    expect(hasAutomationScope(principal(), 'accounts:read')).toBe(true);
  });

  it('returns false for a scope the token was not issued with', () => {
    expect(hasAutomationScope(principal(), 'contacts:write')).toBe(false);
  });

  it('returns false for a principal with no scopes', () => {
    expect(hasAutomationScope(principal({ scopes: [] }), 'accounts:read')).toBe(false);
  });
});

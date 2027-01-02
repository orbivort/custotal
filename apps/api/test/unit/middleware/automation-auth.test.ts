// Unit tests for the automation authentication middleware. The bearer
// authentication service is mocked; everything else (header parsing, error
// envelopes, WWW-Authenticate headers, scope checks) is exercised for real.
import type { NextFunction, Request, Response } from 'express';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/automation-auth-service.ts', () => ({
  authenticateAutomationBearer: vi.fn(),
}));

import { authenticateAutomationBearer } from '../../../src/services/automation-auth-service.ts';
import {
  authedAutomation,
  automationBearer,
  rejectBrowserAutomation,
  requireAutomationScope,
} from '../../../src/middleware/automation-auth.ts';
import { ApiError } from '../../../src/lib/errors.ts';
import type { AutomationPrincipal } from '../../../src/lib/automation-principal.ts';
import { mockReq, mockRes } from '../../support/mocks/express.ts';

const authenticate = authenticateAutomationBearer as unknown as Mock;

function principal(overrides: Partial<AutomationPrincipal> = {}): AutomationPrincipal {
  return {
    tokenId: 'token-1',
    clientId: 'client-row-1',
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

function req(overrides: Record<string, unknown> = {}): Request {
  const { headers, ...rest } = overrides as { headers?: Record<string, string> };
  return mockReq({ headers: {}, ...rest, ...(headers ? { headers } : {}) } as Partial<Request>);
}

function res(): Response & { setHeader: Mock } {
  const res = mockRes() as unknown as Response & { setHeader: Mock };
  res.setHeader = vi.fn();
  return res;
}

beforeEach(() => {
  authenticate.mockReset();
});

describe('rejectBrowserAutomation', () => {
  const next = vi.fn() as unknown as NextFunction & Mock;

  it('lets header-less machine requests through', () => {
    rejectBrowserAutomation(req(), res(), next);
    expect(next).toHaveBeenCalledWith();
  });

  it('rejects requests carrying an Origin header', () => {
    rejectBrowserAutomation(req({ headers: { origin: 'https://spa.example.com' } }), res(), next);
    const error = next.mock.lastCall![0] as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(403);
  });

  it('rejects requests carrying a Referer header', () => {
    rejectBrowserAutomation(
      req({ headers: { referer: 'https://spa.example.com/x' } }),
      res(),
      next,
    );
    const error = next.mock.lastCall![0] as ApiError;
    expect(error.status).toBe(403);
  });
});

describe('automationBearer', () => {
  it('demands a Bearer token with a WWW-Authenticate challenge', async () => {
    const response = res();
    const next = vi.fn();
    await automationBearer(req(), response, next as unknown as NextFunction);

    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer realm="custotal-automation"',
    );
    const error = next.mock.lastCall![0] as ApiError;
    expect(error.status).toBe(401);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('rejects a non-Bearer Authorization scheme', async () => {
    const response = res();
    const next = vi.fn();
    await automationBearer(
      req({ headers: { authorization: 'Basic dXNlcjpwYXNz' } }),
      response,
      next as unknown as NextFunction,
    );

    const error = next.mock.lastCall![0] as ApiError;
    expect(error.status).toBe(401);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('rejects an unknown or expired token as invalid_token', async () => {
    authenticate.mockResolvedValue(null);
    const response = res();
    const next = vi.fn();
    await automationBearer(
      req({ headers: { authorization: 'Bearer cta_unknown' } }),
      response,
      next as unknown as NextFunction,
    );

    expect(authenticate).toHaveBeenCalledWith('cta_unknown');
    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer realm="custotal-automation", error="invalid_token"',
    );
    const error = next.mock.lastCall![0] as ApiError;
    expect(error.status).toBe(401);
  });

  it('attaches the principal and actor to the request on success', async () => {
    const expected = principal();
    authenticate.mockResolvedValue(expected);
    const request = req({ headers: { authorization: 'Bearer cta_good' } });
    const next = vi.fn();
    await automationBearer(request, res(), next as unknown as NextFunction);

    expect(request.automation).toBe(expected);
    expect(next).toHaveBeenCalledWith();
    expect((next.mock.lastCall ?? []).length).toBe(0);
  });

  it('forwards service failures to the error handler', async () => {
    const failure = new Error('database down');
    authenticate.mockRejectedValue(failure);
    const next = vi.fn();
    await automationBearer(
      req({ headers: { authorization: 'Bearer cta_good' } }),
      res(),
      next as unknown as NextFunction,
    );

    expect(next).toHaveBeenCalledWith(failure);
  });
});

describe('requireAutomationScope', () => {
  const next = vi.fn() as unknown as NextFunction & Mock;

  it('requires a principal first', () => {
    const guard = requireAutomationScope('accounts:read');
    guard(req(), res(), next);
    const error = (next as unknown as Mock).mock.lastCall![0] as ApiError;
    expect(error.status).toBe(401);
  });

  it('answers insufficient_scope when the token lacks the scope', () => {
    const guard = requireAutomationScope('contacts:write');
    const response = res();
    guard(req({ automation: principal() }), response, next);

    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      expect.stringContaining('error="insufficient_scope"'),
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      expect.stringContaining('scope="contacts:write"'),
    );
    const error = (next as unknown as Mock).mock.lastCall![0] as ApiError;
    expect(error.status).toBe(403);
  });

  it('lets a scoped token through', () => {
    const guard = requireAutomationScope('accounts:read');
    const request = req({ automation: principal() });
    guard(request, res(), next);
    expect((next as unknown as Mock).mock.lastCall![0]).toBeUndefined();
  });
});

describe('authedAutomation', () => {
  it('throws 401 without a principal', () => {
    let caught: unknown;
    try {
      authedAutomation(req());
    } catch (error) {
      caught = error;
    }
    expect((caught as ApiError).status).toBe(401);
  });

  it('returns the principal when present', () => {
    const expected = principal();
    expect(authedAutomation(req({ automation: expected }))).toBe(expected);
  });
});

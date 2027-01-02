// Unit tests for the automation API routes. The service layer is mocked; the
// real write-body validation, idempotency-key validation and OAuth error
// handling run for real. Terminal handlers are invoked with a prepared
// automation principal — the bearer/scope middleware itself is covered by
// test/unit/middleware/automation-auth.test.ts.
import type { Request } from 'express';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  automationPreAuthLimiter,
  automationReadLimiter,
  automationTokenLimiter,
  automationWriteLimiter,
} = vi.hoisted(() => ({
  automationPreAuthLimiter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  automationReadLimiter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  automationTokenLimiter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  automationWriteLimiter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));

vi.mock('../../../src/db.ts', () => ({
  prisma: { session: { findFirst: vi.fn(), update: vi.fn() } },
}));

vi.mock('../../../src/config.ts', () => ({
  env: {
    nodeEnv: 'test',
    automation: { enabled: true, tokenTtlSeconds: 900, webhooksEnabled: true },
  },
}));

vi.mock('../../../src/middleware/rate-limit.ts', () => ({
  automationPreAuthLimiter,
  automationReadLimiter,
  automationTokenLimiter,
  automationWriteLimiter,
}));

vi.mock('../../../src/services/automation-auth-service.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../src/services/automation-auth-service.ts')>();
  return { ...actual, issueAccessToken: vi.fn() };
});

vi.mock('../../../src/services/automation-service.ts', () => ({
  automationRequestHash: vi.fn(),
  createAutomationAccount: vi.fn(),
  createAutomationContact: vi.fn(),
  createAutomationInteraction: vi.fn(),
  createAutomationOpportunity: vi.fn(),
  createAutomationTask: vi.fn(),
  fetchAutomationResource: vi.fn(),
  getAutomationAccount: vi.fn(),
  getAutomationContact: vi.fn(),
  getAutomationInteraction: vi.fn(),
  getAutomationMeta: vi.fn(),
  getAutomationOpportunity: vi.fn(),
  getAutomationTask: vi.fn(),
  listAutomationAccounts: vi.fn(),
  listAutomationContacts: vi.fn(),
  listAutomationInteractions: vi.fn(),
  listAutomationOpportunities: vi.fn(),
  listAutomationTasks: vi.fn(),
  moveAutomationOpportunityStage: vi.fn(),
  updateAutomationAccount: vi.fn(),
  updateAutomationContact: vi.fn(),
  updateAutomationInteraction: vi.fn(),
  updateAutomationOpportunity: vi.fn(),
  updateAutomationTask: vi.fn(),
  withAutomationIdempotency: vi.fn(),
  completeAutomationTask: vi.fn(),
  reopenAutomationTask: vi.fn(),
}));

import { OAuthError, issueAccessToken } from '../../../src/services/automation-auth-service.ts';
import * as automationService from '../../../src/services/automation-service.ts';
import { automationRouter } from '../../../src/routes/automation-routes.ts';
import {
  automationBearer,
  rejectBrowserAutomation,
} from '../../../src/middleware/automation-auth.ts';
import type { AutomationPrincipal } from '../../../src/lib/automation-principal.ts';
import { findRoute, routerGuards } from '../../support/mocks/router.ts';
import { mockReq, mockRes } from '../../support/mocks/express.ts';

type RouterLike = { stack: unknown[] };

const service = automationService as unknown as Record<keyof typeof automationService, Mock>;
const issueToken = issueAccessToken as unknown as Mock;

const UUID = '9f6b1e22-3a41-4c8d-8a1b-2c3d4e5f6a7b';

function principal(overrides: Partial<AutomationPrincipal> = {}): AutomationPrincipal {
  return {
    tokenId: 'token-1',
    clientId: 'client-row-1',
    publicClientId: 'ctc_abc',
    clientName: 'n8n',
    ownerId: 'user-1',
    ownerName: 'Alice',
    accessMode: 'workspace',
    scopes: [
      'meta:read',
      'accounts:read',
      'accounts:write',
      'contacts:read',
      'contacts:write',
      'opportunities:read',
      'opportunities:write',
      'tasks:read',
      'tasks:write',
      'interactions:read',
      'interactions:write',
    ],
    policyUser: { id: 'user-1', name: 'Alice', email: '', role: 'manager', authMethod: 'local' },
    ...overrides,
  };
}

/** The nested /v1 router of the automation router. */
function v1Router(): RouterLike {
  const nested = routerGuards(automationRouter as unknown as RouterLike);
  void nested;
  const layers = (
    automationRouter as unknown as {
      stack: Array<{ route?: unknown; handle?: { stack?: unknown[] } }>;
    }
  ).stack;
  for (const layer of layers) {
    if (!layer.route && layer.handle && Array.isArray(layer.handle.stack)) {
      return layer.handle as unknown as RouterLike;
    }
  }
  throw new Error('v1 sub-router not found');
}

interface InvokeOptions {
  principal?: AutomationPrincipal;
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  path?: string;
  method?: string;
}

interface Invoked {
  req: Request;
  res: ReturnType<typeof mockRes> & { setHeader: Mock };
  next: Mock;
  done: Promise<void>;
}

function invoke(handler: NonNullable<unknown>, options: InvokeOptions = {}): Invoked {
  const req = mockReq({
    method: options.method ?? 'GET',
    path: options.path ?? '/accounts',
    originalUrl: `/api/automation/v1${options.path ?? '/accounts'}`,
    params: options.params ?? {},
    query: options.query ?? {},
    body: options.body,
    headers: options.headers ?? {},
  } as unknown as Partial<Request>);
  (req as unknown as { automation?: AutomationPrincipal }).automation =
    options.principal ?? principal();
  const res = mockRes() as ReturnType<typeof mockRes> & { setHeader: Mock };
  res.setHeader = vi.fn();
  const next = vi.fn();
  const done = (async () => {
    await (
      handler as (r: Request, s: unknown, n: (error?: unknown) => void) => Promise<void> | void
    )(req, res, next);
  })();
  return { req, res, next, done };
}

const IDENTITY_HEADERS = { 'idempotency-key': 'idem-key-1' };

beforeEach(() => {
  vi.clearAllMocks();
  service.withAutomationIdempotency.mockImplementation(
    async ({ run }: { run: () => Promise<unknown> }) => ({
      value: await run(),
      replayed: false,
    }),
  );
});

describe('router wiring', () => {
  it('rejects browser requests before anything else', () => {
    expect(routerGuards(automationRouter as unknown as RouterLike)[0]).toBe(
      rejectBrowserAutomation,
    );
  });

  it('mounts the v1 router behind the pre-auth limiter and bearer middleware', () => {
    const v1 = v1Router();
    const guards = routerGuards(v1);
    expect(guards).toContain(automationPreAuthLimiter);
    expect(guards).toContain(automationBearer);
  });

  it('falls through to a 404 for unknown automation paths', () => {
    const guards = routerGuards(automationRouter as unknown as RouterLike);
    const fallback = guards[guards.length - 1]!;
    const next = vi.fn();
    fallback(mockReq(), mockRes() as never, next);
    const error = next.mock.lastCall![0] as { status?: number };
    expect(error.status).toBe(404);
  });
});

describe('POST /oauth/token', () => {
  const tokenHandler = findRoute(
    automationRouter as unknown as RouterLike,
    'post',
    '/oauth/token',
  ).handler;

  function invokeToken(options: InvokeOptions): Invoked {
    return invoke(tokenHandler, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: { grant_type: 'client_credentials' },
      ...options,
    });
  }

  it('issues a token from body credentials', async () => {
    issueToken.mockResolvedValue({
      accessToken: 'cta_x',
      tokenType: 'Bearer',
      expiresIn: 900,
      scope: 'accounts:read',
    });
    const { res, done } = invokeToken({
      body: {
        grant_type: 'client_credentials',
        client_id: 'ctc_x',
        client_secret: 'cts_y',
        scope: 'accounts:read',
      },
    });
    await done;
    expect(issueToken).toHaveBeenCalledWith({
      clientId: 'ctc_x',
      clientSecret: 'cts_y',
      scope: 'accounts:read',
    });
    expect(res.body).toMatchObject({ accessToken: 'cta_x', tokenType: 'Bearer', expiresIn: 900 });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('accepts an HTTP Basic credential header', async () => {
    issueToken.mockResolvedValue({
      accessToken: 'cta_x',
      tokenType: 'Bearer',
      expiresIn: 900,
      scope: '',
    });
    const basic = Buffer.from('ctc_x:cts_y').toString('base64');
    const { done } = invokeToken({
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${basic}`,
      },
      body: { grant_type: 'client_credentials' },
    });
    await done;
    expect(issueToken).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'ctc_x', clientSecret: 'cts_y' }),
    );
  });

  it('answers unsupported_grant_type for anything but client_credentials', async () => {
    const { res, done } = invokeToken({ body: { grant_type: 'password' } });
    await done;
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'unsupported_grant_type' });
  });

  it('requires the form-urlencoded content type', async () => {
    const { res, done } = invoke(tokenHandler, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { grant_type: 'client_credentials' },
    });
    await done;
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_request' });
  });

  it('answers invalid_client when no credentials are supplied', async () => {
    const { res, done } = invokeToken({ body: { grant_type: 'client_credentials' } });
    await done;
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'invalid_client' });
    expect(res.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Basic realm="custotal-automation"',
    );
  });

  it('maps OAuthError rejections to bare OAuth error envelopes', async () => {
    issueToken.mockRejectedValue(new OAuthError(401, 'invalid_client'));
    const { res, done } = invokeToken({
      body: { grant_type: 'client_credentials', client_id: 'ctc_x', client_secret: 'bad' },
    });
    await done;
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'invalid_client' });
  });

  it('answers invalid_request for a non-string scope', async () => {
    const { res, done } = invokeToken({
      body: {
        grant_type: 'client_credentials',
        client_id: 'ctc_x',
        client_secret: 'cts_y',
        scope: 42,
      },
    });
    await done;
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_request' });
  });

  it('forwards unexpected failures to the error handler', async () => {
    issueToken.mockRejectedValue(new Error('database down'));
    const { next, done } = invokeToken({
      body: { grant_type: 'client_credentials', client_id: 'ctc_x', client_secret: 'cts_y' },
    });
    await done;
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'database down' }));
  });
});

describe('GET /meta', () => {
  it('returns the meta payload', async () => {
    const meta = { stages: [], owners: [] };
    service.getAutomationMeta.mockResolvedValue(meta);
    const { res, done } = invoke(findRoute(v1Router(), 'get', '/meta').handler, { path: '/meta' });
    await done;
    expect(service.getAutomationMeta).toHaveBeenCalledWith();
    expect(res.body).toBe(meta);
  });
});

describe('accounts routes', () => {
  it('GET /accounts forwards filters and pagination', async () => {
    const list = { items: [], total: 0, page: 2, pageSize: 50 };
    service.listAutomationAccounts.mockResolvedValue(list);
    const { res, done } = invoke(findRoute(v1Router(), 'get', '/accounts').handler, {
      query: { q: 'acme', sort: 'name', page: '2', pageSize: '50' },
    });
    await done;
    expect(service.listAutomationAccounts).toHaveBeenCalledWith(expect.anything(), {
      q: 'acme',
      sort: 'name',
      page: 2,
      pageSize: 50,
    });
    expect(res.body).toBe(list);
  });

  it('GET /accounts rejects unknown query parameters', async () => {
    const { done } = invoke(findRoute(v1Router(), 'get', '/accounts').handler, {
      query: { owner: 'x' },
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
    expect(service.listAutomationAccounts).not.toHaveBeenCalled();
  });

  it('GET /accounts rejects a non-numeric page', async () => {
    const { done } = invoke(findRoute(v1Router(), 'get', '/accounts').handler, {
      query: { page: 'x' },
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
  });

  it('GET /accounts/:id fetches one account', async () => {
    service.getAutomationAccount.mockResolvedValue({ id: UUID });
    const { res, done } = invoke(findRoute(v1Router(), 'get', '/accounts/:id').handler, {
      params: { id: UUID },
      path: '/accounts/1',
    });
    await done;
    expect(service.getAutomationAccount).toHaveBeenCalledWith(expect.anything(), UUID);
    expect(res.body).toEqual({ id: UUID });
  });

  it('POST /accounts validates the body and creates with 201', async () => {
    service.createAutomationAccount.mockResolvedValue({ id: 'new' });
    const { res, done } = invoke(findRoute(v1Router(), 'post', '/accounts').handler, {
      method: 'POST',
      path: '/accounts',
      body: { name: 'Acme' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.createAutomationAccount).toHaveBeenCalledWith(expect.anything(), {
      name: 'Acme',
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ id: 'new' });
  });

  it('POST /accounts rejects unknown fields before touching the service', async () => {
    const { done } = invoke(findRoute(v1Router(), 'post', '/accounts').handler, {
      method: 'POST',
      body: { name: 'Acme', hack: true },
      headers: IDENTITY_HEADERS,
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
    expect(service.createAutomationAccount).not.toHaveBeenCalled();
  });

  it('POST /accounts requires an Idempotency-Key', async () => {
    const { done } = invoke(findRoute(v1Router(), 'post', '/accounts').handler, {
      method: 'POST',
      body: { name: 'Acme' },
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
    expect(service.withAutomationIdempotency).not.toHaveBeenCalled();
  });

  it('PATCH /accounts/:id requires updatedAt and forwards the body', async () => {
    service.updateAutomationAccount.mockResolvedValue({ id: UUID });
    const { res, done } = invoke(findRoute(v1Router(), 'patch', '/accounts/:id').handler, {
      method: 'PATCH',
      params: { id: UUID },
      body: { name: 'Renamed', updatedAt: '2027-01-02T00:00:00.000Z' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.updateAutomationAccount).toHaveBeenCalledWith(expect.anything(), UUID, {
      name: 'Renamed',
      updatedAt: '2027-01-02T00:00:00.000Z',
    });
    expect(res.statusCode).toBe(200);
  });

  it('PATCH /accounts/:id rejects a stale update without updatedAt', async () => {
    const { done } = invoke(findRoute(v1Router(), 'patch', '/accounts/:id').handler, {
      method: 'PATCH',
      params: { id: UUID },
      body: { name: 'Renamed' },
      headers: IDENTITY_HEADERS,
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
  });
});

describe('contacts routes', () => {
  it('GET /contacts forwards filters', async () => {
    service.listAutomationContacts.mockResolvedValue({ items: [], total: 0 });
    const { done } = invoke(findRoute(v1Router(), 'get', '/contacts').handler, {
      path: '/contacts',
      query: { q: 'ada', status: 'active' },
    });
    await done;
    expect(service.listAutomationContacts).toHaveBeenCalledWith(expect.anything(), {
      q: 'ada',
      status: 'active',
      page: undefined,
      pageSize: undefined,
    });
  });

  it('GET /contacts rejects an unsupported status', async () => {
    const { done } = invoke(findRoute(v1Router(), 'get', '/contacts').handler, {
      path: '/contacts',
      query: { status: 'archived' },
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
  });

  it('POST /contacts creates with 201', async () => {
    service.createAutomationContact.mockResolvedValue({ id: 'new' });
    const { res, done } = invoke(findRoute(v1Router(), 'post', '/contacts').handler, {
      method: 'POST',
      path: '/contacts',
      body: { firstName: 'Ada', lastName: 'Lovelace' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.createAutomationContact).toHaveBeenCalledWith(expect.anything(), {
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    expect(res.statusCode).toBe(201);
  });

  it('PATCH /contacts/:id forwards the cleaned body', async () => {
    service.updateAutomationContact.mockResolvedValue({ id: UUID });
    const { done } = invoke(findRoute(v1Router(), 'patch', '/contacts/:id').handler, {
      method: 'PATCH',
      params: { id: UUID },
      body: { email: 'ada@example.com', updatedAt: '2027-01-02T00:00:00.000Z' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.updateAutomationContact).toHaveBeenCalledWith(expect.anything(), UUID, {
      email: 'ada@example.com',
      updatedAt: '2027-01-02T00:00:00.000Z',
    });
  });
});

describe('opportunities routes', () => {
  it('GET /opportunities forwards reference filters', async () => {
    service.listAutomationOpportunities.mockResolvedValue({ items: [], total: 0 });
    const { done } = invoke(findRoute(v1Router(), 'get', '/opportunities').handler, {
      path: '/opportunities',
      query: { accountId: UUID, page: '3' },
    });
    await done;
    expect(service.listAutomationOpportunities).toHaveBeenCalledWith(expect.anything(), {
      stageId: undefined,
      accountId: UUID,
      contactId: undefined,
      page: 3,
      pageSize: undefined,
    });
  });

  it('POST /opportunities/:id/stage forwards only known fields', async () => {
    service.moveAutomationOpportunityStage.mockResolvedValue({ id: UUID });
    const { done } = invoke(findRoute(v1Router(), 'post', '/opportunities/:id/stage').handler, {
      method: 'POST',
      params: { id: UUID },
      body: { toStageId: UUID, probabilityChoice: 'stage', lossReason: 'price' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.moveAutomationOpportunityStage).toHaveBeenCalledWith(expect.anything(), UUID, {
      toStageId: UUID,
      probabilityChoice: 'stage',
      lossReason: 'price',
    });
  });

  it('POST /opportunities/:id/stage rejects unknown fields', async () => {
    const { done } = invoke(findRoute(v1Router(), 'post', '/opportunities/:id/stage').handler, {
      method: 'POST',
      params: { id: UUID },
      body: { toStageId: UUID, surprise: 1 },
      headers: IDENTITY_HEADERS,
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
    expect(service.moveAutomationOpportunityStage).not.toHaveBeenCalled();
  });
});

describe('tasks routes', () => {
  it('GET /tasks forwards filters', async () => {
    service.listAutomationTasks.mockResolvedValue({ items: [], total: 0 });
    const { done } = invoke(findRoute(v1Router(), 'get', '/tasks').handler, {
      path: '/tasks',
      query: { status: 'open', priority: 'high', related: 'contact' },
    });
    await done;
    expect(service.listAutomationTasks).toHaveBeenCalledWith(expect.anything(), {
      status: 'open',
      priority: 'high',
      related: 'contact',
      page: undefined,
      pageSize: undefined,
    });
  });

  it('POST /tasks creates with 201', async () => {
    service.createAutomationTask.mockResolvedValue({ id: 'new' });
    const { res, done } = invoke(findRoute(v1Router(), 'post', '/tasks').handler, {
      method: 'POST',
      path: '/tasks',
      body: { title: 'Follow up' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.createAutomationTask).toHaveBeenCalledWith(expect.anything(), {
      title: 'Follow up',
    });
    expect(res.statusCode).toBe(201);
  });

  it('POST /tasks/:id/complete completes without a body', async () => {
    service.completeAutomationTask.mockResolvedValue({ id: UUID, status: 'completed' });
    const { res, done } = invoke(findRoute(v1Router(), 'post', '/tasks/:id/complete').handler, {
      method: 'POST',
      params: { id: UUID },
      body: {},
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.completeAutomationTask).toHaveBeenCalledWith(expect.anything(), UUID);
    expect(res.statusCode).toBe(200);
  });

  it('POST /tasks/:id/reopen reopens the task', async () => {
    service.reopenAutomationTask.mockResolvedValue({ id: UUID, status: 'open' });
    const { done } = invoke(findRoute(v1Router(), 'post', '/tasks/:id/reopen').handler, {
      method: 'POST',
      params: { id: UUID },
      body: {},
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.reopenAutomationTask).toHaveBeenCalledWith(expect.anything(), UUID);
  });

  it('PATCH /tasks/:id forwards the cleaned body', async () => {
    service.updateAutomationTask.mockResolvedValue({ id: UUID });
    const { done } = invoke(findRoute(v1Router(), 'patch', '/tasks/:id').handler, {
      method: 'PATCH',
      params: { id: UUID },
      body: { status: 'completed', updatedAt: '2027-01-02T00:00:00.000Z' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.updateAutomationTask).toHaveBeenCalledWith(expect.anything(), UUID, {
      status: 'completed',
      updatedAt: '2027-01-02T00:00:00.000Z',
    });
  });
});

describe('interactions routes', () => {
  it('GET /interactions forwards reference filters', async () => {
    service.listAutomationInteractions.mockResolvedValue({ items: [], total: 0 });
    const { done } = invoke(findRoute(v1Router(), 'get', '/interactions').handler, {
      path: '/interactions',
      query: { contactId: UUID, taskId: UUID },
    });
    await done;
    expect(service.listAutomationInteractions).toHaveBeenCalledWith(expect.anything(), {
      contactId: UUID,
      accountId: undefined,
      opportunityId: undefined,
      taskId: UUID,
      page: undefined,
      pageSize: undefined,
    });
  });

  it('POST /interactions creates with 201', async () => {
    service.createAutomationInteraction.mockResolvedValue({ id: 'new' });
    const { res, done } = invoke(findRoute(v1Router(), 'post', '/interactions').handler, {
      method: 'POST',
      path: '/interactions',
      body: { summary: 'Call', contactId: UUID, type: 'call' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.createAutomationInteraction).toHaveBeenCalledWith(expect.anything(), {
      summary: 'Call',
      contactId: UUID,
      type: 'call',
    });
    expect(res.statusCode).toBe(201);
  });

  it('PATCH /interactions/:id forwards the cleaned body', async () => {
    service.updateAutomationInteraction.mockResolvedValue({ id: UUID });
    const { done } = invoke(findRoute(v1Router(), 'patch', '/interactions/:id').handler, {
      method: 'PATCH',
      params: { id: UUID },
      body: { summary: 'Updated', updatedAt: '2027-01-02T00:00:00.000Z' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.updateAutomationInteraction).toHaveBeenCalledWith(expect.anything(), UUID, {
      summary: 'Updated',
      updatedAt: '2027-01-02T00:00:00.000Z',
    });
  });
});

describe('idempotent writes', () => {
  it('marks replayed responses with a header and 200 status', async () => {
    service.withAutomationIdempotency.mockResolvedValue({
      value: { id: UUID },
      replayed: true,
    });
    const { res, done } = invoke(findRoute(v1Router(), 'post', '/accounts').handler, {
      method: 'POST',
      path: '/accounts',
      body: { name: 'Acme' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(res.setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ id: UUID });
  });

  it('passes the request hash inputs to the idempotency wrapper', async () => {
    service.createAutomationAccount.mockResolvedValue({ id: 'new' });
    const { done } = invoke(findRoute(v1Router(), 'post', '/accounts').handler, {
      method: 'POST',
      path: '/accounts',
      body: { name: 'Acme' },
      headers: IDENTITY_HEADERS,
    });
    await done;
    expect(service.withAutomationIdempotency).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: 'account',
        run: expect.any(Function),
        fetch: expect.any(Function),
      }),
    );
  });
});

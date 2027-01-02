import express, { Router, type Request, type Response } from 'express';
import type { AutomationResourceType, AutomationScope } from '@custotal/contracts/automation';
import { errors, type FieldError } from '../lib/errors.ts';
import { pstr } from '../lib/query.ts';
import {
  validateAutomationWriteBody,
  validateIdempotencyKey,
} from '../lib/automation-validation.ts';
import {
  authedAutomation,
  automationBearer,
  rejectBrowserAutomation,
  requireAutomationScope,
} from '../middleware/automation-auth.ts';
import {
  automationPreAuthLimiter,
  automationReadLimiter,
  automationTokenLimiter,
  automationWriteLimiter,
} from '../middleware/rate-limit.ts';
import { issueAccessToken, OAuthError } from '../services/automation-auth-service.ts';
import {
  automationRequestHash,
  createAutomationAccount,
  createAutomationContact,
  createAutomationInteraction,
  createAutomationOpportunity,
  createAutomationTask,
  fetchAutomationResource,
  getAutomationAccount,
  getAutomationContact,
  getAutomationInteraction,
  getAutomationMeta,
  getAutomationOpportunity,
  getAutomationTask,
  listAutomationAccounts,
  listAutomationContacts,
  listAutomationInteractions,
  listAutomationOpportunities,
  listAutomationTasks,
  moveAutomationOpportunityStage,
  updateAutomationAccount,
  updateAutomationContact,
  updateAutomationInteraction,
  updateAutomationOpportunity,
  updateAutomationTask,
  withAutomationIdempotency,
  completeAutomationTask,
  reopenAutomationTask,
} from '../services/automation-service.ts';

export const automationRouter = Router();

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}

function parseBasic(header: string): { clientId: string; clientSecret: string } | null {
  const match = /^Basic\s+(\S+)$/i.exec(header);
  if (!match) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
  } catch {
    return null;
  }
  const separator = decoded.indexOf(':');
  if (separator === -1) return null;
  try {
    return {
      clientId: decodeURIComponent(decoded.slice(0, separator)),
      clientSecret: decodeURIComponent(decoded.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}

automationRouter.use(rejectBrowserAutomation);

automationRouter.post(
  '/oauth/token',
  automationTokenLimiter,
  express.urlencoded({ extended: false, limit: '16kb' }),
  async (req, res, next) => {
    noStore(res);
    try {
      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
        throw new OAuthError(400, 'invalid_request');
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.grant_type !== 'client_credentials') {
        throw new OAuthError(400, 'unsupported_grant_type');
      }
      let credentials: { clientId: string; clientSecret: string } | null = null;
      if (typeof req.headers.authorization === 'string') {
        credentials = parseBasic(req.headers.authorization);
        if (!credentials) {
          res.setHeader('WWW-Authenticate', 'Basic realm="custotal-automation"');
          throw new OAuthError(401, 'invalid_client');
        }
      } else if (typeof body.client_id === 'string' && typeof body.client_secret === 'string') {
        credentials = { clientId: body.client_id, clientSecret: body.client_secret };
      }
      if (!credentials) {
        res.setHeader('WWW-Authenticate', 'Basic realm="custotal-automation"');
        throw new OAuthError(401, 'invalid_client');
      }
      if (body.scope !== undefined && typeof body.scope !== 'string') {
        throw new OAuthError(400, 'invalid_request');
      }
      const issued = await issueAccessToken({
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
        scope: body.scope as string | undefined,
      });
      res.json(issued);
    } catch (error) {
      if (error instanceof OAuthError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  },
);

const v1 = Router();
v1.use(automationPreAuthLimiter, automationBearer);
automationRouter.use('/v1', v1);

function readQuery(req: Request, allowed: readonly string[]): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  const details: FieldError[] = [];
  for (const key of Object.keys(req.query)) {
    if (!allowed.includes(key)) {
      details.push({ field: key, message: 'Unknown query parameter.' });
      continue;
    }
    const value = req.query[key];
    if (typeof value !== 'string') {
      details.push({ field: key, message: 'Must be a single value.' });
      continue;
    }
    result[key] = value;
  }
  if (details.length) throw errors.validation(details);
  return result;
}

function integerQuery(
  query: Record<string, string | undefined>,
  key: 'page' | 'pageSize',
): number | undefined {
  const raw = query[key];
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw errors.validation([{ field: key, message: 'Must be a positive integer.' }]);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw errors.validation([{ field: key, message: 'Must be a positive integer.' }]);
  }
  return value;
}

function queryText(
  query: Record<string, string | undefined>,
  key: string,
  maxLength = 200,
): string | undefined {
  const value = query[key];
  if (value !== undefined && value.length > maxLength) {
    throw errors.validation([{ field: key, message: `Must be at most ${maxLength} characters.` }]);
  }
  return value;
}

function requireObjectBody(req: Request): Record<string, unknown> {
  const body: unknown = req.body ?? {};
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw errors.validation([{ field: 'body', message: 'A JSON object is required.' }]);
  }
  return body as Record<string, unknown>;
}

function writeScope(scope: AutomationScope) {
  return requireAutomationScope(scope);
}

async function idempotentWrite<T>(input: {
  req: Request;
  res: Response;
  entity: AutomationResourceType;
  cleanBody: Record<string, unknown>;
  run: () => Promise<T>;
  status?: number;
}): Promise<void> {
  const principal = authedAutomation(input.req);
  const key = validateIdempotencyKey(input.req.headers['idempotency-key']);
  const requestHash = automationRequestHash({
    method: input.req.method,
    path: input.req.path,
    body: input.cleanBody,
  });
  const result = await withAutomationIdempotency({
    principal,
    key,
    requestHash,
    entity: input.entity,
    run: input.run,
    fetch: (id) => fetchAutomationResource<T>(principal, input.entity, id),
  });
  if (result.replayed) input.res.setHeader('Idempotent-Replayed', 'true');
  input.res.status(result.replayed ? 200 : (input.status ?? 200)).json(result.value);
}

function validatedWrite(req: Request, resource: AutomationResourceType, update: boolean) {
  const raw = requireObjectBody(req);
  return validateAutomationWriteBody(resource, raw, { update });
}

// ---- meta -----------------------------------------------------------------

v1.get('/meta', automationReadLimiter, writeScope('meta:read'), async (_req, res) => {
  res.json(await getAutomationMeta());
});

// ---- accounts -------------------------------------------------------------

v1.get('/accounts', automationReadLimiter, writeScope('accounts:read'), async (req, res) => {
  const query = readQuery(req, ['q', 'sort', 'page', 'pageSize']);
  res.json(
    await listAutomationAccounts(authedAutomation(req), {
      q: queryText(query, 'q'),
      sort: queryText(query, 'sort'),
      page: integerQuery(query, 'page'),
      pageSize: integerQuery(query, 'pageSize'),
    }),
  );
});

v1.get('/accounts/:id', automationReadLimiter, writeScope('accounts:read'), async (req, res) => {
  res.json(await getAutomationAccount(authedAutomation(req), pstr(req.params.id)));
});

v1.post('/accounts', automationWriteLimiter, writeScope('accounts:write'), async (req, res) => {
  const body = validatedWrite(req, 'account', false);
  await idempotentWrite({
    req,
    res,
    entity: 'account',
    cleanBody: body,
    status: 201,
    run: () => createAutomationAccount(authedAutomation(req), body),
  });
});

v1.patch(
  '/accounts/:id',
  automationWriteLimiter,
  writeScope('accounts:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    const body = validatedWrite(req, 'account', true);
    await idempotentWrite({
      req,
      res,
      entity: 'account',
      cleanBody: body,
      run: () => updateAutomationAccount(authedAutomation(req), id, body),
    });
  },
);

// ---- contacts -------------------------------------------------------------

v1.get('/contacts', automationReadLimiter, writeScope('contacts:read'), async (req, res) => {
  const query = readQuery(req, ['q', 'status', 'page', 'pageSize']);
  const status = queryText(query, 'status', 20);
  if (status !== undefined && !['active', 'inactive'].includes(status)) {
    throw errors.validation([{ field: 'status', message: 'Unsupported status.' }]);
  }
  res.json(
    await listAutomationContacts(authedAutomation(req), {
      q: queryText(query, 'q'),
      status,
      page: integerQuery(query, 'page'),
      pageSize: integerQuery(query, 'pageSize'),
    }),
  );
});

v1.get('/contacts/:id', automationReadLimiter, writeScope('contacts:read'), async (req, res) => {
  res.json(await getAutomationContact(authedAutomation(req), pstr(req.params.id)));
});

v1.post('/contacts', automationWriteLimiter, writeScope('contacts:write'), async (req, res) => {
  const body = validatedWrite(req, 'contact', false);
  await idempotentWrite({
    req,
    res,
    entity: 'contact',
    cleanBody: body,
    status: 201,
    run: () => createAutomationContact(authedAutomation(req), body),
  });
});

v1.patch(
  '/contacts/:id',
  automationWriteLimiter,
  writeScope('contacts:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    const body = validatedWrite(req, 'contact', true);
    await idempotentWrite({
      req,
      res,
      entity: 'contact',
      cleanBody: body,
      run: () => updateAutomationContact(authedAutomation(req), id, body),
    });
  },
);

// ---- opportunities --------------------------------------------------------

v1.get(
  '/opportunities',
  automationReadLimiter,
  writeScope('opportunities:read'),
  async (req, res) => {
    const query = readQuery(req, ['stageId', 'accountId', 'contactId', 'page', 'pageSize']);
    res.json(
      await listAutomationOpportunities(authedAutomation(req), {
        stageId: queryText(query, 'stageId', 36),
        accountId: queryText(query, 'accountId', 36),
        contactId: queryText(query, 'contactId', 36),
        page: integerQuery(query, 'page'),
        pageSize: integerQuery(query, 'pageSize'),
      }),
    );
  },
);

v1.get(
  '/opportunities/:id',
  automationReadLimiter,
  writeScope('opportunities:read'),
  async (req, res) => {
    res.json(await getAutomationOpportunity(authedAutomation(req), pstr(req.params.id)));
  },
);

v1.post(
  '/opportunities',
  automationWriteLimiter,
  writeScope('opportunities:write'),
  async (req, res) => {
    const body = validatedWrite(req, 'opportunity', false);
    await idempotentWrite({
      req,
      res,
      entity: 'opportunity',
      cleanBody: body,
      status: 201,
      run: () => createAutomationOpportunity(authedAutomation(req), body),
    });
  },
);

v1.patch(
  '/opportunities/:id',
  automationWriteLimiter,
  writeScope('opportunities:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    const body = validatedWrite(req, 'opportunity', true);
    await idempotentWrite({
      req,
      res,
      entity: 'opportunity',
      cleanBody: body,
      run: () => updateAutomationOpportunity(authedAutomation(req), id, body),
    });
  },
);

v1.post(
  '/opportunities/:id/stage',
  automationWriteLimiter,
  writeScope('opportunities:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    const raw = requireObjectBody(req);
    const allowed = ['toStageId', 'probabilityChoice', 'lossReason'];
    const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
    if (unknown.length) {
      throw errors.validation(unknown.map((key) => ({ field: key, message: 'Unknown field.' })));
    }
    await idempotentWrite({
      req,
      res,
      entity: 'opportunity',
      cleanBody: raw,
      run: () => moveAutomationOpportunityStage(authedAutomation(req), id, raw),
    });
  },
);

// ---- tasks ----------------------------------------------------------------

v1.get('/tasks', automationReadLimiter, writeScope('tasks:read'), async (req, res) => {
  const query = readQuery(req, ['status', 'priority', 'related', 'page', 'pageSize']);
  res.json(
    await listAutomationTasks(authedAutomation(req), {
      status: queryText(query, 'status', 20),
      priority: queryText(query, 'priority', 20),
      related: queryText(query, 'related', 20),
      page: integerQuery(query, 'page'),
      pageSize: integerQuery(query, 'pageSize'),
    }),
  );
});

v1.get('/tasks/:id', automationReadLimiter, writeScope('tasks:read'), async (req, res) => {
  res.json(await getAutomationTask(authedAutomation(req), pstr(req.params.id)));
});

v1.post('/tasks', automationWriteLimiter, writeScope('tasks:write'), async (req, res) => {
  const body = validatedWrite(req, 'task', false);
  await idempotentWrite({
    req,
    res,
    entity: 'task',
    cleanBody: body,
    status: 201,
    run: () => createAutomationTask(authedAutomation(req), body),
  });
});

v1.patch('/tasks/:id', automationWriteLimiter, writeScope('tasks:write'), async (req, res) => {
  const id = pstr(req.params.id);
  const body = validatedWrite(req, 'task', true);
  await idempotentWrite({
    req,
    res,
    entity: 'task',
    cleanBody: body,
    run: () => updateAutomationTask(authedAutomation(req), id, body),
  });
});

v1.post(
  '/tasks/:id/complete',
  automationWriteLimiter,
  writeScope('tasks:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    await idempotentWrite({
      req,
      res,
      entity: 'task',
      cleanBody: {},
      run: () => completeAutomationTask(authedAutomation(req), id),
    });
  },
);

v1.post(
  '/tasks/:id/reopen',
  automationWriteLimiter,
  writeScope('tasks:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    await idempotentWrite({
      req,
      res,
      entity: 'task',
      cleanBody: {},
      run: () => reopenAutomationTask(authedAutomation(req), id),
    });
  },
);

// ---- interactions ---------------------------------------------------------

v1.get(
  '/interactions',
  automationReadLimiter,
  writeScope('interactions:read'),
  async (req, res) => {
    const query = readQuery(req, [
      'contactId',
      'accountId',
      'opportunityId',
      'taskId',
      'page',
      'pageSize',
    ]);
    res.json(
      await listAutomationInteractions(authedAutomation(req), {
        contactId: queryText(query, 'contactId', 36),
        accountId: queryText(query, 'accountId', 36),
        opportunityId: queryText(query, 'opportunityId', 36),
        taskId: queryText(query, 'taskId', 36),
        page: integerQuery(query, 'page'),
        pageSize: integerQuery(query, 'pageSize'),
      }),
    );
  },
);

v1.get(
  '/interactions/:id',
  automationReadLimiter,
  writeScope('interactions:read'),
  async (req, res) => {
    res.json(await getAutomationInteraction(authedAutomation(req), pstr(req.params.id)));
  },
);

v1.post(
  '/interactions',
  automationWriteLimiter,
  writeScope('interactions:write'),
  async (req, res) => {
    const body = validatedWrite(req, 'interaction', false);
    await idempotentWrite({
      req,
      res,
      entity: 'interaction',
      cleanBody: body,
      status: 201,
      run: () => createAutomationInteraction(authedAutomation(req), body),
    });
  },
);

v1.patch(
  '/interactions/:id',
  automationWriteLimiter,
  writeScope('interactions:write'),
  async (req, res) => {
    const id = pstr(req.params.id);
    const body = validatedWrite(req, 'interaction', true);
    await idempotentWrite({
      req,
      res,
      entity: 'interaction',
      cleanBody: body,
      run: () => updateAutomationInteraction(authedAutomation(req), id, body),
    });
  },
);

automationRouter.use((_req, _res, next) => {
  next(errors.notFound('not_found', 'Automation endpoint not found.'));
});

import { Router, type Request } from 'express';
import { env } from '../config.ts';
import { errors } from '../lib/errors.ts';
import { pstr } from '../lib/query.ts';
import { assertUuidParam } from '../lib/automation-validation.ts';
import { authedUser } from '../middleware/auth.ts';
import * as admin from '../services/automation-admin-service.ts';

export const automationAdminRouter = Router();

automationAdminRouter.use((_req, _res, next) => {
  if (!env.automation.enabled) {
    next(errors.notFound('not_found', 'Automation is not enabled.'));
    return;
  }
  next();
});

function body(req: Request): Record<string, unknown> {
  const value: unknown = req.body ?? {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw errors.validation([{ field: 'body', message: 'A JSON object is required.' }]);
  }
  return value as Record<string, unknown>;
}

function queryString(req: Request, key: string): string | undefined {
  const value = req.query[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw errors.validation([{ field: key, message: 'Must be a single value.' }]);
  }
  return value;
}

automationAdminRouter.get('/clients', async (_req, res) => {
  res.json({ items: await admin.listAutomationClients() });
});

automationAdminRouter.post('/clients', async (req, res) => {
  const input = body(req);
  const result = await admin.createAutomationClient(
    input,
    authedUser(req).id,
    input.confirmWorkspace === true,
  );
  res.status(201).json(result);
});

automationAdminRouter.patch('/clients/:id', async (req, res) => {
  const input = body(req);
  res.json(
    await admin.updateAutomationClient(
      assertUuidParam(pstr(req.params.id)),
      input,
      input.confirmWorkspace === true,
    ),
  );
});

automationAdminRouter.post('/clients/:id/rotate-secret', async (req, res) => {
  res.json(await admin.rotateAutomationClientSecret(assertUuidParam(pstr(req.params.id))));
});

automationAdminRouter.post('/clients/:id/revoke', async (req, res) => {
  res.json(await admin.revokeAutomationClient(assertUuidParam(pstr(req.params.id))));
});

automationAdminRouter.get('/webhooks', async (_req, res) => {
  res.json({ items: await admin.listAutomationWebhooks() });
});

automationAdminRouter.post('/webhooks', async (req, res) => {
  res.status(201).json(await admin.createAutomationWebhook(body(req), authedUser(req).id));
});

automationAdminRouter.patch('/webhooks/:id', async (req, res) => {
  res.json(await admin.updateAutomationWebhook(assertUuidParam(pstr(req.params.id)), body(req)));
});

automationAdminRouter.post('/webhooks/:id/rotate-secret', async (req, res) => {
  res.json(await admin.rotateAutomationWebhookSecret(assertUuidParam(pstr(req.params.id))));
});

automationAdminRouter.post('/webhooks/:id/pause', async (req, res) => {
  res.json(await admin.setAutomationWebhookStatus(assertUuidParam(pstr(req.params.id)), 'paused'));
});

automationAdminRouter.post('/webhooks/:id/resume', async (req, res) => {
  res.json(await admin.setAutomationWebhookStatus(assertUuidParam(pstr(req.params.id)), 'active'));
});

automationAdminRouter.post('/webhooks/:id/revoke', async (req, res) => {
  res.json(await admin.setAutomationWebhookStatus(assertUuidParam(pstr(req.params.id)), 'revoked'));
});

automationAdminRouter.get('/deliveries', async (req, res) => {
  const webhookId = queryString(req, 'webhookId');
  if (webhookId !== undefined) assertUuidParam(webhookId, 'webhookId');
  res.json({
    items: await admin.listAutomationDeliveries({
      webhookId,
      status: queryString(req, 'status'),
    }),
  });
});

automationAdminRouter.post('/deliveries/:id/retry', async (req, res) => {
  res.json(await admin.retryAutomationDelivery(assertUuidParam(pstr(req.params.id))));
});

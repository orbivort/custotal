// Transactional outbox for automation webhooks.
//
// Only interactive (human) request contexts emit events. Automation-originated
// writes, imports, restores and direct service calls are deliberately silent,
// which prevents feedback loops and bulk event floods.
import type { Prisma } from '../generated/prisma/client.ts';
import type {
  AutomationEventPayload,
  AutomationEventType,
  AutomationResourceType,
} from '@custotal/contracts/automation';
import { currentRequestContext } from '../lib/request-context.ts';

export async function emitAutomationEvent(
  tx: Prisma.TransactionClient,
  input: {
    type: AutomationEventType;
    resourceType: AutomationResourceType;
    resourceId: string;
  },
): Promise<void> {
  const context = currentRequestContext();
  if (!context?.actor || context.actor.type === 'automation') return;

  const webhooks = await tx.automationWebhook.findMany({
    where: { status: 'active', events: { has: input.type } },
    select: { id: true },
  });
  if (webhooks.length === 0) return;

  const created = await tx.automationEvent.create({
    data: {
      type: input.type,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      body: '',
    },
    select: { id: true, occurredAt: true },
  });
  const payload: AutomationEventPayload = {
    id: created.id,
    type: input.type,
    occurredAt: created.occurredAt.toISOString(),
    resource: { type: input.resourceType, id: input.resourceId },
  };
  await tx.automationEvent.update({
    where: { id: created.id },
    data: { body: JSON.stringify(payload) },
  });
  await tx.automationDelivery.createMany({
    data: webhooks.map((webhook) => ({
      webhookId: webhook.id,
      eventId: created.id,
    })),
  });
}

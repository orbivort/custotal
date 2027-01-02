// Single-flight polling worker for queued webhook deliveries. Multiple API
// processes may safely run this: delivery rows are claimed with row locks.
import { env } from '../config.ts';
import { logger } from '../logger.ts';
import { processDeliveryBatch } from '../services/webhook-delivery-service.ts';

const POLL_INTERVAL_MS = 2000;

let timer: NodeJS.Timeout | undefined;
let inFlight = false;
let stopped = false;

async function runOnce(): Promise<void> {
  if (inFlight || stopped) return;
  inFlight = true;
  try {
    const result = await processDeliveryBatch({ limit: 5 });
    if (result.claimed > 0) {
      logger.info(
        { action: 'automation.delivery', ...result },
        'Automation webhook deliveries processed',
      );
    }
  } catch (err: unknown) {
    logger.error({ err, action: 'automation.delivery' }, 'Automation delivery batch failed');
  } finally {
    inFlight = false;
  }
}

export function startAutomationWorker(): void {
  if (!env.automation.workerEnabled || !env.automation.webhooksEnabled) {
    logger.info({ action: 'automation.delivery' }, 'Automation webhook worker disabled');
    return;
  }
  stopped = false;
  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void runOnce().finally(schedule);
    }, POLL_INTERVAL_MS);
    timer.unref();
  };
  void runOnce();
  schedule();
  logger.info({ action: 'automation.delivery' }, 'Automation webhook worker armed');
}

export function stopAutomationWorker(): void {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = undefined;
}

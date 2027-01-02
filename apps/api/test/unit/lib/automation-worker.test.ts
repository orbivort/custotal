// Unit tests for the automation delivery polling worker. The delivery service
// and logger are mocked at the module boundary; fake timers drive the poll loop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { processDeliveryBatch, loggerInfo, loggerError } = vi.hoisted(() => ({
  processDeliveryBatch: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('../../../src/services/webhook-delivery-service.ts', () => ({
  processDeliveryBatch,
}));

vi.mock('../../../src/config.ts', () => ({
  env: { automation: { workerEnabled: true, webhooksEnabled: true } },
}));

vi.mock('../../../src/logger.ts', () => ({
  logger: { info: loggerInfo, error: loggerError },
}));

import { startAutomationWorker, stopAutomationWorker } from '../../../src/lib/automation-worker.ts';

const batchResult = (claimed: number) => ({
  claimed,
  delivered: Math.max(0, claimed - 1),
  dead: 0,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  stopAutomationWorker();
  vi.useRealTimers();
});

describe('startAutomationWorker', () => {
  it('logs and does nothing when the worker is disabled', async () => {
    const { env } = await import('../../../src/config.ts');
    const automation = env.automation as { workerEnabled: boolean; webhooksEnabled: boolean };
    automation.workerEnabled = false;
    try {
      startAutomationWorker();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(processDeliveryBatch).not.toHaveBeenCalled();
      expect(loggerInfo).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'automation.delivery' }),
        'Automation webhook worker disabled',
      );
    } finally {
      automation.workerEnabled = true;
    }
  });

  it('does nothing when webhooks are disabled even if the worker is enabled', async () => {
    const { env } = await import('../../../src/config.ts');
    const automation = env.automation as { workerEnabled: boolean; webhooksEnabled: boolean };
    automation.webhooksEnabled = false;
    try {
      startAutomationWorker();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(processDeliveryBatch).not.toHaveBeenCalled();
    } finally {
      automation.webhooksEnabled = true;
    }
  });

  it('runs immediately, then polls every 2 seconds', async () => {
    processDeliveryBatch.mockResolvedValue(batchResult(0));
    startAutomationWorker();

    await vi.advanceTimersByTimeAsync(0);
    expect(processDeliveryBatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(processDeliveryBatch).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(4000);
    expect(processDeliveryBatch).toHaveBeenCalledTimes(4);

    expect(processDeliveryBatch).toHaveBeenCalledWith({ limit: 5 });
  });

  it('logs each batch that claimed deliveries', async () => {
    processDeliveryBatch.mockResolvedValue(batchResult(3));
    startAutomationWorker();
    await vi.advanceTimersByTimeAsync(0);

    expect(loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'automation.delivery', claimed: 3, delivered: 2, dead: 0 }),
      'Automation webhook deliveries processed',
    );
  });

  it('stays silent for an empty poll', async () => {
    processDeliveryBatch.mockResolvedValue(batchResult(0));
    startAutomationWorker();
    await vi.advanceTimersByTimeAsync(0);
    expect(loggerInfo).not.toHaveBeenCalledWith(
      expect.anything(),
      'Automation webhook deliveries processed',
    );
  });

  it('logs failures and keeps polling afterwards', async () => {
    processDeliveryBatch.mockRejectedValueOnce(new Error('db down'));
    processDeliveryBatch.mockResolvedValue(batchResult(0));
    startAutomationWorker();

    await vi.advanceTimersByTimeAsync(0);
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'automation.delivery' }),
      'Automation delivery batch failed',
    );

    await vi.advanceTimersByTimeAsync(2000);
    expect(processDeliveryBatch).toHaveBeenCalledTimes(2);
  });

  it('stops polling after stopAutomationWorker', async () => {
    processDeliveryBatch.mockResolvedValue(batchResult(0));
    startAutomationWorker();
    await vi.advanceTimersByTimeAsync(0);
    expect(processDeliveryBatch).toHaveBeenCalledTimes(1);

    stopAutomationWorker();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(processDeliveryBatch).toHaveBeenCalledTimes(1);
  });
});

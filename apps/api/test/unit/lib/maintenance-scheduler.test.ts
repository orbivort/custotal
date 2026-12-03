// Unit tests for the in-process daily purge scheduler (FR-CC-05, ADR-0007).
//
// Pure unit tests: config, logger, the Prisma singleton and the purge service are
// mocked at their module boundaries, so nothing touches a database and no real
// purge ever runs. `setTimeout`/`clearTimeout` are stubbed with doubles that
// record the callback, delay and returned handle, which lets a test fire a tick
// synchronously and then inspect the re-arm / unref / cancel behaviour. `Date` is
// faked so the delay computed by `msUntilNextTime` is deterministic.
//
// The scheduler keeps its timer in module-level state, so every test reloads the
// module (vi.resetModules + dynamic import) to start from an unarmed scheduler.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: {
    maintenancePurgeEnabled: true,
    maintenancePurgeHour: 2,
    maintenancePurgeMinute: 5,
  },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  // Opaque stand-in for the PrismaClient singleton: the purge service is mocked,
  // so the only thing under test is that the singleton is passed through.
  prisma: { kind: 'prisma-client' },
  purgeExpiredRecords: vi.fn<(client: unknown) => Promise<number>>(),
}));

vi.mock('../../../src/config.ts', () => ({ env: mocks.env }));

vi.mock('../../../src/logger.ts', () => ({ logger: mocks.logger }));

vi.mock('../../../src/db.ts', () => ({ prisma: mocks.prisma }));

vi.mock('../../../src/services/purge-service.ts', () => ({
  purgeExpiredRecords: mocks.purgeExpiredRecords,
}));

type Scheduler = typeof import('../../../src/lib/maintenance-scheduler.ts');

/** A recorded `setTimeout` call plus the fake handle handed back to the caller. */
interface TimerDouble {
  callback: () => void;
  delay: number;
  handle: NodeJS.Timeout;
  unref: Mock;
}

const DEFAULT_ENV = {
  maintenancePurgeEnabled: true,
  maintenancePurgeHour: 2,
  maintenancePurgeMinute: 5,
} as const;

/** 2026-01-15 01:00 server-local — 65 minutes before the default 02:05 run. */
const NOW = new Date(2026, 0, 15, 1, 0, 0, 0);
const MINUTE_MS = 60_000;

let timers: TimerDouble[];
let cleared: NodeJS.Timeout[];

/** Import the scheduler with a fresh module-level timer/in-flight state. */
async function load(): Promise<Scheduler> {
  return import('../../../src/lib/maintenance-scheduler.ts');
}

/** Let the scheduler's promise chain (await purge → log → finally) settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.assign(mocks.env, DEFAULT_ENV);
  mocks.purgeExpiredRecords.mockResolvedValue(0);
  timers = [];
  cleared = [];

  // Only `Date` is faked: the timer itself is replaced by the recording stub so
  // a test can fire the callback directly instead of advancing a clock.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);

  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number) => {
    const unref = vi.fn();
    const handle = { unref } as unknown as NodeJS.Timeout;
    timers.push({ callback, delay: delay ?? 0, handle, unref });
    return handle;
  }) as unknown as typeof globalThis.setTimeout);

  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle: NodeJS.Timeout) => {
    cleared.push(handle);
  }) as unknown as typeof globalThis.clearTimeout);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startMaintenanceScheduler — disabled by configuration', () => {
  it('logs that it is disabled and arms no timer', async () => {
    mocks.env.maintenancePurgeEnabled = false;
    const { startMaintenanceScheduler } = await load();

    startMaintenanceScheduler();

    expect(mocks.logger.info).toHaveBeenCalledWith(
      { action: 'maintenance.purge' },
      'In-process purge scheduler disabled',
    );
    expect(timers).toHaveLength(0);
    expect(mocks.purgeExpiredRecords).not.toHaveBeenCalled();
  });
});

describe('startMaintenanceScheduler — armed', () => {
  it('arms one timer for the delay to the configured wall-clock time', async () => {
    const { startMaintenanceScheduler } = await load();

    startMaintenanceScheduler();

    expect(timers).toHaveLength(1);
    // 01:00 → 02:05 is exactly 65 minutes.
    expect(timers[0]!.delay).toBe(65 * MINUTE_MS);
    // `unref` keeps the timer from holding the event loop open on shutdown.
    expect(timers[0]!.unref).toHaveBeenCalledTimes(1);
    expect(mocks.logger.info).toHaveBeenCalledWith(
      { action: 'maintenance.purge', at: '02:05', timezone: 'server-local' },
      'In-process purge scheduler armed (daily)',
    );
  });

  it('zero-pads both the hour and the minute in the logged time', async () => {
    Object.assign(mocks.env, { maintenancePurgeHour: 9, maintenancePurgeMinute: 5 });
    const { startMaintenanceScheduler } = await load();

    startMaintenanceScheduler();

    expect(mocks.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ at: '09:05' }),
      'In-process purge scheduler armed (daily)',
    );
  });
});

describe('scheduled purge run', () => {
  it('purges through the shared Prisma client and logs the result', async () => {
    mocks.purgeExpiredRecords.mockResolvedValue(7);
    const { startMaintenanceScheduler } = await load();
    startMaintenanceScheduler();

    timers[0]!.callback();
    await flush();

    expect(mocks.purgeExpiredRecords).toHaveBeenCalledWith(mocks.prisma);
    expect(mocks.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'maintenance.purge',
        purged: 7,
        durationMs: expect.any(Number),
      }),
      'Scheduled soft-delete purge completed',
    );
  });

  it('re-arms the timer after a run so the purge repeats daily', async () => {
    const { startMaintenanceScheduler } = await load();
    startMaintenanceScheduler();

    timers[0]!.callback();
    await flush();

    expect(timers).toHaveLength(2);
    expect(timers[1]!.delay).toBe(timers[0]!.delay);
    expect(timers[1]!.unref).toHaveBeenCalledTimes(1);
  });

  it('skips a tick while the previous purge is still running (single-flight)', async () => {
    let finishPurge!: (purged: number) => void;
    mocks.purgeExpiredRecords.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finishPurge = resolve;
        }),
    );
    const { startMaintenanceScheduler } = await load();
    startMaintenanceScheduler();

    // Two ticks against the same in-flight run: the second must bail out.
    const tick = timers[0]!.callback;
    tick();
    tick();
    await flush();

    expect(mocks.purgeExpiredRecords).toHaveBeenCalledTimes(1);
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      { action: 'maintenance.purge' },
      'Skipped: previous purge is still running',
    );

    finishPurge(4);
    await flush();

    expect(mocks.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ purged: 4 }),
      'Scheduled soft-delete purge completed',
    );
  });

  it('contains a failing purge, logs the error, and stays scheduled', async () => {
    const failure = new Error('purge exploded');
    mocks.purgeExpiredRecords.mockRejectedValue(failure);
    const { startMaintenanceScheduler } = await load();
    startMaintenanceScheduler();

    timers[0]!.callback();
    await flush();

    // The error is logged and swallowed so it never reaches the process-level
    // crash handlers; the run is not reported as completed.
    expect(mocks.logger.error).toHaveBeenCalledWith(
      { err: failure, action: 'maintenance.purge' },
      'Scheduled soft-delete purge failed',
    );
    expect(mocks.logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Scheduled soft-delete purge completed',
    );

    // A failed run is still rescheduled ...
    expect(timers).toHaveLength(2);

    // ... and the in-flight guard is released for the next run.
    mocks.purgeExpiredRecords.mockResolvedValue(2);
    timers[1]!.callback();
    await flush();

    expect(mocks.purgeExpiredRecords).toHaveBeenCalledTimes(2);
    expect(mocks.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ purged: 2 }),
      'Scheduled soft-delete purge completed',
    );
  });
});

describe('stopMaintenanceScheduler', () => {
  it('cancels the pending timer', async () => {
    const { startMaintenanceScheduler, stopMaintenanceScheduler } = await load();
    startMaintenanceScheduler();
    const { handle } = timers[0]!;

    stopMaintenanceScheduler();

    expect(cleared).toEqual([handle]);
  });

  it('is a no-op when no timer is armed', async () => {
    const { stopMaintenanceScheduler } = await load();

    stopMaintenanceScheduler();

    expect(cleared).toHaveLength(0);
  });

  it('clears the current timer only once when called twice', async () => {
    const { startMaintenanceScheduler, stopMaintenanceScheduler } = await load();
    startMaintenanceScheduler();
    const { handle } = timers[0]!;

    stopMaintenanceScheduler();
    stopMaintenanceScheduler();

    expect(cleared).toEqual([handle]);
  });
});

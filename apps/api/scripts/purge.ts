// CLI entry for the scheduled soft-delete purge (FR-CC-05). The reference
// checks, retention window, and batch sizing live in
// src/services/purge-service.ts, which the integration suite exercises
// directly; this file only wires up the environment and the database client.
//
// Run out of process on a schedule (see docs/restore-procedure.md) — never on
// the request path. The scheduler should call `pnpm maintenance` so the backup
// runs first.
import { PrismaClient } from '../src/generated/prisma/client.ts';
import { PrismaPg } from '@prisma/adapter-pg';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { resolveDatabaseUrl } from '../src/db-url.ts';
import { DEFAULT_PURGE_BATCH_SIZE, purgeExpiredRecords } from '../src/services/purge-service.ts';

// Workspace-root `.env` (one development file for every tool — see /.env.example).
// Resolved from this file, not process.cwd(): a scheduled job may be started from
// any directory, and a cwd-relative lookup silently finds nothing when it is not
// the package root.
try {
  loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch {
  // rely on exported env
}

// Same derivation as the server, so the purge can never target a different
// database than the one the API is using.
const url = resolveDatabaseUrl();

// Optional performance knob: bounded batches keep a large backlog from becoming
// one long transaction / unbounded `IN (...)` list. Invalid values fall back.
const requestedBatch = Number(process.env.PURGE_BATCH_SIZE);
const batchSize =
  Number.isFinite(requestedBatch) && requestedBatch > 0
    ? Math.floor(requestedBatch)
    : DEFAULT_PURGE_BATCH_SIZE;

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

async function main(): Promise<void> {
  const purged = await purgeExpiredRecords(prisma, { batchSize });
  console.log(`[purge] removed ${purged} expired soft-deleted records`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

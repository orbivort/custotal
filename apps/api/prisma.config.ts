// Prisma 7 configuration. Datasource URLs for Migrate/Studio live here instead of
// schema.prisma; the runtime client connects through a driver adapter (see src/db.ts).
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';
import { resolveDatabaseUrl } from './src/db-url.ts';

// Loads the workspace-root `.env` (one development file for every tool — see
// /.env.example). Resolved from this file rather than process.cwd() so the CLI
// behaves the same whether it is invoked from apps/api or the workspace root.
try {
  loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
} catch {
  // The file is optional when the environment already exports the variables
  // (CI, containers, production).
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  // Derived from POSTGRES_* exactly as the server derives it, so `prisma migrate`
  // and the running API can never point at different databases.
  datasource: {
    url: resolveDatabaseUrl(),
  },
  migrations: {
    path: 'prisma/migrations',
  },
});

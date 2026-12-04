// Idempotent first-administrator bootstrap (production-safe; never wipes data).
//
// Fills the gap left by the demo seed: on a freshly migrated database there is no
// way to sign in, because user creation is admin-guarded (POST /api/admin/users)
// and the seed is destructive. This script provisions exactly the first
// administrator and touches nothing else.
//
// Usage (from any directory; the workspace-root .env is loaded automatically):
//   pnpm db:create-admin
//
// Environment:
//   ADMIN_EMAIL     required  sign-in email for the administrator
//   ADMIN_NAME      optional  display name (defaults to the email local-part)
//   ADMIN_PASSWORD  optional  password; when omitted a high-entropy temporary
//                             credential is generated, printed once, and the
//                             account is flagged mustChangePassword so it must
//                             be rotated at first sign-in.
//
// Single-administrator policy: if an administrator already exists, this script
// refuses to create or promote a second one and exits non-zero. Re-running for
// the existing administrator's own email stays a no-op.
//
// Safe to run repeatedly (idempotent, keyed on ADMIN_EMAIL):
//   - no user with that email       -> create it as admin
//   - user exists, already admin    -> no-op, exit 0
//   - user exists with another role -> promote to admin (password untouched)
//   - a different admin exists      -> fail; only one admin user is permitted
import { PrismaClient } from '../src/generated/prisma/client.ts';
import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { resolveDatabaseUrl } from '../src/db-url.ts';
import { isValidEmail } from '../src/lib/validation.ts';

// Must match BCRYPT_ROUNDS in src/services/auth-service.ts so the credential this
// script writes verifies identically at sign-in.
const BCRYPT_ROUNDS = 10;
const MIN_PASSWORD_LENGTH = 8;

// Workspace-root `.env` (one development file for every tool — see /.env.example).
// Resolved from this file, not process.cwd(): the script may be started from any
// directory, and a cwd-relative lookup silently finds nothing when it is not the
// package root.
try {
  loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch {
  // rely on exported env
}

// Same derivation as the server, so the administrator is always written to the
// database the API actually uses.
const connectionString = resolveDatabaseUrl();

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

function fail(message: string): never {
  console.error(`[create-admin] ${message}`);
  process.exit(1);
}

// A connection failure is the likeliest way this script dies on a fresh machine,
// and the report Prisma gives for it is an empty-message stack trace: the pg
// driver surfaces only the OS errno (ECONNREFUSED), never the address it tried.
// Translating that into the one instruction the operator needs is the difference
// between a five-second fix and a debugging session.
const UNREACHABLE_CODES: readonly string[] = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'P1001', // Prisma: can't reach the database server
  'P1002', // Prisma: the database server timed out
  'P1008', // Prisma: operation timed out
  'P1017', // Prisma: server closed the connection
];

const REJECTED_CODES: readonly string[] = [
  'P1000', // Prisma: authentication failed
  '28000', // PostgreSQL: invalid authorization specification
  '28P01', // PostgreSQL: invalid password
  '3D000', // PostgreSQL: database does not exist
];

/**
 * Error codes on `err` and anywhere down its `cause` chain, as strings — the
 * driver reports the OS errno on `code`, Prisma reports `P1xxx` on `code` or
 * `errorCode`. Bounded so a self-referential cause cannot loop.
 */
function codesOf(err: unknown, depth = 0): string[] {
  if (depth > 3 || typeof err !== 'object' || err === null) return [];
  const record = err as Record<string, unknown>;
  const codes: string[] = [];
  for (const key of ['code', 'errorCode'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') codes.push(value);
    else if (typeof value === 'number') codes.push(String(value));
  }
  return codes.concat(codesOf(record.cause, depth + 1));
}

/** `host:port/database` of the resolved connection — never the credentials. */
function describeTarget(): string {
  try {
    const url = new URL(connectionString);
    const database = url.pathname.replace(/^\//, '') || '(none)';
    return `${url.hostname}:${url.port || '5432'}/${database}`;
  } catch {
    return '(DATABASE_URL is not a parseable connection URI)';
  }
}

/** Operator-facing explanation for a connection failure, or null if unrelated. */
function connectionHint(err: unknown): string | null {
  const codes = codesOf(err);

  if (codes.some((code) => UNREACHABLE_CODES.includes(code))) {
    return [
      `no PostgreSQL server answered at ${describeTarget()}.`,
      '  Start the development database:',
      '    pnpm docker:db:up',
      '  If it is already running inside the Compose stack, note that the production',
      '  stack does not publish a host port (the API reaches it as `db:5432`), so',
      '  either publish POSTGRES_PORT — docker/compose.parity.yaml does — or point',
      '  DATABASE_URL at a server this host can dial.',
    ].join('\n');
  }

  if (codes.some((code) => REJECTED_CODES.includes(code))) {
    return [
      `${describeTarget()} refused the connection (credentials or database name).`,
      '  Check POSTGRES_USER / POSTGRES_PASSWORD / POSTGRES_DB in the root .env,',
      '  then re-run `pnpm docker:db:up` so the container is created from the same',
      '  values — it only reads them when the volume is first initialised.',
    ].join('\n');
  }

  return null;
}

function generateTempPassword(): string {
  return randomBytes(9).toString('base64url'); // 12 chars, high entropy
}

async function main(): Promise<void> {
  const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const name = (process.env.ADMIN_NAME ?? '').trim() || email.split('@')[0] || 'Administrator';
  const suppliedPassword = process.env.ADMIN_PASSWORD ?? '';

  if (!email) fail('ADMIN_EMAIL is required (e.g. ADMIN_EMAIL=admin@example.com).');
  if (!isValidEmail(email)) fail(`ADMIN_EMAIL "${email}" is not a valid email address.`);
  if (suppliedPassword && suppliedPassword.length < MIN_PASSWORD_LENGTH) {
    fail(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }

  const [existing, existingAdmin] = await Promise.all([
    prisma.user.findUnique({ where: { email } }),
    prisma.user.findFirst({ where: { role: 'admin' }, select: { email: true } }),
  ]);

  // Enforce the single-administrator policy before creating or promoting anyone.
  // Re-running for the existing administrator's own email is still a no-op below.
  if (existingAdmin && existingAdmin.email !== email) {
    fail(
      `an administrator (${existingAdmin.email}) already exists — only one admin user is permitted, ` +
        `so ${email} was not created or promoted.`,
    );
  }

  if (existing) {
    if (existing.role === 'admin') {
      console.log(`[create-admin] ${email} is already an administrator — no changes made.`);
      return;
    }
    await prisma.user.update({ where: { id: existing.id }, data: { role: 'admin' } });
    console.log(
      `[create-admin] ${email} existed as "${existing.role}" — promoted to administrator (password unchanged).`,
    );
    return;
  }

  const generated = suppliedPassword === '';
  const password = generated ? generateTempPassword() : suppliedPassword;
  const user = await prisma.user.create({
    data: {
      name,
      email,
      role: 'admin',
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
      // A generated credential is temporary: force rotation on first sign-in.
      mustChangePassword: generated,
    },
    select: { id: true, email: true, name: true },
  });

  console.log(`[create-admin] created administrator ${user.email} (${user.name}), id=${user.id}.`);
  if (generated) {
    console.log('');
    console.log(`[create-admin] Temporary password: ${password}`);
    console.log('[create-admin] Shown once — the user must change it at first sign-in.');
    console.log('[create-admin] Share it out-of-band, then clear it from your shell history.');
  } else {
    console.log('[create-admin] Sign in with ADMIN_PASSWORD, then change it from the app.');
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err: unknown) => {
    const hint = connectionHint(err);
    if (hint === null) {
      console.error(err);
    } else {
      console.error(`[create-admin] cannot use the database — ${hint}`);
      // Name the failure without dumping a stack, and without echoing the
      // connection string: it carries the database password.
      const name = err instanceof Error ? err.name : 'unknown error';
      const code = codesOf(err)[0] ?? 'no code';
      console.error(`[create-admin] underlying error: ${name} (${code})`);
    }
    await prisma.$disconnect();
    process.exit(1);
  });

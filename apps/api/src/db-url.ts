// One place decides which database the process talks to.
//
// The configuration model (see /.env.example) puts the connection *parts* in the
// environment — POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB, POSTGRES_HOST,
// POSTGRES_PORT — and derives the connection string from them. Three consumers
// share this module, so they cannot disagree: the server (src/config.ts), the
// Prisma CLI (prisma.config.ts) and the operator scripts (scripts/backup.ts,
// scripts/purge.ts).
//
// Deriving instead of writing the URL is what lets one env file serve every
// setup: the parts are identical on a laptop and in a container, and only
// POSTGRES_HOST differs — `localhost` locally, `db` inside the compose network.
// Compose sets that one key (docker/compose.yaml); nothing else has to change.
//
// DATABASE_URL remains a supported override and wins wherever it is set, which is
// how a database outside the compose stack is used (managed PostgreSQL, a
// sidecar, `?sslmode=require`). TEST_DATABASE_URL likewise overrides the derived
// test database, which is the same server with a `_test` suffix on the name.

const DEFAULT_USER = 'custotal';
const DEFAULT_PASSWORD = 'custotal';
const DEFAULT_DATABASE = 'custotal';
const DEFAULT_HOST = 'localhost';
const DEFAULT_PORT = '5432';

/**
 * Passwords that ship in the template. Deploying with one of these is the exact
 * copy-paste mistake the old `CHANGE_ME` placeholder relied on a human to
 * notice; src/config.ts refuses to start in production when it sees one.
 */
export const WEAK_DATABASE_PASSWORDS: readonly string[] = [
  'custotal',
  'postgres',
  'password',
  'changeme',
  'change_me',
  'secret',
];

function text(value: string | undefined): string {
  return (value ?? '').trim();
}

/**
 * Builds `postgresql://user:password@host:port/database`.
 *
 * Credentials are percent-encoded, so a password containing `#`, `/`, `%` or `@`
 * produces a valid URL. Writing the URL by hand cannot do this — those
 * characters silently truncate it or make it unparseable — which is the second
 * reason the parts are the source and the string is derived.
 */
function fromParts(source: NodeJS.ProcessEnv, database: string): string {
  const user = encodeURIComponent(text(source.POSTGRES_USER) || DEFAULT_USER);
  const password = encodeURIComponent(text(source.POSTGRES_PASSWORD) || DEFAULT_PASSWORD);
  const host = text(source.POSTGRES_HOST) || DEFAULT_HOST;
  const port = text(source.POSTGRES_PORT) || DEFAULT_PORT;
  return `postgresql://${user}:${password}@${host}:${port}/${database}`;
}

/** Connection string for the application database. */
export function resolveDatabaseUrl(source: NodeJS.ProcessEnv = process.env): string {
  const explicit = text(source.DATABASE_URL);
  if (explicit !== '') return explicit;
  return fromParts(source, text(source.POSTGRES_DB) || DEFAULT_DATABASE);
}

/**
 * Connection string for the integration/e2e database: the same server, with
 * `_test` appended to the name unless TEST_DATABASE_URL says otherwise.
 *
 * The derived name always satisfies the `_test` guard in
 * test/support/global-setup.ts, so the safe path is also the zero-config path.
 */
export function resolveTestDatabaseUrl(source: NodeJS.ProcessEnv = process.env): string {
  const explicit = text(source.TEST_DATABASE_URL);
  if (explicit !== '') return explicit;
  return fromParts(source, `${text(source.POSTGRES_DB) || DEFAULT_DATABASE}_test`);
}

/**
 * The database name a connection string targets, or null when it cannot be
 * parsed or names no database.
 *
 * Used by the test guards, which must decide whether a connection is allowed to
 * be truncated: the answer depends on the name alone, never on the host.
 */
export function databaseNameOf(url: string): string | null {
  try {
    const name = new URL(url).pathname.replace(/^\//, '');
    return name === '' ? null : decodeURIComponent(name);
  } catch {
    return null;
  }
}

/** The password embedded in a connection string, or null when it has none. */
export function databasePasswordOf(url: string): string | null {
  try {
    const password = new URL(url).password;
    return password === '' ? null : decodeURIComponent(password);
  } catch {
    return null;
  }
}

/** True when the URL uses one of the template passwords. */
export function isWeakDatabasePassword(url: string): boolean {
  const password = databasePasswordOf(url);
  // Not a secret comparison: `null` means "the URL carries no password at all",
  // and the membership test below runs against a fixed, public list. Nothing
  // here compares an attacker-supplied value with a stored credential, so there
  // is no timing side channel to protect.
  // eslint-disable-next-line security/detect-possible-timing-attacks
  if (password === null) return false;
  return WEAK_DATABASE_PASSWORDS.includes(password.toLowerCase());
}

// Scripted restore drill (FR-CC-04 / launch gate).
//
//   pnpm drill:restore              # newest dump in ./backups
//   pnpm drill:restore --backup     # take a fresh dump first, then drill it
//   pnpm drill:restore --dump backups/custotal-….dump
//   pnpm drill:restore --scratch custotal_restore_check_2
//
// It restores the chosen dump into a scratch database **inside a throwaway
// container** on the database container's network namespace, compares every
// table's row count and one Contact record against the live database, drops the
// scratch database, and prints the sign-off block that goes into
// docs/restore-drill-log.md.
//
// Why a container instead of the host:
//   - the host deliberately has no PostgreSQL client tools (docs/self-hosting.md);
//   - the scheduled backup service writes dumps as root with mode 600, so the
//     operator's account cannot read them — but a root container can;
//   - `--network container:<db>` means the throwaway talks to PostgreSQL over
//     loopback inside the database's own namespace, so no network name, no
//     published port and no DNS are involved.
//
// Safety: the scratch name is validated by the pure helper before anything runs
// (it may never equal the application database), the live database is only read,
// and cleanup runs in an EXIT trap so a failed drill cannot leave the scratch
// database behind. Credentials reach the container through its environment
// (`-e PGUSER`/`-e PGPASSWORD` are forwarding flags — the values never appear
// in argv).
//
// An exact comparison needs no writes during the drill: stop the API first
// (`docker compose … stop api`). The script says so when the API is running.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { databaseNameOf, resolveDatabaseUrl } from '../apps/api/src/db-url.ts';
import {
  compareCounts,
  compareRow,
  formatSignOff,
  newestDump,
  parseCountTable,
  scratchDatabaseName,
  type CountComparison,
} from '../apps/api/src/operator/restore-drill.ts';
import {
  ROOT,
  composeCommand,
  connectionOf,
  envValue,
  parseStack,
  readEnvFile,
  stackTarget,
  type StackMode,
  type StackTarget,
} from './lib/operator-cli.ts';

const USAGE = `pnpm drill:restore — prove a dump restores, and print the sign-off block.

Usage:
  pnpm drill:restore [--backup] [--dump <path>] [--scratch <name>] [--target docker|source]

Options:
  --backup               Take a fresh dump with the host backup path first, then drill it.
  --dump <path>          Drill a specific dump (default: the newest custotal-*.dump).
  --scratch <name>       Scratch database name; must end with _restore_check.
  --target docker|source Which stack to drill. Defaults to docker when .env.docker
                         exists, source otherwise.
  -h, --help             Show this help.

The drill restores into a scratch database and drops it again; the application
database is only read. Stop the API first for an exact count comparison.`;

interface Options {
  readonly mode: StackMode;
  readonly backup: boolean;
  readonly dump?: string;
  readonly scratch?: string;
}

function parseArgs(argv: readonly string[]): Options | string {
  let mode: StackMode | undefined;
  let backup = false;
  let dump: string | undefined;
  let scratch: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') return USAGE;
    if (argument === '--backup') {
      backup = true;
      continue;
    }
    if (argument === '--dump' || argument === '--scratch' || argument === '--target') {
      const value = argv[index + 1];
      if (value === undefined || value === '') return `${argument} needs a value`;
      index += 1;
      if (argument === '--dump') dump = value;
      else if (argument === '--scratch') scratch = value;
      else if (value !== 'docker' && value !== 'source')
        return '--target needs a value: docker or source';
      else mode = value;
      continue;
    }
    return `unknown argument: ${argument}`;
  }

  return {
    mode: mode ?? (existsSync(resolve(ROOT, '.env.docker')) ? 'docker' : 'source'),
    backup,
    ...(dump === undefined ? {} : { dump }),
    ...(scratch === undefined ? {} : { scratch }),
  };
}

function fail(message: string): never {
  console.error(`[drill] ${message}`);
  process.exit(1);
}

function backupsDirOf(target: StackTarget, env: Readonly<Record<string, string>>): string {
  return target.mode === 'docker'
    ? resolve(ROOT, 'docker', envValue(env, 'BACKUP_HOST_DIR') ?? '../backups')
    : resolve(ROOT, envValue(env, 'BACKUP_DIR') ?? 'backups');
}

function chooseDump(options: Options, backupsDir: string): string {
  if (options.dump !== undefined) {
    const path = resolve(ROOT, options.dump);
    if (!existsSync(path)) fail(`dump not found: ${path}`);
    if (!/^custotal-.+\.dump$/.test(basename(path))) {
      fail(
        `${basename(path)} is not a custotal-*.dump file — the drill only restores the backups it knows`,
      );
    }
    return path;
  }

  if (options.backup) {
    if (!existsSync(backupsDir)) {
      // `docker:backup` creates the directory; a missing one only means nothing
      // has been backed up yet, which the explicit command below fixes.
      console.error(`[drill] no ${backupsDir} directory yet — the backup command creates it`);
    }
    const result = spawnSync(process.execPath, ['scripts/docker-backup.ts'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, BACKUP_DIR: backupsDir },
    });
    if (result.status !== 0) fail('the fresh backup failed; fix that before drilling');
  }

  if (!existsSync(backupsDir)) fail(`no backups directory at ${backupsDir}`);
  const newest = newestDump(
    readdirSync(backupsDir).map((name) => {
      const path = resolve(backupsDir, name);
      return { name, mtimeMs: statSync(path).mtimeMs };
    }),
  );
  if (newest === undefined) {
    fail(
      `no custotal-*.dump in ${backupsDir} — run \`pnpm docker:backup\` or \`pnpm drill:restore --backup\``,
    );
  }
  return resolve(backupsDir, newest.name);
}

interface Credentials {
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

function credentialsOf(target: StackTarget, env: Readonly<Record<string, string>>): Credentials {
  if (target.mode === 'docker') {
    const password = envValue(env, 'POSTGRES_PASSWORD');
    if (password === undefined) fail('POSTGRES_PASSWORD is not set in .env.docker');
    return {
      user: envValue(env, 'POSTGRES_USER') ?? 'custotal',
      password,
      database: envValue(env, 'POSTGRES_DB') ?? 'custotal',
    };
  }

  const url = resolveDatabaseUrl(env);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail('DATABASE_URL in .env is not a connection URL');
  }
  const database = databaseNameOf(url);
  if (database === null) fail('DATABASE_URL in .env names no database');
  return {
    user: decodeComponent(parsed.username) || 'custotal',
    password: decodeComponent(parsed.password),
    database,
  };
}

/** `decodeURIComponent` throws on a malformed escape; a URL username may be one. */
function decodeComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The container script. `psql -tA` writes `table|rows` lines (the separator the
 * pure parser expects); the `@@` markers delimit the sections the host reads.
 */
const CONTAINER_SCRIPT = `set -eu
cleanup() {
  dropdb --if-exists --force "$SCRATCH" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "HASH $(sha256sum "$DUMPFILE" | cut -d' ' -f1)"

dropdb --if-exists --force "$SCRATCH" >/dev/null 2>&1 || true
createdb "$SCRATCH"

pg_restore --no-owner --dbname "$SCRATCH" "$DUMPFILE"

counts() {
  psql -tA -d "$1" <<'SQL'
SELECT relname AS table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM public.%I', relname),
                           false, true, '')))[1]::text::int AS rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND relname NOT LIKE '\\_prisma%'
ORDER BY 1;
SQL
}

echo "@@LIVE"
counts "$PGDATABASE"
echo "@@RESTORED"
counts "$SCRATCH"
echo "@@LIVE_ROW"
psql -tA -d "$PGDATABASE" -c 'SELECT id, "firstName", "lastName", email, status, "updatedAt" FROM "Contact" ORDER BY "createdAt" LIMIT 1' || true
echo "@@RESTORED_ROW"
psql -tA -d "$SCRATCH" -c 'SELECT id, "firstName", "lastName", email, status, "updatedAt" FROM "Contact" ORDER BY "createdAt" LIMIT 1' || true
echo "@@DONE"
`;

function sectionOf(output: string, marker: string): string {
  const lines = output.split(/\r?\n/);
  const start = lines.indexOf(marker);
  if (start === -1) return '';
  const collected: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('@@')) break;
    collected.push(line);
  }
  return collected.join('\n');
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function main(argv: readonly string[]): number {
  const parsed = parseArgs(argv);
  if (typeof parsed === 'string') {
    console.log(parsed);
    return parsed === USAGE ? 0 : 2;
  }

  const target = stackTarget(parsed.mode);
  const envPath = resolve(ROOT, target.envFile);
  if (!existsSync(envPath))
    fail(`${target.envFile} not found — the drill needs the stack's environment file`);
  const env = readEnvFile(envPath);

  // The drill targets the database this stack manages. A managed database is
  // restored with pg_restore directly; pretending the bundled dump belongs to it
  // would be worse than saying no.
  if (target.mode === 'docker' && envValue(env, 'DATABASE_URL_OVERRIDE') !== undefined) {
    fail(
      'DATABASE_URL_OVERRIDE is set: this drill only targets the bundled database. ' +
        'Restore an external database with `pg_restore` instead (docs/self-hosting.md#backups).',
    );
  }
  if (target.mode === 'source') {
    const connection = connectionOf(resolveDatabaseUrl(env));
    if (connection !== undefined && !isLoopbackHost(connection.host)) {
      fail(
        `the from-source drill only targets the database container (localhost); .env points at ${connection.host}. ` +
          'Restore that database with pg_restore instead.',
      );
    }
  }

  const compose = composeCommand(target);
  let dbId = '';
  try {
    dbId = execFileSync('docker', [...compose, 'ps', '-q', 'db'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    fail('could not ask Docker for the db container — is Docker running?');
  }
  if (dbId === '') fail('the db service is not running — start the stack with `pnpm docker:up`');

  const backend = parseStack(captureOrEmpty('docker', [...compose, 'ps', '--format', 'json']));
  const apiRunning = backend.some((entry) => entry.service === 'api' && entry.state === 'running');

  const backupsDir = backupsDirOf(target, env);
  const dumpPath = chooseDump(parsed, backupsDir);
  if (statSync(dumpPath).size === 0) fail(`dump is empty: ${dumpPath}`);

  const credentials = credentialsOf(target, env);
  let scratch: string;
  try {
    scratch = scratchDatabaseName(parsed.scratch, credentials.database);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  console.log(
    `[drill] restoring ${basename(dumpPath)} into ${scratch} (live: ${credentials.database})`,
  );
  if (apiRunning) {
    console.log(
      '[drill] the API is running: live counts are a snapshot. Stop it for an exact comparison.',
    );
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: '127.0.0.1',
    PGUSER: credentials.user,
    PGPASSWORD: credentials.password,
    PGDATABASE: credentials.database,
    SCRATCH: scratch,
    DUMPFILE: `/dump/${basename(dumpPath)}`,
  };

  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      `container:${dbId}`,
      '--security-opt',
      'no-new-privileges',
      '--volume',
      `${dirname(dumpPath)}:/dump:ro`,
      '--env',
      'PGHOST',
      '--env',
      'PGUSER',
      '--env',
      'PGPASSWORD',
      '--env',
      'PGDATABASE',
      '--env',
      'SCRATCH',
      '--env',
      'DUMPFILE',
      '--entrypoint',
      'sh',
      'postgres:18-alpine',
      '-c',
      CONTAINER_SCRIPT,
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30 * 60_000,
      maxBuffer: 8 * 1024 * 1024,
      env: childEnv,
    },
  );

  const stdout = result.stdout ?? '';
  const stderr = (result.stderr ?? '').trimEnd();

  if (result.status !== 0) {
    // The dump is bad, or the container could not reach PostgreSQL: either way
    // the drill has not proven anything and the scratch database is gone.
    console.error(stdout.trimEnd());
    if (stderr !== '') console.error(stderr);
    return fail(
      `the restore did not complete (docker exit ${result.status ?? 'timeout'}) — the dump is not restorable`,
    );
  }

  const hash = /^HASH ([0-9a-f]{64})$/m.exec(stdout)?.[1];
  if (hash === undefined) fail('the drill output carried no dump checksum');
  if (!stdout.includes('@@DONE')) fail('the drill did not reach the comparison step');

  const live = parseCountTable(sectionOf(stdout, '@@LIVE'));
  const restored = parseCountTable(sectionOf(stdout, '@@RESTORED'));
  const comparison: CountComparison = compareCounts(live, restored);
  const rowCheck = compareRow(sectionOf(stdout, '@@LIVE_ROW'), sectionOf(stdout, '@@RESTORED_ROW'));

  const signOff = formatSignOff({
    completedAt: new Date().toISOString(),
    operator: process.env.USER ?? process.env.USERNAME ?? '',
    tag: envValue(env, 'CUSTOTAL_TAG') ?? 'local',
    dumpName: basename(dumpPath),
    sha256: hash,
    comparison,
    rowCheck,
    liveApiRunning: apiRunning,
  });

  console.log(`\n${signOff.text}\n`);
  if (!signOff.passed) {
    console.error(
      '[drill] the drill did not pass — see the table comparison and spot check above.',
    );
    if (apiRunning) {
      console.error(
        '[drill] the API was running; stop it and re-run to rule out writes during the drill.',
      );
    }
  }
  return signOff.passed ? 0 : 1;
}

/** `docker compose ps` is evidence only; a failure yields an empty list. */
function captureOrEmpty(command: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync(command, [...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

process.exitCode = main(process.argv.slice(2));

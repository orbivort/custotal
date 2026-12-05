// Preflight for a Custotal deployment (FR-CC-04 operator kit).
//
//   pnpm run doctor                     # deployment if .env.docker exists, else from-source
//   pnpm run doctor -- --target source  # force the from-source checks
//   pnpm run doctor -- --strict         # warnings fail too (release gate)
//
// `run` is required because pnpm has a built-in `doctor` command of its own.
//
// This script only gathers evidence — versions, files, Compose state, port
// probes, disk figures, the newest dump — and prints the findings. The policy
// (what is a failure, what is a warning, what the fix is) lives in
// apps/api/src/operator/preflight.ts and is unit-tested there, so the rules
// cannot drift from the checks the docs promise.
//
// Security posture: every child process is invoked with an argv array and
// without secrets in it; the database password is described, never printed; the
// script only runs read-only probes (`config -q`, `ps`, `pg_isready`, `SELECT
// current_setting`, `docker info`, `statfs`) and never starts, stops or writes
// anything.
import { existsSync, readFileSync, readdirSync, statSync, statfsSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { resolve } from 'node:path';
import { resolveDatabaseUrl } from '../apps/api/src/db-url.ts';
import {
  evaluatePreflight,
  newestDumpOf,
  type DumpFile,
  type Finding,
  type PortProbe,
  type PreflightInput,
} from '../apps/api/src/operator/preflight.ts';
import {
  ROOT,
  capture,
  captureShell,
  commandSucceeds,
  composeCommand,
  connectionOf,
  envValue,
  parseStack,
  readEnvFile,
  stackTarget,
  type StackMode,
  type StackTarget,
} from './lib/operator-cli.ts';

/* -------------------------------------------------------------------------- */
/* Arguments                                                                  */
/* -------------------------------------------------------------------------- */

interface Options {
  readonly mode: StackMode;
  readonly strict: boolean;
}

const USAGE = `pnpm run doctor — check this installation before starting or upgrading it.

Usage:
  pnpm run doctor [--target docker|source] [--strict]

(\`pnpm doctor\` is pnpm's own built-in command, so \`run\` is required.)

Options:
  --target docker|source  Which stack to check. Defaults to docker when
                          .env.docker exists, source otherwise.
  --strict                Treat warnings as failures (use for a release gate).
  -h, --help              Show this help.

Exit status: 0 when nothing fails, 1 when any check fails (or any warning in
--strict mode). Warnings alone never fail a normal run.`;

function parseArgs(argv: readonly string[]): Options | string {
  let mode: StackMode | undefined;
  let strict = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') return USAGE;
    if (argument === '--strict') {
      strict = true;
      continue;
    }
    if (argument === '--target') {
      const value = argv[index + 1];
      if (value !== 'docker' && value !== 'source') {
        return '--target needs a value: docker or source';
      }
      mode = value;
      index += 1;
      continue;
    }
    if (argument.startsWith('--target=')) {
      const value = argument.slice('--target='.length);
      if (value !== 'docker' && value !== 'source') {
        return '--target needs a value: docker or source';
      }
      mode = value;
      continue;
    }
    return `unknown argument: ${argument}`;
  }

  return {
    mode: mode ?? (existsSync(resolve(ROOT, '.env.docker')) ? 'docker' : 'source'),
    strict,
  };
}

/* -------------------------------------------------------------------------- */
/* Evidence                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Is something answering on the loopback address? On Windows a wildcard bind
 * succeeds even while another socket listens on the same port (a specific-address
 * listener does not block a `0.0.0.0` bind), so the bind probe alone reports a
 * running stack as "free". A TCP handshake is the portable half of the answer.
 */
function answersOnLoopback(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ host: '127.0.0.1', port });
    const settle = (listening: boolean): void => {
      socket.destroy();
      resolvePromise(listening);
    };
    socket.setTimeout(1_000, () => {
      settle(false);
    });
    socket.once('connect', () => {
      settle(true);
    });
    socket.once('error', () => {
      settle(false);
    });
  });
}

/** Can this process bind the port on every interface, the way Docker publishes? */
function bindIsFree(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const server = createServer();
    server.once('error', () => {
      resolvePromise(false);
    });
    server.listen({ port, host: '0.0.0.0', exclusive: true }, () => {
      server.close(() => {
        resolvePromise(true);
      });
    });
  });
}

/**
 * Free means both halves agree: nothing answers a handshake and the wildcard
 * bind succeeds. Anything less would call a taken port free on Windows.
 */
async function portIsFree(port: number): Promise<boolean> {
  if (await answersOnLoopback(port)) return false;
  return bindIsFree(port);
}

/** A TCP handshake is the only reachability proof that needs no client tools. */
function tcpReachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ host, port });
    const settle = (reachable: boolean): void => {
      socket.destroy();
      resolvePromise(reachable);
    };
    socket.setTimeout(3_000, () => {
      settle(false);
    });
    socket.once('connect', () => {
      settle(true);
    });
    socket.once('error', () => {
      settle(false);
    });
  });
}

/** Free bytes for a path, walking up to its nearest existing ancestor. */
function freeBytesAt(path: string): number | undefined {
  let target = path;
  for (let depth = 0; depth < 32; depth += 1) {
    if (existsSync(target)) break;
    const parent = resolve(target, '..');
    if (parent === target) return undefined;
    target = parent;
  }
  try {
    const stats = statfsSync(target);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return undefined;
  }
}

interface BackupsEvidence {
  readonly dir: string;
  readonly newestAgeHours?: number;
  readonly newestBytes?: number;
}

function inspectBackups(dir: string): BackupsEvidence {
  if (!existsSync(dir)) return { dir };
  const files: DumpFile[] = [];
  for (const entry of readdirSync(dir)) {
    try {
      const stats = statSync(resolve(dir, entry));
      files.push({
        name: entry,
        ageHours: (Date.now() - stats.mtimeMs) / 3_600_000,
        bytes: stats.size,
      });
    } catch {
      // A file removed between readdir and stat is not evidence of anything.
    }
  }
  return { dir, ...newestDumpOf(files) };
}

/**
 * The pnpm that is actually running the wrapper, when there is one; otherwise
 * the first `pnpm` on PATH. `pnpm` is a shell shim on Windows, which is why the
 * fallback goes through a fixed command line rather than argv.
 */
function pnpmVersion(): string | undefined {
  const agent = process.env.npm_config_user_agent ?? '';
  const match = /(?:^|\s)pnpm\/([^\s]+)/.exec(agent);
  if (match?.[1] !== undefined) return match[1];
  return captureShell('pnpm --version');
}

function positiveNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Settings the doctor and the API/Compose share; the shell wins over the file. */
const CONFIG_KEY =
  /^(POSTGRES_|DATABASE_URL|APP_PUBLIC_URL|CORS_ORIGINS|COOKIE_|TRUST_PROXY|SMTP_|INSTANCE_|TENANT_|NODE_ENV|BACKUP_|PORT$|CUSTOTAL_HTTP_PORT$)/;

function effectiveEnv(fileEnv: Readonly<Record<string, string>>): Record<string, string> {
  const merged: Record<string, string> = { ...fileEnv };
  for (const [key, raw] of Object.entries(process.env)) {
    if (!CONFIG_KEY.test(key) || raw === undefined) continue;
    const shell = raw.trim();
    if (shell !== '') merged[key] = shell;
  }
  return merged;
}

async function gather(target: StackTarget): Promise<PreflightInput> {
  const envPath = resolve(ROOT, target.envFile);
  const envFileExists = existsSync(envPath);
  const env = effectiveEnv(envFileExists ? readEnvFile(envPath) : {});

  const manifest = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
    engines?: { node?: string; pnpm?: string };
    devEngines?: { runtime?: { version?: string } };
    packageManager?: string;
  };
  const nodeFloor = manifest.devEngines?.runtime?.version ?? manifest.engines?.node;
  const pnpmFloor = manifest.engines?.pnpm ?? manifest.packageManager?.replace(/^pnpm@/, '');

  const docker = capture('docker', ['version', '--format', '{{.Server.Version}}']);
  const compose = capture('docker', ['compose', 'version', '--short']);

  // Compose needs its environment file; without one, parse failures are noise
  // on top of the env.file failure, so the check is marked as not performed.
  const composeArgs = composeCommand(target);
  const composeChecked = envFileExists && docker !== undefined && compose !== undefined;
  const composeValid = composeChecked
    ? commandSucceeds('docker', [...composeArgs, 'config', '-q'], 30_000)
    : true;
  const stack = composeChecked
    ? parseStack(capture('docker', [...composeArgs, 'ps', '--format', 'json']))
    : [];
  const running = stack.length > 0;
  const dbRunning = stack.some(
    (entry) => entry.service === target.service && entry.state === 'running',
  );

  /* Published port ------------------------------------------------------- */
  const portKey = target.mode === 'docker' ? 'CUSTOTAL_HTTP_PORT' : 'PORT';
  const port = positiveNumber(envValue(env, portKey), target.mode === 'docker' ? 8080 : 4000);
  const free = await portIsFree(port);
  const heldByStack = !free && stack.some((entry) => entry.publishedPorts.includes(port));
  const ports: PortProbe[] = [{ name: portKey, port, free, heldByStack }];

  /* Database ------------------------------------------------------------- */
  const override = target.mode === 'docker' ? envValue(env, 'DATABASE_URL_OVERRIDE') : undefined;
  let database: PreflightInput['database'];

  if (target.mode === 'docker' && override !== undefined) {
    const connection = connectionOf(override);
    database = {
      external: true,
      ...(connection === undefined
        ? {}
        : { reachable: await tcpReachable(connection.host, connection.port) }),
    };
  } else if (target.mode === 'docker') {
    if (dbRunning) {
      const reachable = commandSucceeds(
        'docker',
        [
          ...composeArgs,
          'exec',
          '-T',
          target.service,
          'sh',
          '-c',
          'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
        ],
        20_000,
      );
      const rawVersion = reachable
        ? capture(
            'docker',
            [
              ...composeArgs,
              'exec',
              '-T',
              target.service,
              'sh',
              '-c',
              `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select current_setting('server_version_num')"`,
            ],
            { timeoutMs: 20_000 },
          )
        : undefined;
      const versionNum = rawVersion === undefined ? Number.NaN : Number(rawVersion);
      database = {
        external: false,
        reachable,
        ...(Number.isInteger(versionNum) && versionNum > 0 ? { serverVersionNum: versionNum } : {}),
      };
    } else {
      database = { external: false };
    }
  } else {
    // From-source: the database is whatever the environment file points at, and
    // no PostgreSQL client exists on the host by design — a TCP handshake is the
    // honest limit of what can be checked without one.
    const connection = connectionOf(resolveDatabaseUrl(env));
    database = {
      external: true,
      ...(connection === undefined
        ? {}
        : { reachable: await tcpReachable(connection.host, connection.port) }),
    };
  }

  /* Disk and backups ----------------------------------------------------- */
  const backupsDir =
    target.mode === 'docker'
      ? resolve(ROOT, 'docker', envValue(env, 'BACKUP_HOST_DIR') ?? '../backups')
      : resolve(ROOT, envValue(env, 'BACKUP_DIR') ?? 'backups');
  const dockerRoot =
    docker === undefined
      ? undefined
      : capture('docker', ['info', '--format', '{{.DockerRootDir}}']);
  const backups = inspectBackups(backupsDir);
  const pnpm = pnpmVersion();
  const backupsFreeBytes = freeBytesAt(backupsDir);
  const dockerFreeBytes =
    dockerRoot === undefined || dockerRoot === '' ? undefined : freeBytesAt(dockerRoot);

  return {
    mode: target.mode,
    envFile: { path: target.envFile, exists: envFileExists },
    env,
    toolchain: {
      node: process.version,
      ...(pnpm === undefined ? {} : { pnpm }),
      ...(nodeFloor === undefined ? {} : { nodeFloor }),
      ...(pnpmFloor === undefined ? {} : { pnpmFloor }),
      ...(docker === undefined ? {} : { docker }),
      ...(compose === undefined ? {} : { compose }),
    },
    compose: { valid: composeValid, running, checked: composeChecked },
    database,
    ports,
    disk: {
      ...(backupsFreeBytes === undefined ? {} : { backupsFreeBytes }),
      ...(dockerFreeBytes === undefined ? {} : { dockerFreeBytes }),
    },
    backups,
    strict: false,
    limits: {
      maxBackupAgeHours: positiveNumber(envValue(env, 'BACKUP_MAX_AGE_HOURS'), 48),
      // Smaller than the healthcheck's own budget on purpose: the preflight
      // should complain before the container turns unhealthy.
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

const CATEGORIES = [
  'Toolchain and Compose',
  'Configuration',
  'Ports',
  'Database, disk and backups',
] as const;

function categoryOf(id: string): (typeof CATEGORIES)[number] {
  if (/^(env|toolchain|docker|compose)\./.test(id)) return CATEGORIES[0];
  if (/^ports\./.test(id)) return CATEGORIES[2];
  if (/^database\.(password|override)$/.test(id)) return CATEGORIES[1];
  if (/^(database|disk|backups)\./.test(id)) return CATEGORIES[3];
  return CATEGORIES[1];
}

function printReport(options: Options, target: StackTarget, input: PreflightInput): number {
  const result = evaluatePreflight({ ...input, strict: options.strict });
  const width = Math.max(...result.findings.map((entry) => entry.id.length));

  console.log(
    `\nCustotal preflight — ${target.mode === 'docker' ? 'deployment' : 'from-source'} (${target.envFile})`,
  );
  console.log(
    target.mode === 'docker'
      ? 'Checks the values Compose substitutes from .env.docker and the running stack.'
      : 'Checks the workspace .env and the database container it points at.',
  );

  for (const category of CATEGORIES) {
    const group = result.findings.filter((finding) => categoryOf(finding.id) === category);
    if (group.length === 0) continue;
    console.log(`\n${category}`);
    for (const finding of group) {
      console.log(`  ${finding.severity.padEnd(4)} ${finding.id.padEnd(width)}  ${finding.detail}`);
      if (finding.fix !== undefined) {
        console.log(`  ${''.padEnd(4)} ${''.padEnd(width)}  fix: ${finding.fix}`);
      }
    }
  }

  const summary = `${result.counts.ok} ok · ${result.counts.warn} warning(s) · ${result.counts.fail} failure(s)`;
  console.log(
    `\n${summary}${options.strict && result.counts.warn > 0 ? ' — --strict treats warnings as failures' : ''}`,
  );

  if (result.exitCode !== 0) {
    const actionable = result.findings.filter(
      (entry) => entry.severity === 'fail' || (options.strict && entry.severity === 'warn'),
    );
    reportActionable(actionable);
  } else {
    console.log('Preflight passed.\n');
  }
  return result.exitCode;
}

function reportActionable(findings: readonly Finding[]): void {
  console.error('Resolve these, then re-run `pnpm doctor`:');
  for (const finding of findings) {
    console.error(`  - ${finding.id}: ${finding.detail}`);
    if (finding.fix !== undefined) console.error(`    ${finding.fix}`);
  }
  console.error('');
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (typeof parsed === 'string') {
    console.log(parsed);
    return parsed === USAGE ? 0 : 2;
  }

  const target = stackTarget(parsed.mode);
  const input = await gather(target);
  return printReport(parsed, target, input);
}

const exitCode = await main(process.argv.slice(2));
process.exitCode = exitCode;

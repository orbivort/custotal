// Preflight policy behind `pnpm doctor` (scripts/doctor.ts).
//
// The root script gathers evidence — versions, environment files, Compose
// state, port probes, disk figures, the newest dump — and this module turns that
// snapshot into findings and an exit code. Keeping the policy pure is what lets
// the unit suite cover every boundary (Compose 2.24, server version 180000, the
// disk thresholds) without Docker, a database or a running stack, exactly like
// `src/db-url.ts` backs `scripts/check-env.ts`.
//
// Rules are written against what the documented deployment actually requires
// (docs/self-hosting.md, .env.docker.example, docker/compose.yaml), not against
// abstract best practice:
//   - ".env.docker" is the single deployment file; its values are what Compose
//     substitutes and hands to the API;
//   - `POSTGRES_PASSWORD` must be a real secret and URL-safe, because Compose
//     builds `DATABASE_URL` by string substitution (no percent-encoding);
//   - `COOKIE_SECURE=true` is mandatory once the public origin is https;
//   - the database must be PostgreSQL 18+, because ids default to `uuidv7()`.
//
// Secrets never appear in a finding: the password is described (present,
// template value, too short, unsafe character), never echoed, and no other
// credential is read at all.
import { databasePasswordOf, isWeakDatabasePassword, resolveDatabaseUrl } from '../db-url.ts';

export type Severity = 'ok' | 'warn' | 'fail';

export interface Finding {
  readonly id: string;
  readonly severity: Severity;
  readonly detail: string;
  /** What the operator should do; omitted when nothing needs doing. */
  readonly fix?: string;
}

export interface PortProbe {
  /** The setting that chose the port, e.g. `CUSTOTAL_HTTP_PORT`. */
  readonly name: string;
  readonly port: number;
  /** Could this process bind it? */
  readonly free: boolean;
  /** When not free: is the listener one of this project's own containers? */
  readonly heldByStack: boolean;
}

export interface Limits {
  /** A dump older than this is stale; `--strict` turns the warning into a failure. */
  readonly maxBackupAgeHours: number;
  /** Below this, a full disk is imminent: failure. */
  readonly minFreeBytes: number;
  /** Below this, plan for space: warning. */
  readonly warnFreeBytes: number;
}

export const GIB = 1024 ** 3;

export const DEFAULT_LIMITS: Limits = {
  maxBackupAgeHours: 48,
  minFreeBytes: 1 * GIB,
  warnFreeBytes: 5 * GIB,
};

/** The documented defaults of `apps/api/src/config.ts`, as Compose applies them. */
const DEFAULT_PUBLIC_URL = 'http://localhost:8080';
const DEFAULT_SAMESITE = 'lax';
const DEFAULT_TIMEZONE = 'UTC';
const DEFAULT_INSTANCE_HOSTNAME = 'localhost';

/** Docker and Compose floors from docs/self-hosting.md → Prerequisites. */
const MIN_DOCKER = '24.0.0';
const MIN_COMPOSE = '2.24.0';
/** PostgreSQL 18 is a hard floor: the schema defaults ids to `uuidv7()`. */
const MIN_SERVER_VERSION_NUM = 180_000;

export interface PreflightInput {
  readonly mode: 'docker' | 'source';
  readonly envFile: { readonly path: string; readonly exists: boolean };
  readonly env: Readonly<Record<string, string>>;
  readonly toolchain: {
    readonly node: string;
    readonly pnpm?: string;
    /** Floors read from package.json / .nvmrc; never duplicated in code. */
    readonly nodeFloor?: string;
    readonly pnpmFloor?: string;
    readonly docker?: string;
    readonly compose?: string;
  };
  readonly compose: {
    readonly valid: boolean;
    readonly running: boolean;
    /** False when the files could not be parsed at all (no env file to feed them). */
    readonly checked?: boolean;
  };
  readonly database: {
    /** `DATABASE_URL_OVERRIDE` is set, so the stack does not own the database. */
    readonly external: boolean;
    readonly reachable?: boolean;
    readonly serverVersionNum?: number;
  };
  readonly ports: readonly PortProbe[];
  readonly disk: {
    readonly backupsFreeBytes?: number;
    readonly dockerFreeBytes?: number;
  };
  readonly backups: {
    readonly dir: string;
    readonly newestAgeHours?: number;
    readonly newestBytes?: number;
  };
  /** `pnpm doctor --strict`: warnings fail a release gate too. */
  readonly strict?: boolean;
  readonly limits?: Partial<Limits>;
}

export interface PreflightResult {
  readonly findings: readonly Finding[];
  readonly counts: { readonly ok: number; readonly warn: number; readonly fail: number };
  readonly exitCode: 0 | 1;
}

/* -------------------------------------------------------------------------- */
/* Versions                                                                   */
/* -------------------------------------------------------------------------- */

/** `v24.19.0`, `^24.19.0`, `>=2.24` — the numeric part is all a floor needs. */
function versionParts(value: string): [number, number, number] | null {
  // Inputs are version strings from local binaries and package.json, never
  // request data, and the pattern is anchored with bounded groups.
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored, digits-only groups; no attacker-controlled input
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(
    value.trim().replace(/^[^\d]*/, ''),
  );
  if (match === null) return null;
  return [Number(match[1]), Number(match[2] ?? '0'), Number(match[3] ?? '0')];
}

/**
 * True when `actual` is at least `floor`. `undefined` means "cannot tell"
 * (a missing binary or an unparseable range), which the caller reports as a
 * warning rather than pretending the check passed.
 */
export function versionAtLeast(
  actual: string | undefined,
  floor: string | undefined,
): boolean | undefined {
  if (actual === undefined || actual === '' || floor === undefined || floor === '')
    return undefined;
  const left = versionParts(actual);
  const right = versionParts(floor);
  if (left === null || right === null) return undefined;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return true;
    if (left[index] < right[index]) return false;
  }
  return true;
}

/** `180000` → `18.0`; used only in messages. */
function formatServerVersion(versionNum: number): string {
  const major = Math.floor(versionNum / 10_000);
  const minor = Math.floor((versionNum % 10_000) / 100);
  return `${major}.${minor}`;
}

/* -------------------------------------------------------------------------- */
/* Small readers                                                              */
/* -------------------------------------------------------------------------- */

function value(env: Readonly<Record<string, string>>, key: string): string | undefined {
  const found = env[key];
  if (found === undefined) return undefined;
  const trimmed = found.trim();
  return trimmed === '' ? undefined : trimmed;
}

function valueOr(env: Readonly<Record<string, string>>, key: string, fallback: string): string {
  return value(env, key) ?? fallback;
}

function isTrue(raw: string | undefined): boolean {
  return raw !== undefined && raw.toLowerCase() === 'true';
}

function originOf(raw: string | undefined): URL | null {
  if (raw === undefined) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  );
}

function isTimeZone(raw: string): boolean {
  try {
    // The runtime's own IANA database is the only authority worth trusting here;
    // a hand-maintained list would drift with every tzdata release.
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
    return true;
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let amount = bytes / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount >= 100 ? Math.round(amount) : amount.toFixed(1)} ${units[unit]}`;
}

export function formatAge(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return 'an unknown time';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} days`;
}

/* -------------------------------------------------------------------------- */
/* Backup evidence                                                            */
/* -------------------------------------------------------------------------- */

/** Only completed dumps: a `.part` file is never a backup an operator can restore. */
const DUMP_FILE_NAME = /^custotal-.+\.dump$/;

/** One entry of the backups directory, as the evidence layer measured it. */
export interface DumpFile {
  readonly name: string;
  readonly ageHours: number;
  readonly bytes: number;
}

/**
 * The newest completed dump, in the shape the freshness rule expects. Lives here
 * rather than in `scripts/doctor.ts` so the name filter and the age the policy
 * compares are unit-tested together; the script only lists and stats files.
 */
export function newestDumpOf(
  files: readonly DumpFile[],
): { newestAgeHours: number; newestBytes: number } | undefined {
  let newest: DumpFile | undefined;
  for (const file of files) {
    if (!DUMP_FILE_NAME.test(file.name)) continue;
    if (newest === undefined || file.ageHours < newest.ageHours) newest = file;
  }
  return newest === undefined
    ? undefined
    : { newestAgeHours: newest.ageHours, newestBytes: newest.bytes };
}

/* -------------------------------------------------------------------------- */
/* Password strength                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Characters Compose cannot carry inside the substituted `DATABASE_URL`:
 * it interpolates the password verbatim (no percent-encoding), so these make
 * the connection string unparseable or truncate it. `DATABASE_URL_OVERRIDE`
 * (percent-encoded by the operator) is the documented escape hatch.
 */
const URL_UNSAFE_PASSWORD = /[#/%@\s]/;

interface PasswordAssessment {
  readonly present: boolean;
  readonly template: boolean;
  readonly unsafe: boolean;
  readonly length: number;
  readonly classes: number;
}

function assessPassword(password: string | null): PasswordAssessment {
  const text = password ?? '';
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((pattern) =>
    pattern.test(text),
  ).length;
  return {
    present: text !== '',
    // The template list lives in src/db-url.ts (the API refuses to boot on it),
    // so it is imported rather than copied: wrap the raw value in a URL, which
    // is the shape that helper reads.
    template:
      text !== '' &&
      isWeakDatabasePassword(`postgresql://u:${encodeURIComponent(text)}@localhost:5432/d`),
    unsafe: URL_UNSAFE_PASSWORD.test(text),
    length: text.length,
    classes,
  };
}

/**
 * The password the deployment will actually dial. Docker mode reads the Compose
 * variable directly (Compose, not the API, builds the URL there); source mode
 * derives the URL exactly as `src/config.ts` and the operator scripts do.
 *
 * The URL-safety check only applies where Compose substitutes the value
 * verbatim: a `DATABASE_URL_OVERRIDE` (and the percent-encoded parts of a
 * from-source install) carry reserved characters legitimately.
 */
function deploymentPassword(input: PreflightInput): PasswordAssessment {
  if (input.mode === 'docker') {
    const override = value(input.env, 'DATABASE_URL_OVERRIDE');
    if (override !== undefined) {
      return { ...assessPassword(databasePasswordOf(override)), unsafe: false };
    }
    return assessPassword(value(input.env, 'POSTGRES_PASSWORD') ?? null);
  }
  return { ...assessPassword(databasePasswordOf(resolveDatabaseUrl(input.env))), unsafe: false };
}

/* -------------------------------------------------------------------------- */
/* Evaluation                                                                 */
/* -------------------------------------------------------------------------- */

export function evaluatePreflight(input: PreflightInput): PreflightResult {
  const limits: Limits = { ...DEFAULT_LIMITS, ...input.limits };
  const findings: Finding[] = [];
  const push = (finding: Finding): void => {
    findings.push(finding);
  };

  /* Environment file ------------------------------------------------------ */
  if (input.envFile.exists) {
    push({ id: 'env.file', severity: 'ok', detail: `${input.envFile.path} found` });
  } else if (input.mode === 'docker') {
    push({
      id: 'env.file',
      severity: 'fail',
      detail: `${input.envFile.path} not found — the Compose stack refuses to start without it`,
      fix: 'Copy .env.docker.example to .env.docker and set POSTGRES_PASSWORD.',
    });
  } else {
    push({
      id: 'env.file',
      severity: 'warn',
      detail: `${input.envFile.path} not found; the API falls back to its built-in defaults`,
      fix: 'Create .env from .env.example to pin the development settings.',
    });
  }

  /* Toolchain ------------------------------------------------------------- */
  const nodeCheck = versionAtLeast(input.toolchain.node, input.toolchain.nodeFloor);
  push({
    id: 'toolchain.node',
    severity: nodeCheck === false ? 'fail' : nodeCheck === undefined ? 'warn' : 'ok',
    detail:
      nodeCheck === false
        ? `Node ${input.toolchain.node} is below the declared ${input.toolchain.nodeFloor}`
        : nodeCheck === undefined
          ? `could not compare Node ${input.toolchain.node} with the declared floor`
          : `Node ${input.toolchain.node}`,
    ...(nodeCheck === false
      ? { fix: 'Use the version in .nvmrc (`nvm use`, or Node 24+ on PATH).' }
      : {}),
  });

  if (input.toolchain.pnpm === undefined) {
    push({
      id: 'toolchain.pnpm',
      severity: input.mode === 'docker' ? 'warn' : 'fail',
      detail: 'pnpm is not on PATH',
      fix: 'Install the pnpm version named in package.json (`corepack enable`).',
    });
  } else {
    const pnpmCheck = versionAtLeast(input.toolchain.pnpm, input.toolchain.pnpmFloor);
    push({
      id: 'toolchain.pnpm',
      severity: pnpmCheck === false ? 'fail' : pnpmCheck === undefined ? 'warn' : 'ok',
      detail:
        pnpmCheck === false
          ? `pnpm ${input.toolchain.pnpm} is below the declared ${input.toolchain.pnpmFloor}`
          : `pnpm ${input.toolchain.pnpm}`,
      ...(pnpmCheck === false
        ? { fix: 'Run `corepack enable` so the pinned pnpm version is used.' }
        : {}),
    });
  }

  const dockerAvailable = input.toolchain.docker !== undefined;
  if (!dockerAvailable) {
    push({
      id: 'docker.engine',
      severity: 'fail',
      detail:
        'Docker is not available — PostgreSQL runs as part of the Compose stack in every setup',
      fix: 'Install Docker Engine 24+ (Docker Desktop on Windows/macOS) and start the daemon.',
    });
  } else {
    const dockerCheck = versionAtLeast(input.toolchain.docker, MIN_DOCKER);
    push({
      id: 'docker.engine',
      severity: dockerCheck === false ? 'fail' : dockerCheck === undefined ? 'warn' : 'ok',
      detail:
        dockerCheck === false
          ? `Docker ${input.toolchain.docker} is older than the required ${MIN_DOCKER}`
          : `Docker ${input.toolchain.docker}`,
      ...(dockerCheck === false ? { fix: 'Upgrade Docker Engine to 24 or newer.' } : {}),
    });
  }

  if (input.toolchain.compose === undefined) {
    push({
      id: 'docker.compose',
      severity: 'fail',
      detail: 'the Docker Compose plugin is not available',
      fix: 'Install Docker Compose v2.24+ (bundled with current Docker Engine).',
    });
  } else {
    const composeCheck = versionAtLeast(input.toolchain.compose, MIN_COMPOSE);
    push({
      id: 'docker.compose',
      severity: composeCheck === false ? 'fail' : composeCheck === undefined ? 'warn' : 'ok',
      detail:
        composeCheck === false
          ? `Compose ${input.toolchain.compose} is older than the required ${MIN_COMPOSE}`
          : `Compose ${input.toolchain.compose}`,
      ...(composeCheck === false ? { fix: 'Upgrade Docker Compose to v2.24 or newer.' } : {}),
    });
  }

  if (dockerAvailable && input.compose.checked !== false) {
    push({
      id: 'compose.config',
      severity: input.compose.valid ? 'ok' : 'fail',
      detail: input.compose.valid ? 'the Compose files parse' : 'the Compose files do not parse',
      ...(input.compose.valid
        ? {}
        : {
            fix: 'Run `pnpm docker:config` and fix the reported error before starting the stack.',
          }),
    });
  }

  /* Published ports ------------------------------------------------------- */
  for (const probe of input.ports) {
    if (probe.free) {
      push({
        id: `ports.${probe.name}`,
        severity: 'ok',
        detail: `port ${probe.port} (${probe.name}) is free`,
      });
    } else if (probe.heldByStack) {
      push({
        id: `ports.${probe.name}`,
        severity: 'ok',
        detail: `port ${probe.port} (${probe.name}) is held by this stack — expected while it runs`,
      });
    } else {
      push({
        id: `ports.${probe.name}`,
        severity: 'fail',
        detail: `port ${probe.port} (${probe.name}) is in use by another process`,
        fix: `Stop that process or set ${probe.name} to a free port in .env.docker.`,
      });
    }
  }

  /* Database -------------------------------------------------------------- */
  const override = value(input.env, 'DATABASE_URL_OVERRIDE');
  if (override !== undefined) {
    const parsed = originOf(override.replace(/^postgres(?:ql)?:\/\//, 'http://'));
    if (parsed === null) {
      push({
        id: 'database.override',
        severity: 'fail',
        detail: 'DATABASE_URL_OVERRIDE is not a valid postgresql:// URL',
        fix: 'Write a full connection string, e.g. postgresql://user:pass@db.example.com:5432/custotal?sslmode=require.',
      });
    } else {
      push({
        id: 'database.override',
        severity: 'ok',
        detail: `DATABASE_URL_OVERRIDE targets ${parsed.hostname}:${parsed.port || '5432'}`,
      });
    }
  }

  if (input.database.external) {
    if (input.database.reachable === false) {
      push({
        id: 'database.reachable',
        severity: 'fail',
        detail: 'the database named by DATABASE_URL_OVERRIDE does not answer on its host and port',
        fix: 'Check the host, port, firewall and `?sslmode=` setting; then confirm with `curl …/health`.',
      });
    } else if (input.database.reachable === true) {
      push({
        id: 'database.reachable',
        severity: 'ok',
        detail: 'the external database answers on its host and port',
      });
      push({
        id: 'database.version',
        severity: 'warn',
        detail: 'the server version cannot be verified without a PostgreSQL client on the host',
        fix: 'Confirm PostgreSQL 18+ on that server; the schema requires its uuidv7() function.',
      });
    } else {
      push({
        id: 'database.reachable',
        severity: 'warn',
        detail: 'the external database was not probed',
        fix: 'Re-run with Docker available, or confirm /health once the stack is up.',
      });
    }
  } else if (!input.compose.running) {
    push({
      id: 'database.reachable',
      severity: 'warn',
      detail: 'the stack is not running, so the database was not probed',
      fix: 'Start it with `pnpm docker:up`, then run `pnpm doctor` again.',
    });
  } else if (input.database.reachable === false) {
    push({
      id: 'database.reachable',
      severity: 'fail',
      detail: 'the db service is running but PostgreSQL does not accept connections',
      fix: 'Read `pnpm docker:logs`; a wrong POSTGRES_PASSWORD on an existing volume is the usual cause.',
    });
  } else if (input.database.reachable === true) {
    push({
      id: 'database.reachable',
      severity: 'ok',
      detail: 'PostgreSQL accepts connections',
    });
    const versionNum = input.database.serverVersionNum;
    if (versionNum === undefined) {
      push({
        id: 'database.version',
        severity: 'warn',
        detail: 'the server version could not be read',
        fix: 'Confirm with `SELECT version();`; PostgreSQL 18+ is required.',
      });
    } else if (versionNum < MIN_SERVER_VERSION_NUM) {
      push({
        id: 'database.version',
        severity: 'fail',
        detail: `PostgreSQL ${formatServerVersion(versionNum)} is too old`,
        fix: 'PostgreSQL 18+ is required: ids default to the server-side uuidv7() function.',
      });
    } else {
      push({
        id: 'database.version',
        severity: 'ok',
        detail: `PostgreSQL ${formatServerVersion(versionNum)}`,
      });
    }
  } else {
    push({
      id: 'database.reachable',
      severity: 'warn',
      detail: 'the database was not probed',
      fix: 'Re-run doctor once the stack is up.',
    });
  }

  const password = deploymentPassword(input);
  const productionish =
    input.mode === 'docker' || (value(input.env, 'NODE_ENV') ?? '') === 'production';
  if (!password.present) {
    push({
      id: 'database.password',
      severity: 'fail',
      detail: 'no database password is configured',
      fix: 'Set POSTGRES_PASSWORD in .env.docker (or DATABASE_URL in .env) to a real secret.',
    });
  } else if (password.template) {
    push({
      id: 'database.password',
      severity: productionish ? 'fail' : 'warn',
      detail: productionish
        ? 'the database password is one of the template values shipped in the templates'
        : 'the database password is a template value — fine for local development, not for a deployment',
      ...(productionish
        ? {
            fix: 'Set a real secret. An existing volume keeps its old password: use ALTER USER, or remove the volume.',
          }
        : {}),
    });
  } else if (password.unsafe) {
    push({
      id: 'database.password',
      severity: 'fail',
      detail:
        'the database password contains a character Compose cannot carry in the substituted URL (#, /, %, @ or whitespace)',
      fix: 'Set DATABASE_URL_OVERRIDE with a percent-encoded password, or choose a URL-safe secret.',
    });
  } else if (password.length < 8) {
    push({
      id: 'database.password',
      severity: 'fail',
      detail: `the database password is only ${password.length} characters`,
      fix: 'Use at least 16 characters; a password manager or `openssl rand -base64 24` is enough.',
    });
  } else if (password.length < 16 || password.classes < 2) {
    push({
      id: 'database.password',
      severity: 'warn',
      detail:
        password.length < 16
          ? `the database password is only ${password.length} characters`
          : 'the database password uses a single character class',
      fix: 'Prefer 16+ characters mixing case, digits and symbols (`openssl rand -base64 24`).',
    });
  } else {
    push({
      id: 'database.password',
      severity: 'ok',
      detail: `the database password is ${password.length} characters and mixes character classes`,
    });
  }

  /* Cookie and public origin ---------------------------------------------- */
  const publicUrlRaw = valueOr(input.env, 'APP_PUBLIC_URL', DEFAULT_PUBLIC_URL);
  const publicUrl = originOf(publicUrlRaw);
  const cookieSecure = isTrue(value(input.env, 'COOKIE_SECURE'));

  if (publicUrl === null) {
    push({
      id: 'security.public-url',
      severity: 'fail',
      detail: `APP_PUBLIC_URL is not an http(s) URL: ${publicUrlRaw}`,
      fix: 'Set it to the exact public origin, e.g. https://crm.example.com.',
    });
  } else {
    const path = publicUrl.pathname !== '/' || publicUrl.search !== '' || publicUrl.hash !== '';
    if (path) {
      push({
        id: 'security.public-url',
        severity: 'warn',
        detail:
          'APP_PUBLIC_URL carries a path or query — invite and reset links are built from an origin',
        fix: 'Use the bare origin, e.g. https://crm.example.com.',
      });
    } else if (isLoopback(publicUrl.hostname)) {
      push({
        id: 'security.public-url',
        severity: 'warn',
        detail: `APP_PUBLIC_URL points at ${publicUrl.hostname}; invite and reset links only work on this machine`,
        fix: 'Set it to the public origin once the deployment is reachable.',
      });
    } else {
      push({
        id: 'security.public-url',
        severity: 'ok',
        detail: `APP_PUBLIC_URL is ${publicUrl.origin}`,
      });
    }

    if (publicUrl.protocol === 'https:') {
      push(
        cookieSecure
          ? {
              id: 'security.cookie-secure',
              severity: 'ok',
              detail: 'COOKIE_SECURE is on, matching the https origin',
            }
          : {
              id: 'security.cookie-secure',
              severity: 'fail',
              detail:
                'COOKIE_SECURE is not true while APP_PUBLIC_URL is https — the session cookie could travel in clear',
              fix: 'Set COOKIE_SECURE=true in .env.docker.',
            },
      );
    } else if (cookieSecure) {
      push({
        id: 'security.cookie-secure',
        severity: 'warn',
        detail:
          'COOKIE_SECURE is true but APP_PUBLIC_URL is http — sign-in will not persist in a browser',
        fix: 'Terminate TLS and set APP_PUBLIC_URL to the https origin, or turn COOKIE_SECURE off for local testing.',
      });
    } else {
      push({
        id: 'security.cookie-secure',
        severity: 'warn',
        detail:
          'COOKIE_SECURE is off and the public origin is http — the session cookie can travel in clear',
        fix: 'Set COOKIE_SECURE=true once TLS terminates in front of web.',
      });
    }
  }

  const corsOrigins = (value(input.env, 'CORS_ORIGINS') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (corsOrigins.length === 0) {
    push({
      id: 'security.cors',
      severity: 'fail',
      detail: 'CORS_ORIGINS is empty, so the CSRF origin check cannot pass',
      fix: 'Set it to the exact public origin (comma-separate additional origins).',
    });
  } else {
    const matches =
      publicUrl !== null &&
      corsOrigins.some((entry) => {
        const parsed = originOf(entry);
        return parsed !== null && parsed.origin === publicUrl.origin;
      });
    push(
      matches
        ? {
            id: 'security.cors',
            severity: 'ok',
            detail: `CORS_ORIGINS allows ${publicUrl?.origin ?? ''}`,
          }
        : {
            id: 'security.cors',
            severity: 'fail',
            detail:
              publicUrl === null
                ? 'CORS_ORIGINS cannot be compared with an invalid APP_PUBLIC_URL'
                : `CORS_ORIGINS does not contain ${publicUrl.origin}`,
            fix: 'Use the exact origin, scheme and port included — no trailing slash, no wildcard.',
          },
    );
  }

  const sameSite = valueOr(input.env, 'COOKIE_SAMESITE', DEFAULT_SAMESITE).toLowerCase();
  push(
    sameSite === DEFAULT_SAMESITE
      ? {
          id: 'security.samesite',
          severity: 'ok',
          detail: `COOKIE_SAMESITE is ${DEFAULT_SAMESITE}`,
        }
      : {
          id: 'security.samesite',
          severity: 'warn',
          detail: `COOKIE_SAMESITE is ${sameSite}; the CSRF origin check is written for lax`,
          fix: 'Keep COOKIE_SAMESITE=lax unless your proxy topology requires otherwise.',
        },
  );

  // Compose owns TRUST_PROXY in the Docker stack (`x-api-env` sets '1' for the
  // bundled nginx), so its absence from `.env.docker` is expected, not a defect.
  const trustProxy = value(input.env, 'TRUST_PROXY') ?? (input.mode === 'docker' ? '1' : undefined);
  if (trustProxy === undefined) {
    push({
      id: 'security.trust-proxy',
      severity: 'warn',
      detail: 'TRUST_PROXY is not set, so rate limiting keys every client to the proxy address',
      fix: 'Set TRUST_PROXY=1 behind the bundled nginx (Compose already does this).',
    });
  } else {
    push({
      id: 'security.trust-proxy',
      severity: 'ok',
      detail: `TRUST_PROXY is ${trustProxy}`,
    });
  }

  if (value(input.env, 'SMTP_HOST') === undefined) {
    push({
      id: 'mail.smtp',
      severity: 'warn',
      detail: 'SMTP_HOST is empty, so invitations and password resets are only logged',
      fix: 'Configure SMTP_HOST (and port/user/pass/from) with a relay reachable from the container.',
    });
  } else {
    push({ id: 'mail.smtp', severity: 'ok', detail: 'SMTP is configured' });
  }

  const hostname = valueOr(input.env, 'INSTANCE_HOSTNAME', DEFAULT_INSTANCE_HOSTNAME);
  push(
    isLoopback(hostname)
      ? {
          id: 'instance.hostname',
          severity: 'warn',
          detail: `INSTANCE_HOSTNAME is ${hostname}; the sign-in screen shows a machine-local name`,
          fix: 'Set INSTANCE_HOSTNAME to the name users recognise.',
        }
      : {
          id: 'instance.hostname',
          severity: 'ok',
          detail: `INSTANCE_HOSTNAME is ${hostname}`,
        },
  );

  const timezone = valueOr(input.env, 'TENANT_TIMEZONE', DEFAULT_TIMEZONE);
  push(
    isTimeZone(timezone)
      ? { id: 'tenant.timezone', severity: 'ok', detail: `TENANT_TIMEZONE is ${timezone}` }
      : {
          id: 'tenant.timezone',
          severity: 'fail',
          detail: `TENANT_TIMEZONE is not an IANA zone: ${timezone}`,
          fix: 'Use a zone such as Europe/Berlin or UTC — "overdue" and date-only fields depend on it.',
        },
  );

  /* Disk ------------------------------------------------------------------ */
  const diskFinding = (id: string, label: string, freeBytes: number | undefined): Finding => {
    if (freeBytes === undefined) {
      return { id, severity: 'warn', detail: `free space on ${label} could not be read` };
    }
    if (freeBytes < limits.minFreeBytes) {
      return {
        id,
        severity: 'fail',
        detail: `${label} has ${formatBytes(freeBytes)} free — below the ${formatBytes(limits.minFreeBytes)} floor`,
        fix: 'Free space or move the volume/backups directory to a larger disk before it fills.',
      };
    }
    if (freeBytes < limits.warnFreeBytes) {
      return {
        id,
        severity: 'warn',
        detail: `${label} has ${formatBytes(freeBytes)} free — plan for more`,
        fix: 'A full disk takes the database down with it; add space or prune old dumps.',
      };
    }
    return { id, severity: 'ok', detail: `${label} has ${formatBytes(freeBytes)} free` };
  };

  push(
    diskFinding(
      'disk.backups',
      `the backups directory (${input.backups.dir})`,
      input.disk.backupsFreeBytes,
    ),
  );
  if (input.disk.dockerFreeBytes !== undefined) {
    push(diskFinding('disk.docker', 'the Docker data root', input.disk.dockerFreeBytes));
  }

  /* Backups --------------------------------------------------------------- */
  if (input.backups.newestAgeHours === undefined) {
    push({
      id: 'backups.freshness',
      severity: 'warn',
      detail: `no custotal-*.dump found in ${input.backups.dir}`,
      fix: 'Run `pnpm docker:backup`, or start the scheduled service with `pnpm docker:backup:up`.',
    });
  } else if (input.backups.newestAgeHours > limits.maxBackupAgeHours) {
    push({
      id: 'backups.freshness',
      severity: 'warn',
      detail: `the newest dump in ${input.backups.dir} is ${formatAge(input.backups.newestAgeHours)} old (threshold ${limits.maxBackupAgeHours} h)`,
      fix: 'Check `pnpm docker:backup:logs`: a scheduler that stops silently is the failure this check exists for.',
    });
  } else {
    push({
      id: 'backups.freshness',
      severity: 'ok',
      detail: `the newest dump in ${input.backups.dir} is ${formatAge(input.backups.newestAgeHours)} old${
        input.backups.newestBytes === undefined
          ? ''
          : ` (${formatBytes(input.backups.newestBytes)})`
      }`,
    });
  }

  /* Roll-up --------------------------------------------------------------- */
  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const finding of findings) {
    counts[finding.severity] += 1;
  }
  const strict = input.strict === true;
  const exitCode = counts.fail > 0 || (strict && counts.warn > 0) ? 1 : 0;

  return { findings, counts, exitCode };
}

// Environment-file guard.
//
//   pnpm check:env
//
// One `.env` at the workspace root serves the API (Node's --env-file), the web
// app (Vite's envDir) and the docker:dev stack (Compose --env-file). That is
// convenient, and it removes a whole class of "the ports disagree" bugs — but it
// puts public and secret configuration in the same file, where a single rename
// would ship a credential to the browser.
//
// Vite inlines every VITE_-prefixed key into the bundle. This check enforces the
// naming rule mechanically so the convenience does not depend on reviewer
// attention:
//
//   1. a VITE_ key may not look like a credential;
//   2. a VITE_ value may not be a connection string carrying credentials;
//   3. a VITE_ value may not use ${...} interpolation — Vite expands it, Node and
//      Compose pass it through literally, so the same file would mean two things;
//   4. a key may not appear twice in one file (the last one silently wins).
//
// It also guards the deployment file against a failure that only shows up after a
// full image build: `.env.docker` still carrying a template database password.
// `docker compose` accepts any non-empty POSTGRES_PASSWORD, so the stack builds,
// starts the database, runs the migrations, and only then does the API refuse to
// boot (src/config.ts) — which surfaces as a crash-looping `api` container and a
// "dependency failed to start" error. Checking it here fails in a second instead.
//
// Deployment-only file: a plain DATABASE_URL in `.env.docker` is ignored, because
// the compose `environment` block (which derives it from POSTGRES_*) wins over
// `env_file`. Writing it there looks like it works — the container just keeps
// dialling the derived URL — so it is reported as an error pointing at
// DATABASE_URL_OVERRIDE instead.
import { existsSync, readFileSync } from 'node:fs';
// The weak-password rule lives with the code that enforces it at start-up
// (src/db-url.ts), so this guard cannot drift from the server's own list.
import { isWeakDatabasePassword } from '../apps/api/src/db-url.ts';
import { parseAutomationConfig } from '../apps/api/src/automation-config.ts';
import { parseOidcConfig, type OidcEnvironment } from '../apps/api/src/oidc-config.ts';

const ROOT = new URL('..', import.meta.url);

/** Committed templates are checked too: they are what every developer copies. */
const ENV_FILES = [
  '.env.example',
  '.env',
  '.env.local',
  '.env.test',
  '.env.docker.example',
  '.env.docker',
];

const CREDENTIAL_NAME = /(SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|PRIVATE_?KEY|DATABASE_URL|DSN)/i;
const CREDENTIALS_IN_URL = /:\/\/[^/\s@]+:[^/\s@]+@/;

interface Problem {
  file: string;
  line: number;
  message: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && /^(['"]).*\1$/.test(trimmed)) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function checkFile(fileName: string): Problem[] {
  const problems: Problem[] = [];
  const seen = new Map<string, number>();
  const lines = readFileSync(new URL(fileName, ROOT), 'utf8').split(/\r?\n/);

  lines.forEach((raw, index) => {
    const lineNumber = index + 1;
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;

    const separator = line.indexOf('=');
    if (separator === -1) {
      problems.push({ file: fileName, line: lineNumber, message: 'not a KEY=VALUE assignment' });
      return;
    }

    const key = line.slice(0, separator).trim();
    const value = unquote(line.slice(separator + 1));

    const previous = seen.get(key);
    if (previous !== undefined) {
      problems.push({
        file: fileName,
        line: lineNumber,
        message: `${key} already set on line ${previous} (the last value silently wins)`,
      });
    } else {
      seen.set(key, lineNumber);
    }

    if (fileName === '.env.docker' && key === 'DATABASE_URL') {
      problems.push({
        file: fileName,
        line: lineNumber,
        message:
          'DATABASE_URL is ignored here — compose derives it from POSTGRES_* and that overrides env_file. ' +
          'Use DATABASE_URL_OVERRIDE instead.',
      });
    }

    if (!key.startsWith('VITE_')) return;

    if (CREDENTIAL_NAME.test(key.slice('VITE_'.length))) {
      problems.push({
        file: fileName,
        line: lineNumber,
        message: `${key} looks like a credential and would be inlined into the browser bundle by Vite`,
      });
    }

    if (CREDENTIALS_IN_URL.test(value)) {
      problems.push({
        file: fileName,
        line: lineNumber,
        message: `${key} is a VITE_ value containing credentials, which would ship to the browser`,
      });
    }

    if (value.includes('${')) {
      problems.push({
        file: fileName,
        line: lineNumber,
        message: `${key} uses \${...} interpolation, which Vite expands but Node and Compose pass through literally`,
      });
    }
  });

  return problems;
}

/** Every `KEY=VALUE` assignment in a file, with the line it came from. */
function assignments(fileName: string): Map<string, { line: number; value: string }> {
  const values = new Map<string, { line: number; value: string }>();
  const lines = readFileSync(new URL(fileName, ROOT), 'utf8').split(/\r?\n/);

  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;

    const separator = line.indexOf('=');
    if (separator === -1) return;

    values.set(line.slice(0, separator).trim(), {
      line: index + 1,
      value: unquote(line.slice(separator + 1)),
    });
  });

  return values;
}

/** Compose lets the shell environment win over `--env-file`, so it wins here too. */
function fromShell(key: string): string | undefined {
  const value = process.env[key];
  return value === undefined || value.trim() === '' ? undefined : value.trim();
}

/**
 * The deployment file's database credential, validated the way the API validates
 * it at start-up — same URL, same rule, one build earlier.
 */
function checkDeployment(fileName: string): Problem[] {
  if (!existsSync(new URL(fileName, ROOT))) return [];

  const values = assignments(fileName);
  const passwordLine = values.get('POSTGRES_PASSWORD')?.line ?? 1;
  const password = fromShell('POSTGRES_PASSWORD') ?? values.get('POSTGRES_PASSWORD')?.value;
  const overrideLine = values.get('DATABASE_URL_OVERRIDE')?.line ?? 1;
  const override = fromShell('DATABASE_URL_OVERRIDE') ?? values.get('DATABASE_URL_OVERRIDE')?.value;

  if (password === undefined || password === '') {
    return [
      {
        file: fileName,
        line: passwordLine,
        message:
          'POSTGRES_PASSWORD is required — docker/compose.yaml refuses to start `db` without it',
      },
    ];
  }

  // Derived exactly as docker/compose.yaml derives it, so this sees the URL the
  // API will actually dial: the override when set, the POSTGRES_* trio otherwise.
  const user = fromShell('POSTGRES_USER') ?? values.get('POSTGRES_USER')?.value ?? 'custotal';
  const database = fromShell('POSTGRES_DB') ?? values.get('POSTGRES_DB')?.value ?? 'custotal';
  const url = override ?? `postgresql://${user}:${password}@db:5432/${database}`;

  if (!isWeakDatabasePassword(url)) return [];

  return [
    {
      file: fileName,
      line: override === undefined ? passwordLine : overrideLine,
      message:
        'this is a template database password, so `api` would crash-loop after the whole stack has been built. ' +
        'Set a real secret. The database keeps the password it was created with, so if the volume already exists, ' +
        'change it in PostgreSQL (ALTER USER) or remove the volume — editing this line alone does not update it.',
    },
  ];
}

/**
 * Parses SSO settings with the same rules the API applies at start-up. The
 * templates ship disabled, so an untouched checkout is silent; turning
 * OIDC_ENABLED on with an incomplete or insecure block fails here before a
 * container restart loops on the same error.
 */
function checkOidcConfiguration(fileName: string): Problem[] {
  const values = assignments(fileName);
  const env: Record<string, string | undefined> = {};
  for (const [key, entry] of values) {
    if (key.startsWith('OIDC_') || key === 'NODE_ENV') env[key] = entry.value;
  }
  // Node and Compose both let an exported shell value win over these active
  // files, so validate the effective values rather than the file alone.
  if (fileName === '.env' || fileName === '.env.docker') {
    for (const key of Object.keys(process.env)) {
      if ((key.startsWith('OIDC_') || key === 'NODE_ENV') && process.env[key] !== undefined) {
        env[key] = process.env[key];
      }
    }
  }
  const rawNodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase();
  const nodeEnv: OidcEnvironment =
    fileName === '.env.docker'
      ? 'production'
      : rawNodeEnv === 'production' ||
          rawNodeEnv === 'staging' ||
          rawNodeEnv === 'development' ||
          rawNodeEnv === 'test'
        ? rawNodeEnv
        : 'development';
  const line =
    values.get('OIDC_ENABLED')?.line ??
    [...values.entries()].find(([key]) => key.startsWith('OIDC_'))?.[1].line ??
    1;
  try {
    parseOidcConfig(env, nodeEnv);
  } catch (error) {
    return [
      {
        file: fileName,
        line,
        message: `invalid OIDC configuration: ${error instanceof Error ? error.message : 'unknown error'}`,
      },
    ];
  }
  return [];
}

/**
 * Parses automation settings with the same rules the API applies at start-up.
 * The templates ship disabled, so an untouched checkout is silent; turning
 * AUTOMATION_ENABLED on with an incomplete keyring or a non-HTTPS webhook
 * origin fails here before the API crash-loops on the same error.
 */
function checkAutomationConfiguration(fileName: string): Problem[] {
  const values = assignments(fileName);
  const env: Record<string, string | undefined> = { NODE_ENV: process.env.NODE_ENV };
  for (const [key, entry] of values) {
    if (key.startsWith('AUTOMATION_') || key === 'NODE_ENV') env[key] = entry.value;
  }
  if (fileName === '.env' || fileName === '.env.docker') {
    for (const key of Object.keys(process.env)) {
      if ((key.startsWith('AUTOMATION_') || key === 'NODE_ENV') && process.env[key] !== undefined) {
        env[key] = process.env[key];
      }
    }
  }
  const rawNodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase();
  const nodeEnv =
    fileName === '.env.docker'
      ? 'production'
      : rawNodeEnv === 'production' ||
          rawNodeEnv === 'staging' ||
          rawNodeEnv === 'development' ||
          rawNodeEnv === 'test'
        ? rawNodeEnv
        : 'development';
  const line =
    values.get('AUTOMATION_ENABLED')?.line ??
    [...values.entries()].find(([key]) => key.startsWith('AUTOMATION_'))?.[1].line ??
    1;
  try {
    parseAutomationConfig(env, nodeEnv);
  } catch (error) {
    return [
      {
        file: fileName,
        line,
        message: `invalid automation configuration: ${error instanceof Error ? error.message : 'unknown error'}`,
      },
    ];
  }
  return [];
}

const scanned = ENV_FILES.filter((fileName) => existsSync(new URL(fileName, ROOT)));
const problems = [
  ...scanned.flatMap(checkFile),
  ...scanned.flatMap(checkOidcConfiguration),
  ...scanned.flatMap(checkAutomationConfiguration),
  ...checkDeployment('.env.docker'),
];

if (problems.length > 0) {
  console.error(`\n[check-env] ${problems.length} problem(s) in the environment files:\n`);
  for (const { file, line, message } of problems) {
    console.error(`  ${file}:${line}  ${message}`);
  }
  console.error(
    '\nOnly VITE_-prefixed keys reach the browser. Everything else stays server-side — ' +
      'see .env.example for the rule.\n',
  );
  process.exitCode = 1;
} else if (scanned.length === 0) {
  console.log('[check-env] no environment files present — nothing to check');
} else {
  console.log(`[check-env] ok — ${scanned.length} file(s) clean: ${scanned.join(', ')}`);
}

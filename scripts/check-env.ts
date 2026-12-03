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
// Deployment-only file: a plain DATABASE_URL in `.env.docker` is ignored, because
// the compose `environment` block (which derives it from POSTGRES_*) wins over
// `env_file`. Writing it there looks like it works — the container just keeps
// dialling the derived URL — so it is reported as an error pointing at
// DATABASE_URL_OVERRIDE instead.
import { existsSync, readFileSync } from 'node:fs';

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

const scanned = ENV_FILES.filter((fileName) => existsSync(new URL(fileName, ROOT)));
const problems = scanned.flatMap(checkFile);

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

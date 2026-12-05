// Shared plumbing for the root operator scripts (`doctor`, `restore-drill`).
//
// The two scripts answer the same two questions — which Compose project is this,
// and what does its environment file actually say — and both must behave the
// same way from PowerShell, cmd, bash and CI. Keeping that here means a fix to
// the Compose flag order or to the env-file parser cannot land in one script and
// miss the other.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root, resolved from this file so the caller's cwd never matters. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export type StackMode = 'docker' | 'source';

export interface StackTarget {
  readonly mode: StackMode;
  /** Compose files, in the order Compose applies them. */
  readonly files: readonly string[];
  /** The environment file Compose substitutes from, relative to the repository root. */
  readonly envFile: string;
  /** The deployment service whose health the scripts care about. */
  readonly service: 'db';
}

/**
 * The two documented stacks: a deployment (`.env.docker`, one compose file) and
 * a from-source install (workspace `.env` plus the dev overlay, which starts the
 * database container the host API dials).
 */
export function stackTarget(mode: StackMode): StackTarget {
  return mode === 'docker'
    ? { mode, files: ['docker/compose.yaml'], envFile: '.env.docker', service: 'db' }
    : {
        mode,
        files: ['docker/compose.yaml', 'docker/compose.dev.yaml'],
        envFile: '.env',
        service: 'db',
      };
}

/**
 * `docker compose -f … --env-file …` as argv, matching the root `docker:*`
 * scripts. The env file is only passed when it exists: Compose treats a missing
 * `--env-file` as an error, while the operators' own messages are clearer.
 */
export function composeCommand(target: StackTarget): string[] {
  const args = ['compose'];
  for (const file of target.files) {
    args.push('-f', file);
  }
  if (existsSync(resolve(ROOT, target.envFile))) {
    args.push('--env-file', target.envFile);
  }
  return args;
}

/**
 * Runs a command and returns its trimmed stdout, or `undefined` when it fails
 * or times out. Every caller treats "undefined" as "could not tell", so a
 * missing binary degrades into a warning rather than an exception.
 */
export function capture(
  command: string,
  args: readonly string[],
  options: { readonly shell?: boolean; readonly timeoutMs?: number } = {},
): string | undefined {
  try {
    return execFileSync(command, [...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 20_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: options.shell ?? false,
    }).trim();
  } catch {
    return undefined;
  }
}

/**
 * Runs a fixed command line through the platform shell. Only for tools that are
 * shell shims rather than executables (`pnpm` is a `.cmd` on Windows); the
 * command line is a constant written here, never assembled from user input.
 */
export function captureShell(commandLine: string, timeoutMs = 20_000): string | undefined {
  try {
    return execFileSync(
      process.platform === 'win32' ? 'cmd' : '/bin/sh',
      [process.platform === 'win32' ? '/c' : '-c', commandLine],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: timeoutMs,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
  } catch {
    return undefined;
  }
}

/** True when the command exits 0; used for probes whose output is irrelevant. */
export function commandSucceeds(
  command: string,
  args: readonly string[],
  timeoutMs = 20_000,
): boolean {
  try {
    execFileSync(command, [...args], {
      cwd: ROOT,
      timeout: timeoutMs,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

/** `pnpm` is a `.cmd` shim on Windows, which needs a shell to be spawned. */
export const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

/**
 * `KEY=VALUE` lines from an env file: comments, blanks and an `export ` prefix
 * ignored, one layer of matching quotes removed. Values are NOT interpolated —
 * this reads what the operator wrote, which is what Compose will substitute.
 */
export function readEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const assignment = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const separator = assignment.indexOf('=');
    if (separator === -1) continue;
    const key = assignment.slice(0, separator).trim();
    if (key === '') continue;
    let value = assignment.slice(separator + 1).trim();
    if (value.length >= 2 && /^(['"]).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/**
 * One setting with the precedence Compose and the API actually use: the shell
 * environment wins over the file. Empty values count as unset so a blank line in
 * the template cannot silently shadow a default.
 */
export function envValue(
  env: Readonly<Record<string, string>>,
  key: string,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const shell = environment[key]?.trim();
  if (shell !== undefined && shell !== '') return shell;
  const file = env[key]?.trim();
  return file === undefined || file === '' ? undefined : file;
}

export interface StackEntry {
  readonly service?: string;
  readonly state?: string;
  readonly publishedPorts: readonly number[];
}

/** `docker compose ps --format json`, tolerant of the newline-delimited shape. */
export function parseStack(output: string | undefined): StackEntry[] {
  if (output === undefined || output === '') return [];

  const chunks: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(output);
    if (Array.isArray(parsed)) chunks.push(...parsed);
    else chunks.push(parsed);
  } catch {
    for (const line of output.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        chunks.push(JSON.parse(trimmed));
      } catch {
        // A line that is not JSON (a warning from Compose) adds no evidence.
      }
    }
  }

  const entries: StackEntry[] = [];
  for (const chunk of chunks) {
    if (typeof chunk !== 'object' || chunk === null) continue;
    const record = chunk as Record<string, unknown>;
    const publishers = Array.isArray(record.Publishers) ? record.Publishers : [];
    const publishedPorts: number[] = [];
    for (const publisher of publishers) {
      if (typeof publisher !== 'object' || publisher === null) continue;
      const port = (publisher as Record<string, unknown>).PublishedPort;
      if (typeof port === 'number' && port > 0) publishedPorts.push(port);
    }
    entries.push({
      ...(typeof record.Service === 'string' ? { service: record.Service } : {}),
      ...(typeof record.State === 'string' ? { state: record.State } : {}),
      publishedPorts,
    });
  }
  return entries;
}

/** `localhost:5432` host/port pair from a postgres connection string. */
export function connectionOf(url: string): { host: string; port: number } | undefined {
  try {
    const parsed = new URL(url);
    const port = parsed.port === '' ? 5432 : Number(parsed.port);
    if (parsed.hostname === '' || !Number.isInteger(port)) return undefined;
    return { host: parsed.hostname, port };
  } catch {
    return undefined;
  }
}

// Toolchain drift guard.
//
//   pnpm check:toolchain
//
// The Node version is necessarily written down in several places — the Docker
// base images cannot read `.nvmrc`, and CI needs `engines` to fail fast on a
// wrong runtime — but those copies drifting apart is a classic monorepo failure:
// CI, the developer laptop and the shipped image end up on different runtimes,
// and the difference only shows up as a production-only type-stripping or
// module-resolution error.
//
// This script asserts the copies agree, so the review question is "did you run
// `pnpm check:toolchain`?" instead of "did you remember all four files?".
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, ROOT), 'utf8');
}

/** `^24.19.0`, `~24.19.0`, `>=24.19.0` and `24.19.0` all describe one version here. */
function normalize(range: string): string {
  return range.trim().replace(/^[\^~]|^>=?\s*/, '');
}

function firstGroup(source: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(source);
  if (match === null || match[1] === undefined) {
    throw new Error(`could not read ${label}`);
  }
  return match[1];
}

const manifest = JSON.parse(read('package.json')) as {
  engines?: { node?: string; pnpm?: string };
  devEngines?: { runtime?: { version?: string } };
  packageManager?: string;
};

const nodeSources: { label: string; value: string }[] = [
  { label: '.nvmrc', value: read('.nvmrc').trim() },
  {
    label: 'package.json engines.node',
    value: normalize(manifest.engines?.node ?? ''),
  },
  {
    label: 'package.json devEngines.runtime.version',
    value: normalize(manifest.devEngines?.runtime?.version ?? ''),
  },
  {
    label: 'docker/bake.hcl NODE_VERSION',
    value: firstGroup(
      read('docker/bake.hcl'),
      /variable\s+"NODE_VERSION"\s*\{[^}]*default\s*=\s*"([^"]+)"/s,
      'docker/bake.hcl NODE_VERSION',
    ),
  },
  {
    label: 'apps/api/Dockerfile ARG NODE_VERSION',
    value: firstGroup(
      read('apps/api/Dockerfile'),
      /^ARG\s+NODE_VERSION=(\S+)\s*$/m,
      'apps/api/Dockerfile ARG NODE_VERSION',
    ),
  },
  {
    label: 'apps/web/Dockerfile ARG NODE_VERSION',
    value: firstGroup(
      read('apps/web/Dockerfile'),
      /^ARG\s+NODE_VERSION=(\S+)\s*$/m,
      'apps/web/Dockerfile ARG NODE_VERSION',
    ),
  },
  {
    label: 'docker/dev.Dockerfile ARG NODE_VERSION',
    value: firstGroup(
      read('docker/dev.Dockerfile'),
      /^ARG\s+NODE_VERSION=(\S+)\s*$/m,
      'docker/dev.Dockerfile ARG NODE_VERSION',
    ),
  },
];

const pnpmSources: { label: string; value: string }[] = [
  {
    label: 'package.json packageManager',
    value: normalize(manifest.packageManager?.replace(/^pnpm@/, '') ?? ''),
  },
  {
    label: 'package.json engines.pnpm',
    value: normalize(manifest.engines?.pnpm ?? ''),
  },
];

function report(name: string, sources: { label: string; value: string }[]): boolean {
  const distinct = new Set(sources.map((source) => source.value));
  const width = Math.max(...sources.map((source) => source.label.length));

  console.log(`\n${name}`);
  for (const { label, value } of sources) {
    // The first source is the reference (`.nvmrc` for Node, `packageManager` for
    // pnpm); anything that differs from it is flagged, so the outlier is obvious.
    const marker = value === sources[0]?.value ? '  ' : '≠ ';
    console.log(`  ${marker}${label.padEnd(width)}  ${value}`);
  }

  if (distinct.size !== 1) {
    console.error(
      `\n[check-toolchain] ${name} disagrees: ${[...distinct].join(', ')}\n` +
        `Every entry above must name the same version. Update the outliers, then re-run.`,
    );
    return false;
  }

  console.log(`  ok — all ${sources.length} declarations agree on ${sources[0]?.value}`);
  return true;
}

const nodeOk = report('Node', nodeSources);
const pnpmOk = report('pnpm', pnpmSources);

if (!nodeOk || !pnpmOk) {
  process.exitCode = 1;
}

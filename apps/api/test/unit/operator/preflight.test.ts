// Unit tests for the `pnpm doctor` policy (src/operator/preflight.ts).
//
// Every rule is exercised at its boundary — Compose 2.24, server version
// 179999/180000, the disk thresholds, a fresh vs stale dump — because those are
// exactly the values a deployment sits next to when it fails, and none of them
// can be asserted comfortably against a real stack.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  evaluatePreflight,
  formatAge,
  formatBytes,
  newestDumpOf,
  versionAtLeast,
  type Finding,
  type PreflightInput,
  type Severity,
} from '../../../src/operator/preflight.ts';

const GIB = 1024 ** 3;

/** A deployment that should produce no warning and no failure at all. */
const VALID_ENV: Readonly<Record<string, string>> = {
  NODE_ENV: 'production',
  POSTGRES_USER: 'custotal',
  POSTGRES_DB: 'custotal',
  POSTGRES_PASSWORD: 'Xk9vLm2tRq7wZp4s',
  APP_PUBLIC_URL: 'https://crm.example.com',
  CORS_ORIGINS: 'https://crm.example.com',
  COOKIE_SECURE: 'true',
  COOKIE_SAMESITE: 'lax',
  TRUST_PROXY: '1',
  SMTP_HOST: 'smtp.example.com',
  INSTANCE_HOSTNAME: 'crm.example.com',
  TENANT_TIMEZONE: 'Europe/Berlin',
};

interface Overrides {
  mode?: PreflightInput['mode'];
  envFileExists?: boolean;
  env?: Record<string, string>;
  toolchain?: Partial<PreflightInput['toolchain']>;
  compose?: Partial<PreflightInput['compose']>;
  database?: Partial<PreflightInput['database']>;
  ports?: PreflightInput['ports'];
  disk?: Partial<PreflightInput['disk']>;
  backups?: Partial<PreflightInput['backups']>;
  strict?: boolean;
  limits?: Partial<PreflightInput['limits']>;
}

function scenario(overrides: Overrides = {}): PreflightInput {
  const mode = overrides.mode ?? 'docker';
  return {
    mode,
    envFile: {
      path: mode === 'docker' ? '.env.docker' : '.env',
      exists: overrides.envFileExists ?? true,
    },
    env: { ...VALID_ENV, ...overrides.env },
    toolchain: {
      node: 'v24.19.0',
      nodeFloor: '^24.19.0',
      pnpm: '11.21.0',
      pnpmFloor: '^11.21.0',
      docker: '27.5.1',
      compose: '2.32.4',
      ...overrides.toolchain,
    },
    compose: { valid: true, running: true, ...overrides.compose },
    database: {
      external: false,
      reachable: true,
      serverVersionNum: 180_000,
      ...overrides.database,
    },
    ports: overrides.ports ?? [
      { name: 'CUSTOTAL_HTTP_PORT', port: 8083, free: true, heldByStack: false },
    ],
    disk: { backupsFreeBytes: 50 * GIB, dockerFreeBytes: 50 * GIB, ...overrides.disk },
    backups: {
      dir: './backups',
      newestAgeHours: 2,
      newestBytes: 20 * 1024 ** 2,
      ...overrides.backups,
    },
    ...(overrides.strict === undefined ? {} : { strict: overrides.strict }),
    ...(overrides.limits === undefined ? {} : { limits: overrides.limits }),
  };
}

function finding(input: PreflightInput, id: string): Finding {
  const found = evaluatePreflight(input).findings.find((entry) => entry.id === id);
  if (found === undefined) {
    throw new Error(`no finding with id ${id}`);
  }
  return found;
}

function severity(input: PreflightInput, id: string): Severity {
  return finding(input, id).severity;
}

describe('versionAtLeast', () => {
  it('compares the declared floor numerically, ignoring the range prefix', () => {
    expect(versionAtLeast('24.19.0', '^24.19.0')).toBe(true);
    expect(versionAtLeast('v24.19.0', '24.19.0')).toBe(true);
    expect(versionAtLeast('24.18.9', '^24.19.0')).toBe(false);
    expect(versionAtLeast('2.24', '>=2.24.0')).toBe(true);
    expect(versionAtLeast('2.23.9', '2.24.0')).toBe(false);
    expect(versionAtLeast('27.5.1', '24')).toBe(true);
  });

  it('returns undefined when a side is missing or unparseable', () => {
    expect(versionAtLeast(undefined, '1.0.0')).toBeUndefined();
    expect(versionAtLeast('', '1.0.0')).toBeUndefined();
    expect(versionAtLeast('1.0.0', undefined)).toBeUndefined();
    expect(versionAtLeast('latest', '1.0.0')).toBeUndefined();
  });
});

describe('formatBytes / formatAge', () => {
  it('formats disk figures for humans', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KiB');
    expect(formatBytes(5 * GIB)).toBe('5.0 GiB');
    expect(formatBytes(-1)).toBe('unknown');
  });

  it('formats dump age with the unit the threshold is written in', () => {
    expect(formatAge(0.25)).toBe('15 min');
    expect(formatAge(6)).toBe('6.0 h');
    expect(formatAge(72)).toBe('3.0 days');
    expect(formatAge(-1)).toBe('an unknown time');
  });
});

describe('a healthy deployment', () => {
  it('passes with no warnings and no failures', () => {
    const result = evaluatePreflight(scenario());

    expect(result.findings.filter((entry) => entry.severity !== 'ok')).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.counts.fail).toBe(0);
    expect(result.counts.warn).toBe(0);
    expect(result.counts.ok).toBe(result.findings.length);
  });

  it('never echoes the password in a finding', () => {
    const secret = 'Xk9vLm2tRq7wZp4s';
    const result = evaluatePreflight(scenario());
    for (const entry of result.findings) {
      expect(entry.detail).not.toContain(secret);
      expect(entry.fix ?? '').not.toContain(secret);
    }
  });
});

describe('environment file', () => {
  it('fails a deployment without .env.docker', () => {
    expect(severity(scenario({ envFileExists: false }), 'env.file')).toBe('fail');
  });

  it('only warns a from-source install without .env, because defaults exist', () => {
    expect(severity(scenario({ mode: 'source', envFileExists: false }), 'env.file')).toBe('warn');
  });
});

describe('toolchain', () => {
  it('fails a Node below the declared floor', () => {
    expect(severity(scenario({ toolchain: { node: '22.12.0' } }), 'toolchain.node')).toBe('fail');
  });

  it('fails when Docker is absent, in both modes', () => {
    expect(severity(scenario({ toolchain: { docker: undefined } }), 'docker.engine')).toBe('fail');
    expect(
      severity(scenario({ mode: 'source', toolchain: { docker: undefined } }), 'docker.engine'),
    ).toBe('fail');
  });

  it('fails Compose older than 2.24 and warns when the version is unreadable', () => {
    expect(severity(scenario({ toolchain: { compose: '2.23.0' } }), 'docker.compose')).toBe('fail');
    expect(severity(scenario({ toolchain: { compose: 'unknown' } }), 'docker.compose')).toBe(
      'warn',
    );
  });

  it('reports a pnpm below the floor', () => {
    expect(severity(scenario({ toolchain: { pnpm: '10.0.0' } }), 'toolchain.pnpm')).toBe('fail');
  });

  it('fails a Compose file that does not parse', () => {
    expect(severity(scenario({ compose: { valid: false } }), 'compose.config')).toBe('fail');
  });
});

describe('database password', () => {
  it('fails the shipped template password in a deployment', () => {
    expect(
      severity(scenario({ env: { POSTGRES_PASSWORD: 'CHANGE_ME' } }), 'database.password'),
    ).toBe('fail');
  });

  it('only warns on a template password in a development checkout', () => {
    const source = scenario({
      mode: 'source',
      env: {
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://custotal:custotal@localhost:5432/custotal',
      },
    });
    expect(severity(source, 'database.password')).toBe('warn');
  });

  it('fails a template password in a production from-source install', () => {
    const source = scenario({
      mode: 'source',
      env: {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://custotal:postgres@localhost:5432/custotal',
      },
    });
    expect(severity(source, 'database.password')).toBe('fail');
  });

  it('fails a password Compose cannot carry in the substituted URL', () => {
    expect(
      severity(scenario({ env: { POSTGRES_PASSWORD: 'aB3!xyzw@secret' } }), 'database.password'),
    ).toBe('fail');
  });

  it('accepts reserved characters when DATABASE_URL_OVERRIDE encodes them', () => {
    const input = scenario({
      env: {
        DATABASE_URL_OVERRIDE:
          'postgresql://u:a%40b%23c%2Fd1234567890@db.example.com:5432/custotal',
      },
      database: { external: true, reachable: true, serverVersionNum: undefined },
    });
    expect(severity(input, 'database.password')).toBe('ok');
  });

  it('fails a very short password and warns on a merely weak one', () => {
    expect(severity(scenario({ env: { POSTGRES_PASSWORD: 'Ab1!' } }), 'database.password')).toBe(
      'fail',
    );
    expect(
      severity(scenario({ env: { POSTGRES_PASSWORD: 'Abc34!xyzw' } }), 'database.password'),
    ).toBe('warn');
    expect(
      severity(
        scenario({ env: { POSTGRES_PASSWORD: 'abcdefghijklmnopqrst' } }),
        'database.password',
      ),
    ).toBe('warn');
  });

  it('fails when no password is configured at all', () => {
    const input = scenario();
    // Deleting the key is the only way to model "not set"; the helper spreads
    // the valid environment, so rebuild it without the password.
    const withoutPassword: PreflightInput = {
      ...input,
      env: Object.fromEntries(
        Object.entries(input.env).filter(([key]) => key !== 'POSTGRES_PASSWORD'),
      ),
    };
    expect(severity(withoutPassword, 'database.password')).toBe('fail');
  });
});

describe('cookie and public origin', () => {
  it('fails COOKIE_SECURE=false behind an https origin', () => {
    expect(severity(scenario({ env: { COOKIE_SECURE: 'false' } }), 'security.cookie-secure')).toBe(
      'fail',
    );
  });

  it('warns on plain http, in both directions', () => {
    expect(
      severity(
        scenario({
          env: { APP_PUBLIC_URL: 'http://crm.example.com', CORS_ORIGINS: 'http://crm.example.com' },
        }),
        'security.cookie-secure',
      ),
    ).toBe('warn');
    expect(
      severity(
        scenario({
          env: {
            APP_PUBLIC_URL: 'http://crm.example.com',
            CORS_ORIGINS: 'http://crm.example.com',
            COOKIE_SECURE: 'true',
          },
        }),
        'security.cookie-secure',
      ),
    ).toBe('warn');
  });

  it('fails an APP_PUBLIC_URL that is not an origin and warns on a path', () => {
    expect(
      severity(scenario({ env: { APP_PUBLIC_URL: 'crm.example.com' } }), 'security.public-url'),
    ).toBe('fail');
    expect(
      severity(
        scenario({ env: { APP_PUBLIC_URL: 'https://crm.example.com/app' } }),
        'security.public-url',
      ),
    ).toBe('warn');
  });

  it('warns when the public origin is loopback', () => {
    expect(
      severity(
        scenario({
          env: { APP_PUBLIC_URL: 'http://localhost:8080', CORS_ORIGINS: 'http://localhost:8080' },
        }),
        'security.public-url',
      ),
    ).toBe('warn');
  });

  it('fails CORS_ORIGINS that is empty or misses the public origin', () => {
    expect(severity(scenario({ env: { CORS_ORIGINS: '' } }), 'security.cors')).toBe('fail');
    expect(
      severity(scenario({ env: { CORS_ORIGINS: 'https://other.example.com' } }), 'security.cors'),
    ).toBe('fail');
  });

  it('accepts several origins when one matches exactly', () => {
    expect(
      severity(
        scenario({ env: { CORS_ORIGINS: 'https://a.example.com, https://crm.example.com' } }),
        'security.cors',
      ),
    ).toBe('ok');
  });

  it('warns on a SameSite other than lax', () => {
    expect(severity(scenario({ env: { COOKIE_SAMESITE: 'strict' } }), 'security.samesite')).toBe(
      'warn',
    );
  });

  it('treats an omitted TRUST_PROXY as Compose-owned in a deployment only', () => {
    expect(severity(scenario({ env: { TRUST_PROXY: '' } }), 'security.trust-proxy')).toBe('ok');
    expect(
      severity(scenario({ mode: 'source', env: { TRUST_PROXY: '' } }), 'security.trust-proxy'),
    ).toBe('warn');
  });

  it('warns on an unconfigured SMTP relay and a localhost instance name', () => {
    expect(severity(scenario({ env: { SMTP_HOST: '' } }), 'mail.smtp')).toBe('warn');
    expect(
      severity(scenario({ env: { INSTANCE_HOSTNAME: 'localhost' } }), 'instance.hostname'),
    ).toBe('warn');
  });

  it('validates the tenant timezone against the runtime IANA database', () => {
    expect(
      severity(scenario({ env: { TENANT_TIMEZONE: 'Mars/Olympus' } }), 'tenant.timezone'),
    ).toBe('fail');
    expect(severity(scenario({ env: { TENANT_TIMEZONE: 'UTC' } }), 'tenant.timezone')).toBe('ok');
  });
});

describe('published ports', () => {
  it('passes a free port and a port held by this stack', () => {
    expect(severity(scenario(), 'ports.CUSTOTAL_HTTP_PORT')).toBe('ok');
    expect(
      severity(
        scenario({
          ports: [{ name: 'CUSTOTAL_HTTP_PORT', port: 8083, free: false, heldByStack: true }],
        }),
        'ports.CUSTOTAL_HTTP_PORT',
      ),
    ).toBe('ok');
  });

  it('fails a port held by another process', () => {
    expect(
      severity(
        scenario({
          ports: [{ name: 'CUSTOTAL_HTTP_PORT', port: 8083, free: false, heldByStack: false }],
        }),
        'ports.CUSTOTAL_HTTP_PORT',
      ),
    ).toBe('fail');
  });
});

describe('database reachability and version', () => {
  it('warns, not fails, when the stack is not running yet', () => {
    expect(severity(scenario({ compose: { running: false } }), 'database.reachable')).toBe('warn');
  });

  it('fails when the db service is up but does not answer', () => {
    expect(severity(scenario({ database: { reachable: false } }), 'database.reachable')).toBe(
      'fail',
    );
  });

  it('fails PostgreSQL below 18 with the uuidv7() reason', () => {
    const input = scenario({ database: { serverVersionNum: 179_999 } });
    expect(severity(input, 'database.version')).toBe('fail');
    expect(finding(input, 'database.version').fix).toContain('uuidv7()');
  });

  it('accepts PostgreSQL 18 exactly', () => {
    expect(
      severity(scenario({ database: { serverVersionNum: 180_000 } }), 'database.version'),
    ).toBe('ok');
  });

  it('treats an external database as reachable-but-unverifiable', () => {
    const input = scenario({
      env: {
        DATABASE_URL_OVERRIDE: 'postgresql://u:p@db.example.com:5432/custotal?sslmode=require',
      },
      database: { external: true, reachable: true, serverVersionNum: undefined },
    });
    expect(severity(input, 'database.reachable')).toBe('ok');
    expect(severity(input, 'database.version')).toBe('warn');
  });

  it('fails an unreachable external database and an invalid override', () => {
    const unreachable = scenario({
      env: { DATABASE_URL_OVERRIDE: 'postgresql://u:p@db.example.com:5432/custotal' },
      database: { external: true, reachable: false, serverVersionNum: undefined },
    });
    expect(severity(unreachable, 'database.reachable')).toBe('fail');

    const invalid = scenario({
      env: { DATABASE_URL_OVERRIDE: 'mysql://u:p@db.example.com/custotal' },
      database: { external: true, reachable: undefined, serverVersionNum: undefined },
    });
    expect(severity(invalid, 'database.override')).toBe('fail');
  });
});

describe('disk headroom', () => {
  it('fails below 1 GiB and warns between 1 and 5 GiB', () => {
    expect(
      severity(scenario({ disk: { backupsFreeBytes: 512 * 1024 ** 2 } }), 'disk.backups'),
    ).toBe('fail');
    expect(severity(scenario({ disk: { backupsFreeBytes: 3 * GIB } }), 'disk.backups')).toBe(
      'warn',
    );
    expect(severity(scenario({ disk: { backupsFreeBytes: 10 * GIB } }), 'disk.backups')).toBe('ok');
  });

  it('warns when free space cannot be read', () => {
    expect(severity(scenario({ disk: { backupsFreeBytes: undefined } }), 'disk.backups')).toBe(
      'warn',
    );
  });

  it('honours overridden thresholds and the Docker root', () => {
    expect(
      severity(
        scenario({
          disk: { dockerFreeBytes: 4 * GIB },
          limits: { minFreeBytes: GIB, warnFreeBytes: 8 * GIB },
        }),
        'disk.docker',
      ),
    ).toBe('warn');
  });
});

describe('backup freshness', () => {
  it('warns when there is no dump at all', () => {
    const input = scenario({ backups: { dir: './backups', newestAgeHours: undefined } });
    const result = finding(input, 'backups.freshness');
    expect(result.severity).toBe('warn');
    expect(result.fix).toContain('pnpm docker:backup');
  });

  it('passes just under the threshold and warns just over it', () => {
    expect(
      severity(
        scenario({
          backups: { dir: './backups', newestAgeHours: DEFAULT_LIMITS.maxBackupAgeHours - 1 },
        }),
        'backups.freshness',
      ),
    ).toBe('ok');
    expect(
      severity(
        scenario({
          backups: { dir: './backups', newestAgeHours: DEFAULT_LIMITS.maxBackupAgeHours + 1 },
        }),
        'backups.freshness',
      ),
    ).toBe('warn');
  });

  it('is promoted to a failure only by --strict', () => {
    const stale = scenario({ backups: { dir: './backups', newestAgeHours: 72 } });
    expect(evaluatePreflight(stale).exitCode).toBe(0);
    expect(evaluatePreflight({ ...stale, strict: true }).exitCode).toBe(1);
  });
});

describe('newestDumpOf', () => {
  it('picks the newest completed dump and ignores partial or foreign files', () => {
    const newest = newestDumpOf([
      { name: 'custotal-2026-12-01T02-00-00Z.dump', ageHours: 72, bytes: 100 },
      { name: 'custotal-2026-12-04T02-00-00Z.dump', ageHours: 6, bytes: 200 },
      { name: 'custotal-2026-12-05T02-00-00Z.dump.part', ageHours: 0.1, bytes: 50 },
      { name: 'notes.txt', ageHours: 0.1, bytes: 10 },
    ]);

    expect(newest).toEqual({ newestAgeHours: 6, newestBytes: 200 });
  });

  it('reports nothing when the directory holds no dump', () => {
    expect(newestDumpOf([])).toBeUndefined();
    expect(newestDumpOf([{ name: 'custotal-x.dump.part', ageHours: 1, bytes: 1 }])).toBeUndefined();
  });

  it('feeds the freshness rule the field names it reads', () => {
    // Regression guard: the evidence layer once spread `{ ageHours, bytes }`,
    // so a fresh dump was reported as "no dump found".
    const newest = newestDumpOf([
      { name: 'custotal-2026-12-05T02-00-00Z.dump', ageHours: 2, bytes: 4096 },
    ]);
    const freshness = finding(
      scenario({ backups: { dir: './backups', newestAgeHours: undefined, ...newest } }),
      'backups.freshness',
    );

    expect(freshness.severity).toBe('ok');
    expect(freshness.detail).toContain('2.0 h');
  });
});

describe('roll-up', () => {
  it('fails on any failure and keeps counting every finding', () => {
    const result = evaluatePreflight(scenario({ toolchain: { node: '22.0.0' } }));
    expect(result.exitCode).toBe(1);
    expect(result.counts.fail).toBe(1);
    expect(result.counts.ok + result.counts.warn + result.counts.fail).toBe(result.findings.length);
  });

  it('passes warnings in normal mode', () => {
    const result = evaluatePreflight(scenario({ env: { SMTP_HOST: '' } }));
    expect(result.counts.warn).toBe(1);
    expect(result.exitCode).toBe(0);
  });
});

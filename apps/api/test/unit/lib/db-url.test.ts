// Unit tests for the single database-URL derivation (src/db-url.ts).
//
// The interesting cases are the ones a hand-written URL cannot express: a
// password with reserved characters, and the localhost-vs-container host that
// decides whether one env file can serve both.
import { describe, expect, it } from 'vitest';
import {
  databaseNameOf,
  databasePasswordOf,
  isWeakDatabasePassword,
  resolveDatabaseUrl,
  resolveTestDatabaseUrl,
} from '../../../src/db-url.ts';

const EMPTY: NodeJS.ProcessEnv = {};

describe('resolveDatabaseUrl', () => {
  it('derives a localhost URL from the POSTGRES_* parts', () => {
    expect(
      resolveDatabaseUrl({
        POSTGRES_USER: 'custotal',
        POSTGRES_PASSWORD: 'secret12',
        POSTGRES_DB: 'custotal',
      }),
    ).toBe('postgresql://custotal:secret12@localhost:5432/custotal');
  });

  it('falls back to the documented defaults when nothing is set', () => {
    expect(resolveDatabaseUrl(EMPTY)).toBe(
      'postgresql://custotal:custotal@localhost:5432/custotal',
    );
  });

  it('uses POSTGRES_HOST and POSTGRES_PORT, which is the only difference between a laptop and a container', () => {
    expect(
      resolveDatabaseUrl({ POSTGRES_HOST: 'db', POSTGRES_PORT: '6543', POSTGRES_PASSWORD: 'pw' }),
    ).toBe('postgresql://custotal:pw@db:6543/custotal');
  });

  it('percent-encodes credentials so reserved characters cannot truncate the URL', () => {
    const url = resolveDatabaseUrl({ POSTGRES_PASSWORD: 'p#s/s%w@rd', POSTGRES_USER: 'a@b' });
    const parsed = new URL(url);
    expect(parsed.password).toBe(encodeURIComponent('p#s/s%w@rd'));
    expect(databasePasswordOf(url)).toBe('p#s/s%w@rd');
    expect(parsed.hostname).toBe('localhost');
    expect(parsed.pathname).toBe('/custotal');
  });

  it('prefers an explicit DATABASE_URL, which is how an external database is used', () => {
    expect(
      resolveDatabaseUrl({
        DATABASE_URL: 'postgresql://u:p@managed.example.com:5432/prod?sslmode=require',
        POSTGRES_HOST: 'db',
      }),
    ).toBe('postgresql://u:p@managed.example.com:5432/prod?sslmode=require');
  });

  it('ignores a blank DATABASE_URL rather than producing an empty connection string', () => {
    expect(resolveDatabaseUrl({ DATABASE_URL: '   ', POSTGRES_HOST: 'db' })).toBe(
      'postgresql://custotal:custotal@db:5432/custotal',
    );
  });
});

describe('resolveTestDatabaseUrl', () => {
  it('derives a _test database on the same server', () => {
    expect(resolveTestDatabaseUrl({ POSTGRES_HOST: 'db', POSTGRES_DB: 'custotal' })).toBe(
      'postgresql://custotal:custotal@db:5432/custotal_test',
    );
  });

  it('prefers an explicit TEST_DATABASE_URL', () => {
    expect(resolveTestDatabaseUrl({ TEST_DATABASE_URL: 'postgresql://x:y@h:5432/other' })).toBe(
      'postgresql://x:y@h:5432/other',
    );
  });
});

describe('databaseNameOf', () => {
  it('extracts the database name the guards key on', () => {
    expect(databaseNameOf('postgresql://u:p@h:5432/custotal_test')).toBe('custotal_test');
  });

  it('decodes a percent-encoded name', () => {
    expect(databaseNameOf('postgresql://u:p@h:5432/custotal%5Ftest')).toBe('custotal_test');
  });

  it('returns null when no database is named or the URL is unparseable', () => {
    expect(databaseNameOf('postgresql://u:p@h:5432')).toBeNull();
    expect(databaseNameOf('not a url')).toBeNull();
  });
});

describe('databasePasswordOf', () => {
  it('decodes the password', () => {
    expect(databasePasswordOf('postgresql://u:p%40ss@h:5432/d')).toBe('p@ss');
  });

  it('returns null for a URL without a password', () => {
    expect(databasePasswordOf('postgresql://u@h:5432/d')).toBeNull();
  });

  it('returns null for an unparseable URL instead of throwing', () => {
    expect(databasePasswordOf('not a url')).toBeNull();
  });
});

describe('isWeakDatabasePassword', () => {
  it('flags the shipped template passwords', () => {
    expect(isWeakDatabasePassword('postgresql://u:custotal@h:5432/d')).toBe(true);
    expect(isWeakDatabasePassword('postgresql://u:CHANGE_ME@h:5432/d')).toBe(true);
  });

  it('accepts a real secret', () => {
    expect(isWeakDatabasePassword('postgresql://u:Xk9$vLm2-tR@h:5432/d')).toBe(false);
  });
});

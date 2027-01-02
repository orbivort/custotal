// Unit tests for the strict automation write-body validation layer.
// Pure functions: no database, no HTTP. Domain services remain the authority for
// business rules, so these tests pin the shape contract only.
import { describe, expect, it } from 'vitest';
import {
  assertUuidParam,
  isUuid,
  validateAutomationWriteBody,
  validateIdempotencyKey,
} from '../../../src/lib/automation-validation.ts';

const UUID_OK = '9f6b1e22-3a41-4c8d-8a1b-2c3d4e5f6a7b';
const UUID_OTHER = '1c2d3e4f-5a61-4b8c-9d0e-1f2a3b4c5d6e';
const BAD_VERSION = '9f6b1e22-3a41-9c8d-8a1b-2c3d4e5f6a7b';
const BAD_VARIANT = '9f6b1e22-3a41-4c8d-0a1b-2c3d4e5f6a7b';

function expectFieldRejected(run: () => unknown, field: string, message?: string): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected "${field}" to be rejected`).toBeInstanceOf(Object);
  const apiError = caught as {
    status?: number;
    details?: Array<{ field: string; message: string }>;
  };
  expect(apiError.status).toBe(400);
  const fields = (apiError.details ?? []).map((detail) => detail.field);
  expect(fields).toContain(field);
  if (message) {
    const entry = (apiError.details ?? []).find((detail) => detail.field === field);
    expect(entry?.message).toContain(message);
  }
}

function expectValidResult(run: () => unknown): Record<string, unknown> {
  const result = run() as Record<string, unknown>;
  expect(result).toBeInstanceOf(Object);
  return result;
}

describe('isUuid', () => {
  it('accepts uuid v1-v8 with correct variant, case-insensitively', () => {
    expect(isUuid(UUID_OK)).toBe(true);
    expect(isUuid(UUID_OK.toUpperCase())).toBe(true);
    expect(isUuid('6f9619ff-8b86-1d11-b42d-00c04fc964ff')).toBe(true);
  });

  it('rejects wrong versions, wrong variants and malformed strings', () => {
    expect(isUuid(BAD_VERSION)).toBe(false);
    expect(isUuid(BAD_VARIANT)).toBe(false);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid('9f6b1e22-3a41-4c8d-8a1b')).toBe(false);
    expect(isUuid(123)).toBe(false);
    expect(isUuid(null)).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});

describe('validateAutomationWriteBody — common rules', () => {
  it('rejects a non-object body', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('account', [1, 2], { update: false }),
      'body',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('account', 'nope', { update: false }),
      'body',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('account', null, { update: false }),
      'body',
    );
  });

  it('rejects an unknown resource type with a 404', () => {
    const run = () =>
      validateAutomationWriteBody('widgets' as 'account', { name: 'x' }, { update: false });
    let caught: unknown;
    try {
      run();
    } catch (error) {
      caught = error;
    }
    expect((caught as { status?: number }).status).toBe(404);
  });

  it('rejects bodies with more than 64 fields', () => {
    const raw: Record<string, unknown> = {};
    for (let index = 0; index < 65; index += 1) raw[`f${index}`] = index;
    expectFieldRejected(
      () => validateAutomationWriteBody('account', raw, { update: false }),
      'body',
    );
  });

  it('reports every unknown field', () => {
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'account',
          { name: 'Acme', hack: true, extra: 'x' },
          { update: false },
        ),
      'hack',
    );
  });

  it('rejects null values for known fields', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { name: null }, { update: false }),
      'name',
    );
  });

  it('keeps every known valid field and drops unknown ones', () => {
    const clean = expectValidResult(() =>
      validateAutomationWriteBody(
        'account',
        {
          name: 'Acme',
          industry: 'Software',
          website: 'https://acme.example.com',
          phone: '+1-555',
          billingAddress: '1 Main St',
          notes: 'note',
          ownerId: UUID_OK,
        },
        { update: false },
      ),
    );
    expect(clean.name).toBe('Acme');
    expect(clean.ownerId).toBe(UUID_OK);
  });
});

describe('validateAutomationWriteBody — string field bounds', () => {
  it('rejects empty strings and values over the field limit', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { name: '' }, { update: false }),
      'name',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { name: 'x'.repeat(201) }, { update: false }),
      'name',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'account',
          { website: 'https://x.example.com/'.padEnd(2049, 'a') },
          { update: false },
        ),
      'website',
    );
  });

  it('accepts values exactly at the limit', () => {
    const clean = expectValidResult(() =>
      validateAutomationWriteBody('account', { name: 'x'.repeat(200) }, { update: false }),
    );
    expect(clean.name).toHaveLength(200);
  });
});

describe('validateAutomationWriteBody — typed fields', () => {
  it('validates uuid-typed fields', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { ownerId: 'nope' }, { update: false }),
      'ownerId',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { ownerId: BAD_VERSION }, { update: false }),
      'ownerId',
    );
  });

  it('validates integers for valueMinor but allows fractional probability', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('opportunity', { valueMinor: 10.5 }, { update: false }),
      'valueMinor',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('opportunity', { valueMinor: '100' }, { update: false }),
      'valueMinor',
    );
    const clean = expectValidResult(() =>
      validateAutomationWriteBody(
        'opportunity',
        { valueMinor: 12_300, probability: 0.75, updatedAt: '2027-01-02T00:00:00.000Z' },
        { update: true },
      ),
    );
    expect(clean.valueMinor).toBe(12_300);
    expect(clean.probability).toBe(0.75);
  });

  it('validates enums for contact status, task priority/status and interaction type/direction', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('contact', { status: 'bogus' }, { update: false }),
      'status',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('task', { priority: 'urgent' }, { update: false }),
      'priority',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('task', { status: 'archived' }, { update: false }),
      'status',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('interaction', { type: 'sms' }, { update: false }),
      'type',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody('interaction', { direction: 'sideways' }, { update: false }),
      'direction',
    );
  });

  it('validates YYYY-MM-DD dates and ISO date-times', () => {
    const update = true;
    const stamp = { updatedAt: '2027-01-02T00:00:00.000Z' };
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'opportunity',
          { expectedCloseDate: '2027-1-01', ...stamp },
          { update },
        ),
      'expectedCloseDate',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'opportunity',
          { expectedCloseDate: '01/02/2027', ...stamp },
          { update },
        ),
      'expectedCloseDate',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'interaction',
          { dateTime: 'not a date', updatedAt: stamp.updatedAt },
          { update },
        ),
      'dateTime',
    );
    const clean = expectValidResult(() =>
      validateAutomationWriteBody(
        'interaction',
        { dateTime: '2027-01-02T08:30:00.000Z', updatedAt: '2027-01-02T00:00:00.000Z' },
        { update: true },
      ),
    );
    expect(clean.dateTime).toBe('2027-01-02T08:30:00.000Z');
  });

  it('validates booleans', () => {
    expectFieldRejected(
      () =>
        validateAutomationWriteBody('opportunity', { probabilityManual: 'yes' }, { update: false }),
      'probabilityManual',
    );
  });
});

describe('validateAutomationWriteBody — accountLinks', () => {
  it('validates each link and its fields', () => {
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'contact',
          { accountLinks: [{ accountId: 'nope' }] },
          { update: false },
        ),
      'accountLinks[0].accountId',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'contact',
          { accountLinks: [{ accountId: UUID_OK, extra: 1 }] },
          { update: false },
        ),
      'accountLinks[0]',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'contact',
          { accountLinks: [{ accountId: UUID_OK, primary: 'yes' }] },
          { update: false },
        ),
      'accountLinks[0].primary',
    );
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'contact',
          { accountLinks: [{ accountId: UUID_OK, role: 'x'.repeat(101) }] },
          { update: false },
        ),
      'accountLinks[0].role',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('contact', { accountLinks: 'nope' }, { update: false }),
      'accountLinks',
    );
  });

  it('rejects more than 50 links', () => {
    const links = Array.from({ length: 51 }, () => ({ accountId: UUID_OK }));
    expectFieldRejected(
      () => validateAutomationWriteBody('contact', { accountLinks: links }, { update: false }),
      'accountLinks',
    );
  });

  it('accepts up to 50 valid links', () => {
    const links = Array.from({ length: 50 }, (_, index) => ({
      accountId: index === 0 ? UUID_OK : UUID_OTHER,
      primary: index === 0,
    }));
    const clean = expectValidResult(() =>
      validateAutomationWriteBody(
        'contact',
        { accountLinks: links, updatedAt: '2027-01-02T00:00:00.000Z' },
        { update: true },
      ),
    );
    expect(clean.accountLinks).toEqual(links);
  });
});

describe('validateAutomationWriteBody — required fields on create', () => {
  it('requires account name', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('account', {}, { update: false }),
      'name',
    );
  });

  it('requires contact first and last name', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('contact', { firstName: 'Ada' }, { update: false }),
      'lastName',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('contact', { lastName: 'Lovelace' }, { update: false }),
      'firstName',
    );
  });

  it('requires opportunity name and account', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('opportunity', { name: 'Big deal' }, { update: false }),
      'accountId',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('opportunity', { accountId: UUID_OK }, { update: false }),
      'name',
    );
  });

  it('requires task title', () => {
    expectFieldRejected(() => validateAutomationWriteBody('task', {}, { update: false }), 'title');
  });

  it('requires interaction summary and contact', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('interaction', { summary: 'hi' }, { update: false }),
      'contactId',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('interaction', { contactId: UUID_OK }, { update: false }),
      'summary',
    );
  });

  it('does not require create-only fields on update', () => {
    const clean = expectValidResult(() =>
      validateAutomationWriteBody(
        'account',
        { industry: 'Software', updatedAt: '2027-01-02T00:00:00.000Z' },
        { update: true },
      ),
    );
    expect(clean.industry).toBe('Software');
    expect(clean.updatedAt).toBe('2027-01-02T00:00:00.000Z');
  });
});

describe('validateAutomationWriteBody — optimistic concurrency on update', () => {
  it('requires updatedAt on every update', () => {
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { name: 'Acme' }, { update: true }),
      'updatedAt',
    );
  });

  it('rejects a non-parsable updatedAt', () => {
    expectFieldRejected(
      () =>
        validateAutomationWriteBody(
          'account',
          { name: 'Acme', updatedAt: 'tomorrow-ish' },
          { update: true },
        ),
      'updatedAt',
    );
    expectFieldRejected(
      () => validateAutomationWriteBody('account', { updatedAt: 42 }, { update: true }),
      'updatedAt',
    );
  });
});

describe('validateIdempotencyKey', () => {
  it('accepts 8-128 safe characters', () => {
    expect(validateIdempotencyKey('key-0001')).toBe('key-0001');
    expect(validateIdempotencyKey('A.b:c_d'.padEnd(128, '0'))).toHaveLength(128);
  });

  it('rejects short keys, long keys and unsafe characters', () => {
    expectFieldRejected(() => validateIdempotencyKey('short'), 'Idempotency-Key');
    expectFieldRejected(() => validateIdempotencyKey('k'.repeat(129)), 'Idempotency-Key');
    expectFieldRejected(() => validateIdempotencyKey('key with spaces'), 'Idempotency-Key');
    expectFieldRejected(() => validateIdempotencyKey('key;rm'), 'Idempotency-Key');
    expectFieldRejected(() => validateIdempotencyKey(42), 'Idempotency-Key');
  });
});

describe('assertUuidParam', () => {
  it('passes a valid uuid through', () => {
    expect(assertUuidParam(UUID_OK)).toBe(UUID_OK);
    expect(assertUuidParam(UUID_OK, 'webhookId')).toBe(UUID_OK);
  });

  it('throws 404 for anything else', () => {
    let caught: unknown;
    try {
      assertUuidParam('../../etc/passwd');
    } catch (error) {
      caught = error;
    }
    expect((caught as { status?: number }).status).toBe(404);
  });
});

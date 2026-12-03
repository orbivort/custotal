import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_IMPORT_FIELDS,
  CONTACT_IMPORT_FIELDS,
  CONTACT_STATUSES,
  EMAIL_MAX_LENGTH,
  INTERACTION_DIRECTIONS,
  INTERACTION_TYPES,
  STAGE_CLASSIFICATIONS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  isValidEmail,
  optionalString,
  optionalStringOrNull,
} from './validation.ts';

describe('isValidEmail', () => {
  it.each(['a@b.co', 'first.last@example.com', 'user+tag@sub.example.co.uk', 'UPPER@EXAMPLE.COM'])(
    'accepts %s',
    (value) => {
      expect(isValidEmail(value)).toBe(true);
    },
  );

  it('rejects the empty string', () => {
    expect(isValidEmail('')).toBe(false);
  });

  it('rejects a value at the length cap boundary', () => {
    // Domain padded to push the total one past EMAIL_MAX_LENGTH.
    const local = 'a'.repeat(EMAIL_MAX_LENGTH - '@example.com'.length + 1);
    expect(isValidEmail(`${local}@example.com`)).toBe(false);
  });

  it('accepts a value exactly at the length cap', () => {
    const local = 'a'.repeat(EMAIL_MAX_LENGTH - '@example.com'.length);
    const value = `${local}@example.com`;
    expect(value).toHaveLength(EMAIL_MAX_LENGTH);
    expect(isValidEmail(value)).toBe(true);
  });

  it.each([
    ['missing @', 'example.com'],
    ['empty local part', '@example.com'],
    ['two @ signs', 'a@b@example.com'],
    ['single-label domain', 'a@localhost'],
    ['empty domain label', 'a@example..com'],
    ['trailing dot', 'a@example.com.'],
    ['whitespace in local part', 'a b@example.com'],
  ])('rejects %s', (_label, value) => {
    expect(isValidEmail(value)).toBe(false);
  });
});

describe('optionalString', () => {
  it('returns undefined for non-strings', () => {
    expect(optionalString(42)).toBeUndefined();
    expect(optionalString(null)).toBeUndefined();
    expect(optionalString({})).toBeUndefined();
  });

  it('returns undefined for empty and whitespace-only strings', () => {
    expect(optionalString('')).toBeUndefined();
    expect(optionalString('   ')).toBeUndefined();
  });

  it('trims what it keeps', () => {
    expect(optionalString('  Acme Ltd ')).toBe('Acme Ltd');
  });
});

describe('optionalStringOrNull', () => {
  it('maps an absent value to null instead of undefined', () => {
    expect(optionalStringOrNull('   ')).toBeNull();
    expect(optionalStringOrNull(undefined)).toBeNull();
  });

  it('still trims a present value', () => {
    expect(optionalStringOrNull(' x ')).toBe('x');
  });
});

describe('enum tuples', () => {
  // The tuples are the runtime projection of the contract's unions; these
  // assertions pin the values the import wizard and the forms iterate over.
  it('covers the documented contact statuses', () => {
    expect([...CONTACT_STATUSES]).toEqual(['active', 'inactive']);
  });

  it('covers the documented interaction types and directions', () => {
    expect([...INTERACTION_TYPES]).toEqual(['email', 'call', 'meeting', 'note', 'other']);
    expect([...INTERACTION_DIRECTIONS]).toEqual(['inbound', 'outbound']);
  });

  it('covers the documented task priorities and statuses', () => {
    expect([...TASK_PRIORITIES]).toEqual(['high', 'medium', 'low']);
    expect([...TASK_STATUSES]).toEqual(['open', 'completed']);
  });

  it('covers the documented stage classifications', () => {
    expect([...STAGE_CLASSIFICATIONS]).toEqual(['open', 'won', 'lost']);
  });

  it('keeps the import field lists distinct per entity', () => {
    expect([...CONTACT_IMPORT_FIELDS]).toContain('firstName');
    expect([...ACCOUNT_IMPORT_FIELDS]).toContain('name');
    expect([...ACCOUNT_IMPORT_FIELDS]).not.toContain('firstName');
  });
});

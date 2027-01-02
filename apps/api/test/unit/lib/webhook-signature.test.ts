import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  bodyDigest,
  signWebhook,
  verifyWebhookSignature,
} from '../../../src/lib/webhook-signature.ts';

const SECRET = 'signing-secret';
const EVENT = 'evt-123';
const TS = '1700000000';

function expectedSignature(body: string): string {
  const canonical = `v1.${EVENT}.${TS}.${createHash('sha256').update(body).digest('hex')}`;
  return createHmac('sha256', SECRET).update(canonical).digest('base64url');
}

describe('signWebhook / verifyWebhookSignature', () => {
  it('produces a verifiable header', () => {
    const body = '{"id":"evt-123"}';
    const header = signWebhook({ eventId: EVENT, timestamp: TS, body, secret: SECRET });
    expect(header).toBe(`t=${TS},v1=${expectedSignature(body)}`);
    expect(
      verifyWebhookSignature({
        eventId: EVENT,
        timestamp: TS,
        body,
        secret: SECRET,
        signatureHeader: header,
      }),
    ).toBe(true);
  });

  it('binds the signature to the exact body bytes', () => {
    const header = signWebhook({ eventId: EVENT, timestamp: TS, body: '{"a":1}', secret: SECRET });
    expect(
      verifyWebhookSignature({
        eventId: EVENT,
        timestamp: TS,
        body: '{"a":2}',
        secret: SECRET,
        signatureHeader: header,
      }),
    ).toBe(false);
  });

  it('rejects a different event id, timestamp or secret', () => {
    const body = 'payload';
    const header = signWebhook({ eventId: EVENT, timestamp: TS, body, secret: SECRET });
    const base = { timestamp: TS, body, secret: SECRET, signatureHeader: header };
    expect(verifyWebhookSignature({ ...base, eventId: 'evt-other' })).toBe(false);
    expect(verifyWebhookSignature({ ...base, eventId: EVENT, timestamp: '1700000001' })).toBe(
      false,
    );
    expect(verifyWebhookSignature({ ...base, eventId: EVENT, secret: 'other-secret' })).toBe(false);
  });

  it('rejects malformed headers', () => {
    const base = { eventId: EVENT, timestamp: TS, body: 'payload', secret: SECRET };
    expect(verifyWebhookSignature({ ...base, signatureHeader: '' })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signatureHeader: 'garbage' })).toBe(false);
    expect(
      verifyWebhookSignature({
        ...base,
        signatureHeader: `t=wrong,v1=${expectedSignature('payload')}`,
      }),
    ).toBe(false);
  });
});

describe('bodyDigest', () => {
  it('matches the sha256 hex of the body and is covered by the signature', () => {
    expect(bodyDigest('hello')).toBe(createHash('sha256').update('hello').digest('hex'));
    const header = signWebhook({ eventId: EVENT, timestamp: TS, body: 'hello', secret: SECRET });
    expect(header).toBe(`t=${TS},v1=${expectedSignature('hello')}`);
    // The digest is inside the MAC input, so a wrong digest cannot verify.
    expect(
      verifyWebhookSignature({
        eventId: EVENT,
        timestamp: TS,
        body: 'hello',
        secret: SECRET,
        signatureHeader: header,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        eventId: EVENT,
        timestamp: TS,
        body: 'jello',
        secret: SECRET,
        signatureHeader: header,
      }),
    ).toBe(false);
  });
});

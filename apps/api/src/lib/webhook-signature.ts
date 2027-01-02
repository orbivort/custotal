// Canonical webhook signature shared with the documented n8n verification
// snippet. Keep the input construction in one place:
//   "v1." + eventId + "." + timestamp + "." + sha256hex(body)
// The signature is HMAC-SHA256(secret, that string), base64url.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_VERSION = 'v1';

export function bodyDigest(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

export function signingKeyId(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 12);
}

export function signWebhook(input: {
  eventId: string;
  timestamp: string;
  body: Buffer | string;
  secret: string;
}): string {
  const canonical = `${SIGNATURE_VERSION}.${input.eventId}.${input.timestamp}.${bodyDigest(input.body)}`;
  const mac = createHmac('sha256', input.secret).update(canonical).digest('base64url');
  return `t=${input.timestamp},${SIGNATURE_VERSION}=${mac}`;
}

export function verifyWebhookSignature(input: {
  eventId: string;
  timestamp: string;
  body: Buffer | string;
  secret: string;
  signatureHeader: string;
}): boolean {
  const parts = Object.fromEntries(
    input.signatureHeader.split(',').map((part) => {
      const separator = part.indexOf('=');
      return separator === -1 ? [part, ''] : [part.slice(0, separator), part.slice(separator + 1)];
    }),
  );
  if (parts.t !== input.timestamp) return false;
  const supplied = Buffer.from(parts[SIGNATURE_VERSION] ?? '', 'utf8');
  const expected = Buffer.from(
    signWebhook({
      eventId: input.eventId,
      timestamp: input.timestamp,
      body: input.body,
      secret: input.secret,
    }).split(`${SIGNATURE_VERSION}=`)[1] ?? '',
    'utf8',
  );
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

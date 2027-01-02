import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretBox, SecretBoxError } from '../../../src/lib/secret-box.ts';

const KEY = randomBytes(32);
const OLD_KEY = randomBytes(32);

function box(activeKeyId = 'primary'): SecretBox {
  return new SecretBox({
    keys: [
      { id: 'primary', key: KEY },
      { id: 'old', key: OLD_KEY },
    ],
    activeKeyId,
  });
}

describe('SecretBox', () => {
  it('round-trips plaintext with associated data', () => {
    const box1 = box();
    const payload = box1.encrypt('https://n8n.example.com/webhook', 'webhook-1:url');
    expect(box1.decrypt(payload, 'webhook-1:url')).toBe('https://n8n.example.com/webhook');
  });

  it('emits a versioned, key-tagged envelope', () => {
    const payload = box().encrypt('secret', 'aad');
    const parts = payload.split(':');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('v1');
    expect(parts[1]).toBe('primary');
  });

  it('uses a random IV, so identical inputs never produce identical ciphertext', () => {
    const box1 = box();
    expect(box1.encrypt('same', 'aad')).not.toBe(box1.encrypt('same', 'aad'));
  });

  it('fails authentication when the AAD does not match', () => {
    const payload = box().encrypt('value', 'webhook-1:url');
    expect(() => box().decrypt(payload, 'webhook-2:url')).toThrow(SecretBoxError);
  });

  it('rejects tampered ciphertext, tags and structural damage', () => {
    const payload = box().encrypt('value', 'aad');
    const parts = payload.split(':');
    const flip = (part: string): string => {
      const raw = Buffer.from(part, 'base64url');
      raw[0] = raw[0]! ^ 1;
      return raw.toString('base64url');
    };
    expect(() =>
      box().decrypt([parts[0], parts[1], parts[2], flip(parts[3]!), parts[4]!].join(':'), 'aad'),
    ).toThrow(SecretBoxError);
    expect(() =>
      box().decrypt([parts[0], parts[1], parts[2], parts[3]!, flip(parts[4]!)].join(':'), 'aad'),
    ).toThrow(SecretBoxError);
    expect(() => box().decrypt('not-a-valid-envelope', 'aad')).toThrow(SecretBoxError);
    expect(() => box().decrypt('v9:primary:a:b:c', 'aad')).toThrow(SecretBoxError);
    expect(() => box().decrypt('v1:unknown:a:b:c', 'aad')).toThrow(SecretBoxError);
  });

  it('decrypts ciphertext written by an old keyring member', () => {
    const oldBox = box('old');
    const payload = oldBox.encrypt('kept-secret', 'aad');
    expect(box('primary').decrypt(payload, 'aad')).toBe('kept-secret');
  });

  it('rejects invalid keys and unknown active keys', () => {
    expect(
      () => new SecretBox({ keys: [{ id: 'bad id!', key: KEY }], activeKeyId: 'bad id!' }),
    ).toThrow();
    expect(
      () => new SecretBox({ keys: [{ id: 'short', key: randomBytes(16) }], activeKeyId: 'short' }),
    ).toThrow();
    expect(
      () => new SecretBox({ keys: [{ id: 'primary', key: KEY }], activeKeyId: 'missing' }),
    ).toThrow('Secret-box active key is not in the keyring.');
  });
});

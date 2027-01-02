// Authenticated encryption for recoverable integration secrets (webhook URLs and
// signing secrets). A keyring allows old ciphertext to remain readable during
// rotation; new writes always use the active key. The AAD binds a ciphertext to
// its owning record and field so ciphertext substitution fails authentication.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export class SecretBoxError extends Error {
  constructor() {
    super('Unable to decrypt protected value.');
    this.name = 'SecretBoxError';
  }
}

export interface SecretBoxOptions {
  keys: ReadonlyArray<{ id: string; key: Buffer }>;
  activeKeyId: string;
}

export class SecretBox {
  private readonly keys = new Map<string, Buffer>();
  private readonly activeKeyId: string;

  constructor(options: SecretBoxOptions) {
    for (const { id, key } of options.keys) {
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw new Error('Invalid secret-box key id.');
      if (key.length !== 32) throw new Error('Secret-box keys must be 32 bytes.');
      this.keys.set(id, Buffer.from(key));
    }
    if (!this.keys.has(options.activeKeyId)) {
      throw new Error('Secret-box active key is not in the keyring.');
    }
    this.activeKeyId = options.activeKeyId;
  }

  encrypt(plaintext: string, aad: string): string {
    const key = this.keys.get(this.activeKeyId)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      'v1',
      this.activeKeyId,
      iv.toString('base64url'),
      tag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join(':');
  }

  decrypt(payload: string, aad: string): string {
    const parts = payload.split(':');
    if (parts.length !== 5 || parts[0] !== 'v1') throw new SecretBoxError();
    const [, keyId, ivRaw, tagRaw, cipherRaw] = parts;
    const key = keyId ? this.keys.get(keyId) : undefined;
    if (!key) throw new SecretBoxError();
    try {
      const iv = Buffer.from(ivRaw!, 'base64url');
      const tag = Buffer.from(tagRaw!, 'base64url');
      const ciphertext = Buffer.from(cipherRaw!, 'base64url');
      if (iv.length !== 12 || tag.length !== 16) throw new SecretBoxError();
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch (error) {
      if (error instanceof SecretBoxError) throw error;
      throw new SecretBoxError();
    }
  }

  get activeKey(): string {
    return this.activeKeyId;
  }
}

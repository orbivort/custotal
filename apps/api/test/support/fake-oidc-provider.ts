// Minimal local OIDC provider for integration tests. It implements discovery,
// JWKS, and a token endpoint that enforces confidential-client authentication,
// single-use authorization codes, exact redirect URIs, and PKCE S256. Tests
// drive the authorization step directly via `authorizeRedirect`, so no browser
// or real IdP is needed.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createHash,
  createHmac,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

export interface FakeIdentity {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  roles?: string[];
  /** Extra or overriding ID-token claims (for negative tests). */
  claims?: Record<string, unknown>;
  /** Extra or overriding JWT header fields. */
  header?: Record<string, unknown>;
  /** Sign with a different RSA key to simulate a bad signature. */
  signWith?: KeyObject;
}

interface AuthorizationCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string;
  identity: FakeIdentity;
  used: boolean;
  expiresAt: number;
}

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export class FakeOidcProvider {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly expectedRedirectUri: string;
  readonly otherPrivateKey: KeyObject;
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  private readonly kid = 'fake-key-1';
  private readonly codes = new Map<string, AuthorizationCode>();
  private readonly server = createServer((req, res) => {
    void this.handle(req, res);
  });
  private baseUrl = '';
  issuerUrl = '';
  tokenRequestCount = 0;
  idTokens: string[] = [];
  discoveryRequestCount = 0;
  authorizationRequests: URL[] = [];

  constructor(options: { clientId: string; clientSecret: string; redirectUri: string }) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.expectedRedirectUri = options.redirectUri;
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
    this.otherPrivateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${address.port}`;
    this.issuerUrl = `${this.baseUrl}/realms/custotal`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /**
   * Validates the authorization redirect the app produced and issues a
   * single-use code, emulating a user completing sign-in at the provider.
   */
  authorizeRedirect(location: string, identity: FakeIdentity): { code: string; state: string } {
    const url = new URL(location);
    if (url.origin !== this.baseUrl || url.pathname !== '/authorize') {
      throw new Error(`Unexpected authorization URL: ${location}`);
    }
    this.authorizationRequests.push(url);
    const params = url.searchParams;
    const fail = (message: string): never => {
      throw new Error(`Invalid authorization request: ${message}`);
    };
    if (params.get('response_type') !== 'code') fail('response_type');
    if (params.get('client_id') !== this.clientId) fail('client_id');
    if (params.get('redirect_uri') !== this.expectedRedirectUri) fail('redirect_uri');
    const scopes = (params.get('scope') ?? '').split(' ');
    if (!scopes.includes('openid') || !scopes.includes('email')) fail('scope');
    if (params.get('code_challenge_method') !== 'S256') fail('code_challenge_method');
    const challenge = params.get('code_challenge');
    if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) fail('code_challenge');
    const state = params.get('state');
    const nonce = params.get('nonce');
    if (!state || state.length < 32) fail('state');
    if (!nonce || nonce.length < 32) fail('nonce');
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, {
      clientId: this.clientId,
      redirectUri: params.get('redirect_uri') ?? '',
      codeChallenge: challenge ?? '',
      nonce: nonce ?? '',
      identity,
      used: false,
      expiresAt: Date.now() + 120_000,
    });
    return { code, state: state ?? '' };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (
        req.method === 'GET' &&
        (url.pathname.endsWith('/.well-known/openid-configuration') ||
          url.pathname.includes('/.well-known/oauth-authorization-server'))
      ) {
        this.discoveryRequestCount += 1;
        return this.sendJson(res, 200, {
          issuer: this.issuerUrl,
          authorization_endpoint: `${this.baseUrl}/authorize`,
          token_endpoint: `${this.baseUrl}/token`,
          jwks_uri: `${this.baseUrl}/jwks`,
          response_types_supported: ['code'],
          response_modes_supported: ['query'],
          grant_types_supported: ['authorization_code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          scopes_supported: ['openid', 'profile', 'email'],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
          code_challenge_methods_supported: ['S256'],
          claims_supported: [
            'sub',
            'iss',
            'aud',
            'exp',
            'iat',
            'nonce',
            'email',
            'email_verified',
            'resource_access',
          ],
        });
      }
      if (req.method === 'GET' && url.pathname === '/jwks') {
        const jwk = this.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
        return this.sendJson(res, 200, {
          keys: [{ ...jwk, kid: this.kid, alg: 'RS256', use: 'sig' }],
        });
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        return await this.handleToken(req, res);
      }
      this.sendJson(res, 404, { error: 'not_found' });
    } catch {
      if (!res.headersSent) this.sendJson(res, 500, { error: 'server_error' });
    }
  }

  private async handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.tokenRequestCount += 1;
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith('Basic ')) {
      return this.sendJson(res, 401, { error: 'invalid_client' });
    }
    const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    let clientId: string;
    let clientSecret: string;
    try {
      // RFC 6749 section 2.3.1: Basic credentials are form-urlencoded first.
      clientId = separator === -1 ? '' : decodeURIComponent(decoded.slice(0, separator));
      clientSecret = separator === -1 ? '' : decodeURIComponent(decoded.slice(separator + 1));
    } catch {
      return this.sendJson(res, 401, { error: 'invalid_client' });
    }
    if (clientId !== this.clientId || clientSecret !== this.clientSecret) {
      return this.sendJson(res, 401, { error: 'invalid_client' });
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
    const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    if (body.get('grant_type') !== 'authorization_code') {
      return this.sendJson(res, 400, { error: 'unsupported_grant_type' });
    }
    const code = body.get('code') ?? '';
    const stored = this.codes.get(code);
    if (!stored || stored.used || stored.expiresAt <= Date.now()) {
      return this.sendJson(res, 400, { error: 'invalid_grant' });
    }
    // Codes are single use even when a later check fails.
    stored.used = true;
    if (body.get('redirect_uri') !== stored.redirectUri) {
      return this.sendJson(res, 400, { error: 'invalid_grant' });
    }
    const verifier = body.get('code_verifier') ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (challenge !== stored.codeChallenge) {
      return this.sendJson(res, 400, { error: 'invalid_grant' });
    }
    const idToken = this.signIdToken(stored.identity, stored.nonce);
    return this.sendJson(res, 200, {
      access_token: 'fake-access-token-must-not-leak',
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken,
    });
  }

  private signIdToken(identity: FakeIdentity, nonce: string): string {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      iss: this.issuerUrl,
      sub: identity.sub,
      aud: this.clientId,
      azp: this.clientId,
      iat: now,
      exp: now + 300,
      nonce,
      ...(identity.email !== undefined ? { email: identity.email } : {}),
      ...(identity.emailVerified !== undefined ? { email_verified: identity.emailVerified } : {}),
      resource_access: { custotal: { roles: identity.roles ?? [] } },
      ...identity.claims,
    };
    const header: Record<string, unknown> = {
      alg: 'RS256',
      typ: 'JWT',
      kid: this.kid,
      ...identity.header,
    };
    const input = `${base64urlJson(header)}.${base64urlJson(claims)}`;
    let signature = '';
    if (header.alg === 'RS256') {
      const signer = createSign('RSA-SHA256');
      signer.update(input);
      signature = signer.sign(identity.signWith ?? this.privateKey, 'base64url');
    } else if (header.alg === 'HS256') {
      signature = createHmac('sha256', this.clientSecret).update(input).digest('base64url');
    }
    const token = `${input}.${signature}`;
    this.idTokens.push(token);
    return token;
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
      'cache-control': 'no-store',
    });
    res.end(payload);
  }
}

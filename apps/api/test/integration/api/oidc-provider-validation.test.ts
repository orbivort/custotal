// Provider-misbehavior coverage for OIDC SSO. A compliant Keycloak instance
// cannot emit a mismatched nonce, an unsigned/HS256 token, a wrong signature,
// or a malformed role claim, so these negative protocol tests use the local
// fake provider. Real Keycloak happy-path and account-policy flows live in
// oidc.test.ts.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FakeIdentity } from '../../support/fake-oidc-provider.ts';
import { FakeOidcProvider } from '../../support/fake-oidc-provider.ts';

const CLIENT_ID = 'custotal-test';
const CLIENT_SECRET = 'fake-client-secret-value-123456';
const REDIRECT_URI = 'http://127.0.0.1:4000/api/auth/oidc/callback';
const APP_PUBLIC_URL = 'http://localhost:5173';

const provider = new FakeOidcProvider({
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  redirectUri: REDIRECT_URI,
});
await provider.start();

const OIDC_KEYS = [
  'OIDC_ENABLED',
  'OIDC_DISPLAY_NAME',
  'OIDC_ISSUER_URL',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'OIDC_REDIRECT_URI',
  'OIDC_SCOPES',
  'OIDC_ROLE_CLAIM',
  'OIDC_MAP_ADMIN',
  'OIDC_MAP_MANAGER',
  'OIDC_MAP_REP',
  'OIDC_MAP_READONLY',
  'OIDC_ID_TOKEN_ALG',
  'OIDC_SESSION_MAX_HOURS',
] as const;
const previousOidcEnv = new Map(OIDC_KEYS.map((key) => [key, process.env[key]]));
Object.assign(process.env, {
  OIDC_ENABLED: 'true',
  OIDC_DISPLAY_NAME: 'Keycloak',
  OIDC_ISSUER_URL: provider.issuerUrl,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  OIDC_REDIRECT_URI: REDIRECT_URI,
  OIDC_SCOPES: 'openid profile email',
  OIDC_ROLE_CLAIM: 'resource_access.custotal.roles',
  OIDC_MAP_ADMIN: 'kc-admin',
  OIDC_MAP_MANAGER: 'kc-manager',
  OIDC_MAP_REP: 'kc-rep',
  OIDC_MAP_READONLY: 'kc-viewer',
  OIDC_ID_TOKEN_ALG: 'RS256',
  OIDC_SESSION_MAX_HOURS: '2',
});

const request = (await import('supertest')).default;
const { app } = await import('../../support/app.ts');
const { resetDatabase } = await import('../../support/db.ts');
const { prisma } = await import('../../../src/db.ts');

type Agent = ReturnType<typeof request.agent>;
type SupertestResponse = Awaited<ReturnType<Agent['get']>>;

afterAll(async () => {
  await provider.close();
  for (const key of OIDC_KEYS) {
    const previous = previousOidcEnv.get(key);
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

beforeEach(async () => {
  await resetDatabase();
});

function redirectUrl(res: SupertestResponse): URL {
  return new URL(res.headers.location as string);
}

function errorRedirect(res: SupertestResponse): URL {
  const url = redirectUrl(res);
  expect(url.origin).toBe(APP_PUBLIC_URL);
  expect(url.pathname).toBe('/login');
  return url;
}

async function createSsoUser(overrides: { email?: string; role?: string } = {}) {
  const email =
    overrides.email ?? `sso-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  return prisma.user.create({
    data: {
      name: 'SSO User',
      email,
      role: overrides.role ?? 'readonly',
      authMethod: 'sso',
      passwordHash: null,
    },
  });
}

async function startFlow(agent: Agent, returnTo?: string) {
  const path =
    returnTo === undefined
      ? '/api/auth/oidc/login'
      : `/api/auth/oidc/login?returnTo=${encodeURIComponent(returnTo)}`;
  const res = await agent.get(path).expect(302);
  const location = res.headers.location as string;
  const authRequest = provider.authorizationRequests[provider.authorizationRequests.length - 1];
  return { res, location, authRequest };
}

async function completeFlow(agent: Agent, identity: FakeIdentity, returnTo?: string) {
  const started = await startFlow(agent, returnTo);
  const issued = provider.authorizeRedirect(started.location, identity);
  const res = await agent
    .get(
      `/api/auth/oidc/callback?code=${encodeURIComponent(issued.code)}&state=${encodeURIComponent(issued.state)}`,
    )
    .expect(302);
  return { started, issued, res };
}

describe('OIDC provider validation and transaction guards', () => {
  it('rejects invalid state without consuming a live transaction, and blocks replayed or expired transactions', async () => {
    const user = await createSsoUser({ email: 'state@example.com' });
    const agent = request.agent(app);
    const identity: FakeIdentity = {
      sub: 'subject-state',
      email: 'state@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    };
    const started = await startFlow(agent, '/contacts');
    const issued = provider.authorizeRedirect(started.location, identity);
    const wrong = await agent
      .get(`/api/auth/oidc/callback?code=${issued.code}&state=wrong-state`)
      .expect(302);
    expect(errorRedirect(wrong).searchParams.get('sso_error')).toBe('failed');
    expect(await prisma.session.count()).toBe(0);
    // The wrong-state callback left the transaction and cookie intact.
    const ok = await agent
      .get(`/api/auth/oidc/callback?code=${issued.code}&state=${issued.state}`)
      .expect(302);
    expect(redirectUrl(ok).href).toBe(`${APP_PUBLIC_URL}/contacts`);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

    const replay = await agent
      .get(`/api/auth/oidc/callback?code=${issued.code}&state=${issued.state}`)
      .expect(302);
    expect(errorRedirect(replay).searchParams.get('sso_error')).toBe('failed');
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

    const expiredAgent = request.agent(app);
    const expiredStart = await startFlow(expiredAgent, '/');
    const expiredCode = provider.authorizeRedirect(expiredStart.location, identity);
    await prisma.oidcAuthFlow.updateMany({ data: { expiresAt: new Date(Date.now() - 1_000) } });
    const expired = await expiredAgent
      .get(`/api/auth/oidc/callback?code=${expiredCode.code}&state=${expiredCode.state}`)
      .expect(302);
    expect(errorRedirect(expired).searchParams.get('sso_error')).toBe('failed');

    const noCookie = await request(app)
      .get(`/api/auth/oidc/callback?code=anything&state=anything`)
      .expect(302);
    expect(errorRedirect(noCookie).searchParams.get('sso_error')).toBe('failed');
  });

  it.each<[string, Partial<FakeIdentity>]>([
    ['wrong nonce', { claims: { nonce: 'not-the-issued-nonce' } }],
    ['wrong issuer', { claims: { iss: 'https://issuer.evil.example/realms/custotal' } }],
    ['wrong audience', { claims: { aud: 'another-client' } }],
    ['expired token', { claims: { exp: Math.floor(Date.now() / 1000) - 30 } }],
    ['future issued-at', { claims: { iat: Math.floor(Date.now() / 1000) + 300 } }],
    ['unsigned token', { header: { alg: 'none' } }],
    ['symmetric algorithm', { header: { alg: 'HS256' } }],
  ])('rejects a token with %s and creates no session or link', async (_label, override) => {
    const user = await createSsoUser({ email: 'bad-token@example.com' });
    const agent = request.agent(app);
    const identity: FakeIdentity = {
      sub: 'subject-bad-token',
      email: 'bad-token@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
      ...override,
    };
    const { res } = await completeFlow(agent, identity, '/');
    expect(errorRedirect(res).searchParams.get('sso_error')).toBe('failed');
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.externalIdentity.count()).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('readonly');
  });

  it('rejects a token signed by the wrong key', async () => {
    await createSsoUser({ email: 'bad-signature@example.com' });
    const agent = request.agent(app);
    const identity: FakeIdentity = {
      sub: 'subject-bad-signature',
      email: 'bad-signature@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
      signWith: provider.otherPrivateKey,
    };
    // Use the correct state path so the code is exchanged; signature validation
    // is what must fail.
    const started = await startFlow(agent, '/');
    const issued = provider.authorizeRedirect(started.location, identity);
    const res = await agent
      .get(`/api/auth/oidc/callback?code=${issued.code}&state=${issued.state}`)
      .expect(302);
    expect(errorRedirect(res).searchParams.get('sso_error')).toBe('failed');
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.externalIdentity.count()).toBe(0);
  });

  it('maps a provider cancellation and rejects a malformed role claim', async () => {
    const agent = request.agent(app);
    const started = await startFlow(agent, '/contacts');
    const auth = new URL(started.location);
    const state = auth.searchParams.get('state')!;
    const cancelled = await agent
      .get(`/api/auth/oidc/callback?state=${encodeURIComponent(state)}&error=access_denied`)
      .expect(302);
    const cancelledError = errorRedirect(cancelled);
    expect(cancelledError.searchParams.get('sso_error')).toBe('cancelled');
    expect(cancelledError.searchParams.get('returnTo')).toBe('/contacts');
    expect(await prisma.session.count()).toBe(0);

    const user = await createSsoUser({ email: 'malformed@example.com' });
    const secondAgent = request.agent(app);
    const { res } = await completeFlow(secondAgent, {
      sub: 'subject-malformed',
      email: 'malformed@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
      claims: { resource_access: { custotal: { roles: 'not-an-array' } } },
    });
    expect(errorRedirect(res).searchParams.get('sso_error')).toBe('failed');
    expect(await prisma.session.count()).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('readonly');
  });
});

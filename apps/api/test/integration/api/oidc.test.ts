// End-to-end SSO behavior through the real Express app, PostgreSQL session/
// account storage, and a local fake OIDC provider that enforces confidential
// client auth, single-use codes, exact redirect URIs, and PKCE S256.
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
const { createUser, TEST_PASSWORD } = await import('../../factories/user.factory.ts');
const { hashToken, generateToken } = await import('../../../src/lib/tokens.ts');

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

function cookiesOf(res: SupertestResponse): string[] {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

function sessionCookieSet(res: SupertestResponse): string | undefined {
  return cookiesOf(res).find((cookie) => cookie.startsWith('ct_session=') && cookie.length > 12);
}

function redirectUrl(res: SupertestResponse): URL {
  return new URL(res.headers.location as string);
}

function errorRedirect(res: SupertestResponse): URL {
  const url = redirectUrl(res);
  expect(url.origin).toBe(APP_PUBLIC_URL);
  expect(url.pathname).toBe('/login');
  return url;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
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

describe('OIDC single sign-on', () => {
  it('advertises SSO availability and display label on /api/health', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body.sso).toEqual({ enabled: true, displayName: 'Keycloak' });
  });

  it('completes first login by linking a pre-provisioned SSO account, syncs role, rotates sessions, and stores no token', async () => {
    const user = await createSsoUser({ email: 'ada@example.com', role: 'readonly' });
    const agent = request.agent(app);
    const identity: FakeIdentity = {
      sub: 'subject-ada',
      email: ' Ada@Example.COM ',
      emailVerified: true,
      roles: ['kc-rep'],
    };
    const { started, issued, res } = await completeFlow(agent, identity, '/contacts?q=acme#top');

    expect(started.res.headers['cache-control']).toContain('no-store');
    expect(started.res.headers['pragma']).toBe('no-cache');
    expect(started.res.headers['referrer-policy']).toBe('no-referrer');
    const auth = new URL(started.location);
    expect(auth.pathname).toBe('/authorize');
    expect(auth.searchParams.get('response_type')).toBe('code');
    expect(auth.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(auth.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    expect(auth.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(auth.searchParams.get('scope')).toBe('openid profile email');
    expect(auth.searchParams.get('state')?.length).toBeGreaterThanOrEqual(32);
    expect(auth.searchParams.get('nonce')?.length).toBeGreaterThanOrEqual(32);

    expect(redirectUrl(res).href).toBe(`${APP_PUBLIC_URL}/contacts?q=acme#top`);
    const sessionCookie = sessionCookieSet(res);
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('Path=/');

    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user).toEqual({
      id: user.id,
      name: 'SSO User',
      email: 'ada@example.com',
      role: 'rep',
      authMethod: 'sso',
      mustChangePassword: false,
    });

    const link = await prisma.externalIdentity.findUnique({
      where: { issuer_subject: { issuer: provider.issuerUrl, subject: 'subject-ada' } },
    });
    expect(link?.userId).toBe(user.id);
    const storedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(storedUser.role).toBe('rep');
    expect(storedUser.passwordHash).toBeNull();

    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
    const absoluteMs = sessions[0]!.absoluteExpiresAt!.getTime() - Date.now();
    expect(absoluteMs).toBeGreaterThan(1.9 * 3_600_000);
    expect(absoluteMs).toBeLessThanOrEqual(2 * 3_600_000 + 5_000);
    expect(sessions[0]!.expiresAt.getTime()).toBeLessThanOrEqual(
      sessions[0]!.absoluteExpiresAt!.getTime(),
    );

    const audits = await prisma.auditEvent.findMany({ orderBy: { timestamp: 'asc' } });
    expect(audits.some((event) => event.action === 'update' && event.entity === 'user')).toBe(true);
    const login = audits.find((event) => event.action === 'login');
    expect(login?.entityId).toBe(user.id);
    const loginAfter = asRecord(login?.after);
    expect(loginAfter).toMatchObject({
      id: user.id,
      role: 'rep',
      authMethod: 'sso',
      method: 'oidc',
    });

    const idToken = provider.idTokens[provider.idTokens.length - 1]!;
    const persisted = JSON.stringify({ audits, sessions, link, storedUser });
    expect(persisted).not.toContain('fake-access-token-must-not-leak');
    expect(persisted).not.toContain(idToken);
    expect(persisted).not.toContain(issued.code);
    expect(JSON.stringify(me.body)).not.toContain(idToken);
    expect(JSON.stringify(res.body)).not.toContain(idToken);
  });

  it('resolves a linked identity by issuer+subject on later logins, ignores email changes, and rotates the browser session', async () => {
    const user = await createSsoUser({ email: 'grace@example.com', role: 'readonly' });
    const agent = request.agent(app);
    const identity: FakeIdentity = {
      sub: 'subject-grace',
      email: 'grace@example.com',
      emailVerified: true,
      roles: ['kc-viewer'],
    };
    const first = await completeFlow(agent, identity, '/');
    expect(redirectUrl(first.res).href).toBe(`${APP_PUBLIC_URL}/`);
    const oldSession = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });

    const secondIdentity: FakeIdentity = {
      ...identity,
      email: 'new-address@example.com',
      roles: ['kc-manager'],
    };
    const second = await completeFlow(agent, secondIdentity, '/');
    expect(redirectUrl(second.res).href).toBe(`${APP_PUBLIC_URL}/`);

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.email).toBe('grace@example.com');
    expect(stored.role).toBe('manager');
    const links = await prisma.externalIdentity.findMany({ where: { userId: user.id } });
    expect(links).toHaveLength(1);
    expect(links[0]!.subject).toBe('subject-grace');
    expect(links[0]!.lastLoginAt.getTime()).toBeGreaterThanOrEqual(links[0]!.linkedAt.getTime());

    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.id).not.toBe(oldSession.id);
    const audits = await prisma.auditEvent.findMany({
      where: { action: 'update', entity: 'user' },
    });
    expect(audits).toHaveLength(1);
    expect(asRecord(audits[0]!.before)).toMatchObject({ role: 'readonly' });
    expect(asRecord(audits[0]!.after)).toMatchObject({ role: 'manager' });
  });

  it('denies unknown accounts without creating anything (no just-in-time provisioning)', async () => {
    const agent = request.agent(app);
    const { res } = await completeFlow(
      agent,
      {
        sub: 'unknown-subject',
        email: 'stranger@example.com',
        emailVerified: true,
        roles: ['kc-admin'],
      },
      '/contacts',
    );
    const error = errorRedirect(res);
    expect(error.searchParams.get('sso_error')).toBe('not_authorized');
    expect(error.searchParams.get('returnTo')).toBe('/contacts');
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.externalIdentity.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
    const failures = await prisma.auditEvent.findMany({
      where: { action: 'login_failed', entity: 'auth' },
    });
    expect(failures).toHaveLength(1);
    expect(asRecord(failures[0]!.after)).toEqual({
      method: 'oidc',
      reason: 'account_not_provisioned',
    });
  });

  it('never links a local account by email', async () => {
    const local = await createUser({ email: 'local@example.com', role: 'admin' });
    const agent = request.agent(app);
    const { res } = await completeFlow(agent, {
      sub: 'subject-local',
      email: 'local@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    });
    expect(errorRedirect(res).searchParams.get('sso_error')).toBe('not_authorized');
    expect(await prisma.externalIdentity.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: local.id } });
    expect(stored.authMethod).toBe('local');
    expect(stored.passwordHash).not.toBeNull();
    const failures = await prisma.auditEvent.findMany({ where: { action: 'login_failed' } });
    expect(asRecord(failures[0]!.after)).toMatchObject({ reason: 'local_account' });
  });

  it('requires a verified email for the first link', async () => {
    const user = await createSsoUser({ email: 'unverified@example.com' });
    const agent = request.agent(app);
    const { res } = await completeFlow(agent, {
      sub: 'subject-unverified',
      email: 'unverified@example.com',
      emailVerified: false,
      roles: ['kc-rep'],
    });
    expect(errorRedirect(res).searchParams.get('sso_error')).toBe('not_authorized');
    expect(await prisma.externalIdentity.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.role).toBe('readonly');
  });

  it('denies an unmapped role and revokes existing sessions for a linked account', async () => {
    const user = await createSsoUser({ email: 'unmapped@example.com' });
    const agent = request.agent(app);
    const identity: FakeIdentity = {
      sub: 'subject-unmapped',
      email: 'unmapped@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    };
    await completeFlow(agent, identity, '/');
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

    const secondAgent = request.agent(app);
    const { res } = await completeFlow(secondAgent, { ...identity, roles: ['unrelated-role'] });
    expect(errorRedirect(res).searchParams.get('sso_error')).toBe('not_authorized');
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.role).toBe('rep');
    const failures = await prisma.auditEvent.findMany({
      where: { action: 'login_failed', entity: 'auth' },
    });
    expect(asRecord(failures.at(-1)!.after)).toMatchObject({ reason: 'role_unmapped' });
  });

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

  it('ignores unsafe return targets and redirects only to the app origin', async () => {
    await createSsoUser({ email: 'redirect@example.com' });
    for (const unsafe of [
      'https://evil.example/',
      '//evil.example/',
      '/%2f%2fevil.example',
      '/login?x=1',
    ]) {
      const agent = request.agent(app);
      const { res } = await completeFlow(
        agent,
        {
          sub: 'subject-redirect',
          email: 'redirect@example.com',
          emailVerified: true,
          roles: ['kc-rep'],
        },
        unsafe,
      );
      expect(redirectUrl(res).href).toBe(`${APP_PUBLIC_URL}/`);
    }
  });

  it('caps sliding sessions at the absolute expiry and clears an expired session cookie', async () => {
    const user = await createSsoUser({ email: 'session@example.com' });
    const agent = request.agent(app);
    await completeFlow(agent, {
      sub: 'subject-session',
      email: 'session@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    });
    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
    const now = Date.now();
    await prisma.session.update({
      where: { id: session.id },
      data: {
        lastActiveAt: new Date(now - 2 * 60_000),
        expiresAt: new Date(now + 8 * 3_600_000),
        absoluteExpiresAt: new Date(now + 30_000),
      },
    });
    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user.authMethod).toBe('sso');
    const refreshed = await prisma.session.findUniqueOrThrow({ where: { id: session.id } });
    expect(refreshed.expiresAt.getTime()).toBeLessThanOrEqual(now + 31_000);
    const cookie = sessionCookieSet(me);
    expect(cookie).toBeDefined();
    const maxAge = /Max-Age=(\d+)/i.exec(cookie ?? '');
    expect(maxAge).not.toBeNull();
    expect(Number(maxAge?.[1])).toBeLessThanOrEqual(35);

    await prisma.session.update({
      where: { id: session.id },
      data: { absoluteExpiresAt: new Date(now - 1_000) },
    });
    const expired = await agent.get('/api/auth/me').expect(401);
    expect(cookiesOf(expired).some((value) => /^ct_session=;/i.test(value))).toBe(true);
  });

  it('logout invalidates only the local session', async () => {
    const user = await createSsoUser({ email: 'logout@example.com' });
    const agent = request.agent(app);
    await completeFlow(agent, {
      sub: 'subject-logout',
      email: 'logout@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    });
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
    const res = await agent.post('/api/auth/logout').expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers.location).toBeUndefined();
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    await agent.get('/api/auth/me').expect(401);
  });

  it('refuses local login, reset links, and password changes for SSO accounts', async () => {
    const user = await createSsoUser({ email: 'no-password@example.com' });
    const agent = request.agent(app);
    await completeFlow(agent, {
      sub: 'subject-no-password',
      email: 'no-password@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    });

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'no-password@example.com', password: 'anything-at-all' })
      .expect(401);
    expect(login.body.error.code).toBe('invalid_credentials');
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

    await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'no-password@example.com' })
      .expect(202);
    expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);

    const rawToken = generateToken();
    await prisma.passwordResetToken.create({
      data: {
        tokenHash: hashToken(rawToken),
        purpose: 'reset',
        userId: user.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const reset = await request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token: rawToken, password: 'a-new-password' })
      .expect(400);
    expect(reset.body.error.code).toBe('invalid_token');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash,
    ).toBeNull();

    const change = await agent
      .post('/api/auth/change-password')
      .send({ currentPassword: 'anything', newPassword: 'a-new-password' })
      .expect(400);
    expect(change.body.error.code).toBe('password_disabled');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash,
    ).toBeNull();
  });

  it('admin creates SSO accounts, locks linked roles, converts local accounts, and deletion prevents re-entry', async () => {
    const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
    const adminAgent = request.agent(app);
    await adminAgent
      .post('/api/auth/login')
      .send({ email: admin.email, password: TEST_PASSWORD })
      .expect(200);

    const created = await adminAgent
      .post('/api/admin/users')
      .send({ name: 'New SSO', email: 'new-sso@example.com', role: 'manager', authMethod: 'sso' })
      .expect(201);
    expect(created.body.user).toMatchObject({
      name: 'New SSO',
      email: 'new-sso@example.com',
      role: 'manager',
      authMethod: 'sso',
      ssoLinked: false,
    });
    expect(created.body.inviteSent).toBe(false);
    expect(created.body.tempPassword).toBeUndefined();
    const createdRow = await prisma.user.findUniqueOrThrow({
      where: { email: 'new-sso@example.com' },
    });
    expect(createdRow.passwordHash).toBeNull();

    const pendingPatch = await adminAgent
      .patch(`/api/admin/users/${createdRow.id}`)
      .send({ role: 'rep' })
      .expect(200);
    expect(pendingPatch.body).toMatchObject({ role: 'rep', ssoLinked: false });

    const ssoAgent = request.agent(app);
    await completeFlow(ssoAgent, {
      sub: 'subject-new-sso',
      email: 'new-sso@example.com',
      emailVerified: true,
      roles: ['kc-manager'],
    });
    const linkedPatch = await adminAgent
      .patch(`/api/admin/users/${createdRow.id}`)
      .send({ role: 'admin' })
      .expect(400);
    expect(linkedPatch.body.error.details).toContainEqual({
      field: 'role',
      message: 'Role is managed by the identity provider.',
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: createdRow.id } })).role).toBe(
      'manager',
    );
    const listed = await adminAgent.get('/api/admin/users').expect(200);
    expect(
      (listed.body.items as Array<{ id: string; ssoLinked: boolean }>).find(
        (item) => item.id === createdRow.id,
      )?.ssoLinked,
    ).toBe(true);

    const local = await createUser({ email: 'convert-me@example.com', role: 'rep' });
    const localAgent = request.agent(app);
    await localAgent
      .post('/api/auth/login')
      .send({ email: local.email, password: TEST_PASSWORD })
      .expect(200);
    await prisma.passwordResetToken.create({
      data: {
        tokenHash: hashToken(generateToken()),
        purpose: 'reset',
        userId: local.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const selfConvert = await adminAgent
      .post(`/api/admin/users/${admin.id}/convert-to-sso`)
      .send({})
      .expect(400);
    expect(selfConvert.body.error.code).toBe('forbidden');

    const converted = await adminAgent
      .post(`/api/admin/users/${local.id}/convert-to-sso`)
      .send({})
      .expect(200);
    expect(converted.body).toMatchObject({
      id: local.id,
      authMethod: 'sso',
      role: 'rep',
      ssoLinked: false,
    });
    const convertedRow = await prisma.user.findUniqueOrThrow({ where: { id: local.id } });
    expect(convertedRow.authMethod).toBe('sso');
    expect(convertedRow.passwordHash).toBeNull();
    expect(await prisma.session.count({ where: { userId: local.id } })).toBe(0);
    expect(await prisma.passwordResetToken.count({ where: { userId: local.id } })).toBe(0);
    await localAgent.get('/api/auth/me').expect(401);
    const conversionAudit = await prisma.auditEvent.findFirst({
      where: { action: 'update', entity: 'user', entityId: local.id },
      orderBy: { timestamp: 'desc' },
    });
    expect(asRecord(conversionAudit?.before)).toMatchObject({ authMethod: 'local' });
    expect(asRecord(conversionAudit?.after)).toMatchObject({ authMethod: 'sso' });

    const linked = await prisma.externalIdentity.findFirstOrThrow({
      where: { userId: createdRow.id },
    });
    expect(linked.subject).toBe('subject-new-sso');
    const remove = await adminAgent.delete(`/api/admin/users/${createdRow.id}`).expect(200);
    expect(remove.body).toEqual({ ok: true });
    expect(await prisma.externalIdentity.count({ where: { userId: createdRow.id } })).toBe(0);

    const reentry = request.agent(app);
    const denied = await completeFlow(reentry, {
      sub: 'subject-new-sso',
      email: 'new-sso@example.com',
      emailVerified: true,
      roles: ['kc-manager'],
    });
    expect(errorRedirect(denied.res).searchParams.get('sso_error')).toBe('not_authorized');

    await adminAgent
      .post('/api/admin/users')
      .send({ name: 'New SSO Again', email: 'new-sso@example.com', role: 'rep', authMethod: 'sso' })
      .expect(201);
    const again = request.agent(app);
    const relinked = await completeFlow(again, {
      sub: 'subject-new-sso',
      email: 'new-sso@example.com',
      emailVerified: true,
      roles: ['kc-rep'],
    });
    expect(redirectUrl(relinked.res).href).toBe(`${APP_PUBLIC_URL}/`);
    const newUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'new-sso@example.com' },
    });
    expect(
      (await prisma.externalIdentity.findFirstOrThrow({ where: { userId: newUser.id } })).subject,
    ).toBe('subject-new-sso');
  });
});

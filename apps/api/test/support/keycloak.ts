// Disposable real Keycloak for OIDC integration tests.
//
// Starts the pinned Keycloak image on a random loopback port with a generated
// realm/client secret, admin password, and per-user passwords. The browser
// sign-in flow is driven with plain HTTP requests, so the tests exercise the
// real authorization endpoint, PKCE, login form, token endpoint, JWKS, and
// Keycloak's ID-token role mapper without a browser or committed credentials.
//
// Keycloak needs a few seconds to boot and pulls its image on first use, so the
// test suite starts one container per test file and stops it in afterAll.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { repoRoot } from './env.ts';

export const KEYCLOAK_TEST_IMAGE = 'quay.io/keycloak/keycloak:26.8.2';
export const KEYCLOAK_REALM = 'custotal';
export const KEYCLOAK_CLIENT_ID = 'custotal';
export const KEYCLOAK_REDIRECT_URI = 'http://127.0.0.1:4000/api/auth/oidc/callback';
export const KEYCLOAK_ROLES = [
  'kc-admin',
  'kc-manager',
  'kc-rep',
  'kc-viewer',
  'unrelated-role',
] as const;

const KEYCLOAK_ROLE_CLAIM = 'resource_access.custotal.roles';
const STARTUP_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface KeycloakTestUser {
  id: string;
  username: string;
  email: string;
  password: string;
}

export interface KeycloakCallback {
  callbackUrl: URL;
  code: string;
  state: string;
}

function buildRealm(clientSecret: string): Record<string, unknown> {
  return {
    realm: KEYCLOAK_REALM,
    enabled: true,
    // Loopback-only test container; there is no TLS in front of it.
    sslRequired: 'none',
    loginWithEmailAllowed: true,
    duplicateEmailsAllowed: false,
    registrationAllowed: false,
    resetPasswordAllowed: false,
    editUsernameAllowed: false,
    clients: [
      {
        clientId: KEYCLOAK_CLIENT_ID,
        name: 'Custotal integration tests',
        enabled: true,
        protocol: 'openid-connect',
        publicClient: false,
        clientAuthenticatorType: 'client-secret',
        secret: clientSecret,
        standardFlowEnabled: true,
        implicitFlowEnabled: false,
        directAccessGrantsEnabled: false,
        serviceAccountsEnabled: false,
        redirectUris: [KEYCLOAK_REDIRECT_URI],
        webOrigins: [],
        attributes: {
          'pkce.code.challenge.method': 'S256',
        },
        protocolMappers: [
          {
            name: 'custotal client roles',
            protocol: 'openid-connect',
            protocolMapper: 'oidc-usermodel-client-role-mapper',
            consentRequired: false,
            config: {
              'usermodel.clientRoleMapping.clientId': KEYCLOAK_CLIENT_ID,
              'claim.name': KEYCLOAK_ROLE_CLAIM,
              'jsonType.label': 'String',
              multivalued: 'true',
              'id.token.claim': 'true',
              'access.token.claim': 'false',
              'userinfo.token.claim': 'false',
            },
          },
        ],
      },
    ],
    roles: {
      realm: [],
      client: {
        [KEYCLOAK_CLIENT_ID]: KEYCLOAK_ROLES.map((name) => ({ name })),
      },
    },
    users: [],
  };
}

function runDocker(args: string[], options: { timeout?: number } = {}) {
  return spawnSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeout ?? REQUEST_TIMEOUT_MS,
  });
}

function assertDockerAvailable(): void {
  const result = runDocker(['version', '--format', '{{.Server.Version}}']);
  if (result.error || result.status !== 0) {
    throw new Error(
      'Docker is required to run the Keycloak OIDC integration tests, but the Docker CLI or daemon is unavailable.',
    );
  }
}

async function freeLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local port.');
  return address.port;
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&#39;', "'");
}

function loginFormAction(html: string): string {
  const form = /<form[^>]*id="kc-form-login"[^>]*>/is.exec(html)?.[0];
  if (!form) throw new Error('Keycloak login page did not contain the expected form.');
  const action = /action="([^"]+)"/i.exec(form)?.[1];
  if (!action) throw new Error('Keycloak login form did not expose an action URL.');
  return decodeHtmlAttribute(action);
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(jar: Map<string, string>, response: Response): void {
  const headers =
    typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of headers) {
    const [pair, ...attributes] = raw.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const maxAge = attributes
      .map((attribute) => attribute.trim())
      .find((attribute) => /^max-age=/i.test(attribute));
    if (maxAge && Number(maxAge.slice('max-age='.length)) <= 0) jar.delete(name);
    else jar.set(name, value);
  }
}

async function browserFetch(
  jar: Map<string, string>,
  url: URL | string,
  init: { method?: string; headers?: Record<string, string>; body?: URLSearchParams } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  const cookies = cookieHeader(jar);
  if (cookies) headers.cookie = cookies;
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    headers,
    body: init.body,
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  storeCookies(jar, response);
  return response;
}

export class KeycloakTestProvider {
  readonly adminUsername = 'custotal-test-admin';
  baseUrl = '';
  issuerUrl = '';
  clientSecret = '';
  private readonly adminPassword = randomBytes(24).toString('base64url');
  private readonly clientSecretValue = randomBytes(32).toString('base64url');
  private containerName = '';
  private importDir = '';
  private adminAccessToken: string | undefined;
  private adminAccessTokenExpiresAt = 0;
  private clientUuidCache: string | undefined;
  private clientRolesCache: Map<string, { id: string; name: string }> | undefined;

  async start(): Promise<void> {
    assertDockerAvailable();
    const port = await freeLoopbackPort();
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.issuerUrl = `${this.baseUrl}/realms/${KEYCLOAK_REALM}`;
    this.clientSecret = this.clientSecretValue;
    this.containerName = `custotal-keycloak-test-${process.pid}-${randomBytes(4).toString('hex')}`;

    const tempRoot = join(repoRoot, 'temp');
    mkdirSync(tempRoot, { recursive: true });
    this.importDir = mkdtempSync(join(tempRoot, 'keycloak-test-'));
    const realmFile = join(this.importDir, `${KEYCLOAK_REALM}-realm.json`);
    writeFileSync(realmFile, JSON.stringify(buildRealm(this.clientSecretValue), null, 2));
    // The Keycloak image runs as a non-root user; make the mounted realm
    // readable while keeping it scoped to the ephemeral test directory.
    chmodSync(this.importDir, 0o755);
    chmodSync(realmFile, 0o644);

    const run = runDocker(
      [
        'run',
        '--rm',
        '-d',
        '--name',
        this.containerName,
        '--label',
        'custotal.test=keycloak',
        '-p',
        `127.0.0.1:${port}:8080`,
        '-e',
        `KC_BOOTSTRAP_ADMIN_USERNAME=${this.adminUsername}`,
        '-e',
        `KC_BOOTSTRAP_ADMIN_PASSWORD=${this.adminPassword}`,
        '-e',
        `KC_HOSTNAME=${this.baseUrl}`,
        '-e',
        'KC_HTTP_ENABLED=true',
        '-v',
        `${this.importDir}:/opt/keycloak/data/import:ro`,
        KEYCLOAK_TEST_IMAGE,
        'start-dev',
        '--import-realm',
      ],
      { timeout: STARTUP_TIMEOUT_MS },
    );
    if (run.error || run.status !== 0) {
      await this.close();
      throw new Error(
        `Failed to start the Keycloak test container: ${
          run.error?.message ?? (run.stderr || 'docker run failed').trim()
        }`,
      );
    }

    try {
      await this.waitForDiscovery();
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.containerName) {
      runDocker(['stop', '-t', '5', this.containerName], { timeout: 20_000 });
      runDocker(['rm', '-f', this.containerName], { timeout: 20_000 });
      this.containerName = '';
    }
    if (this.importDir) {
      rmSync(this.importDir, { recursive: true, force: true });
      this.importDir = '';
    }
  }

  private async waitForDiscovery(): Promise<void> {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    let lastCheckedContainer = 0;
    while (Date.now() < deadline) {
      const now = Date.now();
      if (now - lastCheckedContainer >= 2_000) {
        lastCheckedContainer = now;
        const inspect = runDocker(['inspect', '-f', '{{.State.Running}}', this.containerName], {
          timeout: 5_000,
        });
        if (inspect.error || inspect.status !== 0 || inspect.stdout.trim() !== 'true') {
          throw new Error(
            `The Keycloak test container exited before becoming ready:\n${this.containerLogs()}`,
          );
        }
      }
      try {
        const response = await fetch(`${this.issuerUrl}/.well-known/openid-configuration`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.ok) {
          const metadata = (await response.json()) as { issuer?: unknown };
          if (metadata.issuer === this.issuerUrl) return;
        }
      } catch {
        // Still starting (or not yet listening); keep polling until the deadline.
      }
      await delay(500);
    }
    throw new Error(
      `Keycloak did not become ready within ${STARTUP_TIMEOUT_MS / 1000}s:\n${this.containerLogs()}`,
    );
  }

  private containerLogs(): string {
    const logs = runDocker(['logs', '--tail', '40', this.containerName], { timeout: 10_000 });
    const output = `${logs.stdout ?? ''}${logs.stderr ?? ''}`.trim();
    return output || 'no container logs available';
  }

  /** Provisions a Keycloak user with a generated password and client roles. */
  async createUser(options: {
    email: string;
    username?: string;
    emailVerified?: boolean;
    roles?: readonly string[];
    firstName?: string;
    lastName?: string;
    password?: string;
  }): Promise<KeycloakTestUser> {
    const username = options.username ?? options.email;
    const password = options.password ?? randomBytes(24).toString('base64url');
    const roles = options.roles ?? ['kc-rep'];
    const response = await this.adminRequest('/users', {
      method: 'POST',
      body: {
        username,
        email: options.email,
        firstName: options.firstName ?? 'Test',
        lastName: options.lastName ?? 'User',
        enabled: true,
        emailVerified: options.emailVerified ?? true,
        credentials: [{ type: 'password', value: password, temporary: false }],
        requiredActions: [],
      },
    });
    if (response.status !== 201) {
      throw new Error(`Keycloak refused to create user (${await responseSnippet(response)}).`);
    }
    const location = response.headers.get('location');
    const id = location?.split('/').filter(Boolean).at(-1);
    if (!id) {
      throw new Error('Keycloak did not return the created user id.');
    }
    await this.setRoles(id, roles);
    return { id, username, email: options.email, password };
  }

  /** Replaces the user's client-role mappings. */
  async setRoles(userId: string, roles: readonly string[]): Promise<void> {
    const allRoles = await this.clientRoles();
    const clientUuid = await this.clientUuid();
    const desired = roles.map((role) => {
      const representation = allRoles.get(role);
      if (!representation) throw new Error(`Unknown Keycloak test role: ${role}`);
      return { id: representation.id, name: representation.name };
    });

    const basePath = `/users/${encodeURIComponent(userId)}/role-mappings/clients/${clientUuid}`;
    const current = await this.adminRequest(basePath);
    if (current.status !== 200) {
      throw new Error(`Could not read Keycloak role mappings (${await responseSnippet(current)}).`);
    }
    const currentRoles = (await current.json()) as Array<{ id: string; name: string }>;
    if (currentRoles.length > 0) {
      const removed = await this.adminRequest(basePath, {
        method: 'DELETE',
        body: currentRoles.map((role) => ({ id: role.id, name: role.name })),
      });
      if (removed.status !== 204) {
        throw new Error(`Keycloak refused to remove roles (${await responseSnippet(removed)}).`);
      }
    }
    if (desired.length > 0) {
      const assigned = await this.adminRequest(basePath, { method: 'POST', body: desired });
      if (assigned.status !== 204) {
        throw new Error(`Keycloak refused to assign roles (${await responseSnippet(assigned)}).`);
      }
    }
  }

  /** Changes the token email while keeping the login username stable. */
  async updateEmail(userId: string, email: string): Promise<void> {
    const path = `/users/${encodeURIComponent(userId)}`;
    const current = await this.adminRequest(path);
    if (current.status !== 200) {
      throw new Error(`Could not read Keycloak user (${await responseSnippet(current)}).`);
    }
    const representation = (await current.json()) as Record<string, unknown>;
    const updated = await this.adminRequest(path, {
      method: 'PUT',
      body: { ...representation, email },
    });
    if (updated.status !== 204) {
      throw new Error(
        `Keycloak refused to update the user email (${await responseSnippet(updated)}).`,
      );
    }
  }

  /**
   * Drives the real Keycloak login form with the given credentials and returns
   * the authorization code callback URL without following it into the app.
   */
  async authorize(
    authorizationUrl: string,
    user: Pick<KeycloakTestUser, 'username' | 'password'>,
  ): Promise<KeycloakCallback> {
    const authUrl = new URL(authorizationUrl);
    const expectedAuthorizationPath = `/realms/${KEYCLOAK_REALM}/protocol/openid-connect/auth`;
    if (authUrl.origin !== this.baseUrl || authUrl.pathname !== expectedAuthorizationPath) {
      throw new Error(`Unexpected Keycloak authorization URL: ${authorizationUrl}`);
    }
    const expectedState = authUrl.searchParams.get('state');
    if (!expectedState) throw new Error('Authorization URL is missing state.');

    const jar = new Map<string, string>();
    let response = await browserFetch(jar, authUrl);
    if (response.status === 200) {
      const html = await response.text();
      const action = new URL(loginFormAction(html), authUrl);
      if (action.origin !== this.baseUrl) {
        throw new Error('Keycloak login form posted to an unexpected origin.');
      }
      response = await browserFetch(jar, action, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          username: user.username,
          password: user.password,
          credentialId: '',
        }),
      });
    }

    const expectedRedirect = new URL(KEYCLOAK_REDIRECT_URI);
    for (let step = 0; step < 5; step += 1) {
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get('location');
      if (!location) break;
      const next = new URL(location, this.baseUrl);
      if (next.origin === this.baseUrl) {
        if (!next.pathname.startsWith(`/realms/${KEYCLOAK_REALM}/`)) {
          throw new Error('Keycloak redirected to an unexpected path.');
        }
        response = await browserFetch(jar, next);
        continue;
      }
      if (next.origin !== expectedRedirect.origin || next.pathname !== expectedRedirect.pathname) {
        throw new Error('Keycloak redirected to an unexpected callback URL.');
      }
      const error = next.searchParams.get('error');
      if (error) throw new Error(`Keycloak returned an authorization error: ${error}`);
      const code = next.searchParams.get('code');
      const state = next.searchParams.get('state');
      if (!code || !state || state !== expectedState) {
        throw new Error('Keycloak callback is missing a valid code or matching state.');
      }
      return { callbackUrl: next, code, state };
    }
    throw new Error(`Keycloak login did not reach the callback (status ${response.status}).`);
  }

  private async adminRequest(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<Response> {
    const request = async (): Promise<Response> => {
      const token = await this.adminToken();
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      let body: string | undefined;
      if (init.body !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(init.body);
      }
      return fetch(`${this.baseUrl}/admin/realms/${KEYCLOAK_REALM}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    };

    let response = await request();
    if (response.status === 401) {
      this.adminAccessToken = undefined;
      response = await request();
    }
    return response;
  }

  private async adminToken(): Promise<string> {
    if (this.adminAccessToken && Date.now() < this.adminAccessTokenExpiresAt) {
      return this.adminAccessToken;
    }
    const response = await fetch(`${this.baseUrl}/realms/master/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: 'admin-cli',
        username: this.adminUsername,
        password: this.adminPassword,
        grant_type: 'password',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Keycloak admin authentication failed (${response.status}).`);
    }
    const payload = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof payload.access_token !== 'string') {
      throw new Error('Keycloak admin authentication returned no access token.');
    }
    const lifetimeSeconds = typeof payload.expires_in === 'number' ? payload.expires_in : 60;
    this.adminAccessToken = payload.access_token;
    this.adminAccessTokenExpiresAt = Date.now() + Math.max(1, lifetimeSeconds - 5) * 1_000;
    return this.adminAccessToken;
  }

  private async clientUuid(): Promise<string> {
    if (this.clientUuidCache) return this.clientUuidCache;
    const response = await this.adminRequest(
      `/clients?clientId=${encodeURIComponent(KEYCLOAK_CLIENT_ID)}`,
    );
    if (response.status !== 200) {
      throw new Error(`Could not read Keycloak client (${await responseSnippet(response)}).`);
    }
    const clients = (await response.json()) as Array<{ id?: unknown; clientId?: unknown }>;
    const client = clients.find((entry) => entry.clientId === KEYCLOAK_CLIENT_ID);
    if (!client || typeof client.id !== 'string') {
      throw new Error('Keycloak test client was not found.');
    }
    this.clientUuidCache = client.id;
    return client.id;
  }

  private async clientRoles(): Promise<Map<string, { id: string; name: string }>> {
    if (this.clientRolesCache) return this.clientRolesCache;
    const clientUuid = await this.clientUuid();
    const response = await this.adminRequest(`/clients/${clientUuid}/roles`);
    if (response.status !== 200) {
      throw new Error(`Could not read Keycloak client roles (${await responseSnippet(response)}).`);
    }
    const roles = (await response.json()) as Array<{ id?: unknown; name?: unknown }>;
    const map = new Map<string, { id: string; name: string }>();
    for (const role of roles) {
      if (typeof role.id === 'string' && typeof role.name === 'string') {
        map.set(role.name, { id: role.id, name: role.name });
      }
    }
    this.clientRolesCache = map;
    return map;
  }
}

async function responseSnippet(response: Response): Promise<string> {
  // Only the status and a short, single-line diagnostic are surfaced.
  try {
    const body = await response.text();
    return `${response.status} ${body.replace(/\s+/g, ' ').slice(0, 120)}`;
  } catch {
    return String(response.status);
  }
}

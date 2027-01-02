// Keycloak-compatible OIDC relying-party operations. Everything that touches a
// token lives here; callers receive only the identity facts needed for login.
// Raw protocol errors are never re-exposed because they can contain provider
// text or token material.
import * as client from 'openid-client';
import type { OidcEnabledConfig } from '../config.ts';
import { env } from '../config.ts';
import { readRoleClaim } from '../lib/oidc.ts';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_STATE_LENGTH = 512;
const MAX_CODE_LENGTH = 2048;

export type OidcFailure =
  'unavailable' | 'cancelled' | 'invalid_response' | 'invalid_token' | 'invalid_claims';

export class OidcFlowError extends Error {
  readonly code: OidcFailure;

  constructor(code: OidcFailure, message: string) {
    super(message);
    this.name = 'OidcFlowError';
    this.code = code;
  }
}

export interface OidcAuthorizationRequest {
  url: URL;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface ValidatedOidcIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  roles: readonly string[];
}

const configurationCache = new Map<string, Promise<client.Configuration>>();

/** Test hook; the process-wide configuration is otherwise cached per issuer. */
export function resetOidcConfigurationCache(): void {
  configurationCache.clear();
}

function allowLoopbackHttp(config: OidcEnabledConfig): boolean {
  return env.nodeEnv === 'development' || env.nodeEnv === 'test'
    ? config.issuerUrl.protocol === 'http:'
    : false;
}

function assertSameOriginEndpoint(
  config: OidcEnabledConfig,
  raw: string | undefined,
  name: string,
): URL {
  if (!raw) throw new Error(`Provider metadata is missing ${name}.`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Provider metadata has an invalid ${name}.`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`Provider metadata has an unsafe ${name}.`);
  }
  if (url.origin !== config.issuerUrl.origin) {
    throw new Error(`${name} is not on the configured issuer origin.`);
  }
  if (url.protocol !== 'https:' && !allowLoopbackHttp(config)) {
    throw new Error(`${name} must use HTTPS.`);
  }
  return url;
}

function validateServerMetadata(config: OidcEnabledConfig, metadata: client.Configuration): void {
  const server = metadata.serverMetadata();
  if (server.issuer !== config.issuerUrl.href) {
    throw new Error('Provider issuer does not match the configured issuer.');
  }
  assertSameOriginEndpoint(config, server.authorization_endpoint, 'authorization_endpoint');
  assertSameOriginEndpoint(config, server.token_endpoint, 'token_endpoint');
  assertSameOriginEndpoint(config, server.jwks_uri, 'jwks_uri');

  if (server.token_endpoint_auth_methods_supported?.includes('client_secret_basic') === false) {
    throw new Error('Provider does not advertise client_secret_basic.');
  }
  if (!server.response_types_supported?.includes('code')) {
    throw new Error('Provider does not advertise the authorization code response type.');
  }
  if (
    server.grant_types_supported &&
    !server.grant_types_supported.includes('authorization_code')
  ) {
    throw new Error('Provider does not advertise the authorization_code grant.');
  }
  if (!server.code_challenge_methods_supported?.includes('S256')) {
    throw new Error('Provider does not advertise PKCE S256.');
  }
  if (!server.id_token_signing_alg_values_supported?.includes(config.idTokenAlg)) {
    throw new Error('Provider does not advertise the configured ID-token signing algorithm.');
  }
}

function assertFetchTarget(config: OidcEnabledConfig, raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('OIDC transport received an invalid URL.');
  }
  if (url.origin !== config.issuerUrl.origin) {
    throw new Error('OIDC transport refused a cross-origin endpoint.');
  }
  if (url.protocol !== 'https:' && !allowLoopbackHttp(config)) {
    throw new Error('OIDC transport refused a non-HTTPS endpoint.');
  }
  if (url.username || url.password) {
    throw new Error('OIDC transport refused URL credentials.');
  }
}

async function readBoundedBody(response: Response): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error('OIDC response exceeded the size limit.');
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error('OIDC response exceeded the size limit.');
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function makeSafeFetch(config: OidcEnabledConfig): client.CustomFetch {
  return async (url, options) => {
    assertFetchTarget(config, url);
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const response = await fetch(url, {
      method: options.method,
      headers: options.headers,
      body: (options.body ?? null) as RequestInit['body'],
      redirect: 'manual',
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error('OIDC endpoint attempted a redirect.');
    }
    const body = await readBoundedBody(response);
    const headers = new Headers(response.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    headers.delete('transfer-encoding');
    return new Response(body.byteLength > 0 ? body : null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

async function discover(config: OidcEnabledConfig): Promise<client.Configuration> {
  const key = `${config.issuerUrl.href}\n${config.clientId}\n${config.idTokenAlg}`;
  const cached = configurationCache.get(key);
  if (cached) return cached;
  const pending = (async () => {
    const options: client.DiscoveryRequestOptions = {
      [client.customFetch]: makeSafeFetch(config),
      timeout: REQUEST_TIMEOUT_MS / 1000,
    };
    if (allowLoopbackHttp(config)) options.execute = [client.allowInsecureRequests];
    const configuration = await client.discovery(
      config.issuerUrl,
      config.clientId,
      {
        id_token_signed_response_alg: config.idTokenAlg,
        token_endpoint_auth_method: 'client_secret_basic',
        response_types: ['code'],
      },
      client.ClientSecretBasic(config.clientSecret),
      options,
    );
    validateServerMetadata(config, configuration);
    // openid-client validates claims/alg/time by default but only verifies the
    // JWT signature when non-repudiation checks are explicitly enabled.
    client.enableNonRepudiationChecks(configuration);
    return configuration;
  })();
  configurationCache.set(key, pending);
  try {
    return await pending;
  } catch {
    configurationCache.delete(key);
    throw new OidcFlowError('unavailable', 'The identity provider is unavailable.');
  }
}

/** Builds the redirect URL and the one-time values the caller must bind to a browser. */
export async function beginOidcLogin(config: OidcEnabledConfig): Promise<OidcAuthorizationRequest> {
  let configuration: client.Configuration;
  try {
    configuration = await discover(config);
  } catch (error) {
    if (error instanceof OidcFlowError) throw error;
    throw new OidcFlowError('unavailable', 'The identity provider is unavailable.');
  }
  try {
    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: config.redirectUri.href,
      scope: config.scopes.join(' '),
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return { url, state, nonce, codeVerifier };
  } catch {
    throw new OidcFlowError('unavailable', 'The identity provider is unavailable.');
  }
}

function singleParameter(query: URLSearchParams, name: string, maxLength: number): string | null {
  const values = query.getAll(name);
  if (values.length === 0) return null;
  if (values.length > 1) {
    throw new OidcFlowError('invalid_response', 'The authorization response is invalid.');
  }
  const value = values[0] ?? '';
  if (!value || value.length > maxLength) {
    throw new OidcFlowError('invalid_response', 'The authorization response is invalid.');
  }
  return value;
}

function assertSuccessfulResponse(query: URLSearchParams): void {
  if (query.has('error')) {
    const code = query.get('error');
    throw new OidcFlowError(
      code === 'access_denied' ? 'cancelled' : 'invalid_response',
      'The authorization response did not complete.',
    );
  }
  // This client only accepts the authorization code response. Presence of
  // tokens in the front channel is never valid for it.
  if (query.has('id_token') || query.has('access_token') || query.has('token')) {
    throw new OidcFlowError(
      'invalid_response',
      'The authorization response used an unsupported mode.',
    );
  }
}

function idTokenClaims(
  tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers,
): Record<string, unknown> {
  const claims = tokens.claims();
  if (!claims || typeof claims !== 'object') {
    throw new OidcFlowError('invalid_token', 'The identity provider returned no usable identity.');
  }
  return claims as unknown as Record<string, unknown>;
}

function readIdentity(
  config: OidcEnabledConfig,
  claims: Record<string, unknown>,
): ValidatedOidcIdentity {
  const subject = claims.sub;
  if (
    typeof subject !== 'string' ||
    subject.length === 0 ||
    subject.length > 255 ||
    /\p{Cc}/u.test(subject)
  ) {
    throw new OidcFlowError('invalid_claims', 'The identity subject is invalid.');
  }
  if (claims.iss !== config.issuerUrl.href) {
    throw new OidcFlowError('invalid_token', 'The identity issuer is invalid.');
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const issuedAt = claims.iat;
  if (
    typeof issuedAt !== 'number' ||
    !Number.isFinite(issuedAt) ||
    issuedAt > nowSeconds + 60 ||
    issuedAt < nowSeconds - 300
  ) {
    throw new OidcFlowError(
      'invalid_token',
      'The identity token is outside the accepted time window.',
    );
  }
  const notBefore = claims.nbf;
  if (
    typeof notBefore === 'number' &&
    (!Number.isFinite(notBefore) || notBefore > nowSeconds + 60)
  ) {
    throw new OidcFlowError('invalid_token', 'The identity token is not valid yet.');
  }
  let email: string | null = null;
  if (typeof claims.email === 'string') {
    const normalized = claims.email.trim().toLowerCase();
    if (normalized.length > 0 && normalized.length <= 320 && !/\p{Cc}/u.test(normalized)) {
      email = normalized;
    }
  }
  const roles = readRoleClaim(claims, config.roleClaim);
  if (roles === null) {
    throw new OidcFlowError('invalid_claims', 'The role claim is malformed.');
  }
  return {
    issuer: config.issuerUrl.href,
    subject,
    email,
    emailVerified: claims.email_verified === true,
    roles,
  };
}

/**
 * Validates the authorization response and ID token. The caller has already
 * bound the browser to the expected state/nonce/PKCE verifier.
 */
export async function completeOidcLogin(
  config: OidcEnabledConfig,
  query: URLSearchParams,
  expected: { nonce: string; codeVerifier: string },
): Promise<ValidatedOidcIdentity> {
  assertSuccessfulResponse(query);
  const state = singleParameter(query, 'state', MAX_STATE_LENGTH);
  const code = singleParameter(query, 'code', MAX_CODE_LENGTH);
  if (!state || !code) {
    throw new OidcFlowError('invalid_response', 'The authorization response is incomplete.');
  }

  let configuration: client.Configuration;
  try {
    configuration = await discover(config);
  } catch (error) {
    if (error instanceof OidcFlowError) throw error;
    throw new OidcFlowError('unavailable', 'The identity provider is unavailable.');
  }

  const currentUrl = new URL(config.redirectUri);
  currentUrl.search = query.toString();
  let tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers;
  try {
    tokens = await client.authorizationCodeGrant(configuration, currentUrl, {
      expectedState: state,
      expectedNonce: expected.nonce,
      pkceCodeVerifier: expected.codeVerifier,
      idTokenExpected: true,
    });
  } catch {
    throw new OidcFlowError(
      'invalid_response',
      'The authorization response could not be validated.',
    );
  }
  try {
    return readIdentity(config, idTokenClaims(tokens));
  } catch (error) {
    if (error instanceof OidcFlowError) throw error;
    throw new OidcFlowError('invalid_token', 'The identity token could not be validated.');
  }
}

// Machine-to-machine authentication: hashed OAuth client secrets, short-lived
// opaque bearer tokens, and the scoped principal used by the automation router.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config.ts';
import { prisma } from '../db.ts';
import { generateToken, hashToken } from '../lib/tokens.ts';
import {
  isAutomationScope,
  parseAutomationScopes,
  type AutomationAccessMode,
  type AutomationScope,
} from '@custotal/contracts/automation';
import { policyUserFor, type AutomationPrincipal } from '../lib/automation-principal.ts';

export const ACCESS_TOKEN_PREFIX = 'cta_';

export class OAuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'OAuthError';
    this.status = status;
    this.code = code;
  }
}

export function generateClientId(): string {
  return `ctc_${randomBytes(12).toString('base64url')}`;
}

export function generateClientSecret(): string {
  return `cts_${generateToken()}`;
}

export function generateAccessToken(): string {
  return `${ACCESS_TOKEN_PREFIX}${generateToken()}`;
}

export function generateSigningSecret(): string {
  return `whsec_${generateToken()}`;
}

function equalStrings(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function activeScopes(scopes: readonly string[]): AutomationScope[] {
  return Array.from(new Set(scopes.filter(isAutomationScope)));
}

interface AuthenticatedClient {
  id: string;
  clientId: string;
  name: string;
  ownerId: string;
  ownerName: string;
  accessMode: string;
  scopes: string[];
}

async function authenticateClient(
  clientId: string,
  clientSecret: string,
): Promise<AuthenticatedClient | null> {
  if (!clientId || !clientSecret || clientId.length > 200 || clientSecret.length > 500) return null;
  const secret = await prisma.automationClientSecret.findUnique({
    where: { secretHash: hashToken(clientSecret) },
    include: {
      client: {
        include: { owner: { select: { id: true, name: true } } },
      },
    },
  });
  if (!secret) return null;
  if (secret.revokedAt || (secret.expiresAt && secret.expiresAt.getTime() <= Date.now())) {
    return null;
  }
  const client = secret.client;
  if (client.status !== 'active') return null;
  if (!equalStrings(client.clientId, clientId)) return null;
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name,
    ownerId: client.ownerId,
    ownerName: client.owner.name,
    accessMode: client.accessMode,
    scopes: client.scopes,
  };
}

export interface IssuedAccessToken {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  scope: string;
}

export async function issueAccessToken(input: {
  clientId: string;
  clientSecret: string;
  scope?: string;
}): Promise<IssuedAccessToken> {
  const client = await authenticateClient(input.clientId, input.clientSecret);
  if (!client) throw new OAuthError(401, 'invalid_client');

  const approved = activeScopes(client.scopes);
  let requested: AutomationScope[] | null = null;
  if (input.scope !== undefined && input.scope.trim() !== '') {
    const split = input.scope.trim().split(/\s+/);
    for (const value of split) {
      if (!isAutomationScope(value) || !approved.includes(value)) {
        throw new OAuthError(400, 'invalid_scope');
      }
    }
    requested = parseAutomationScopes(split);
    if (!requested) throw new OAuthError(400, 'invalid_scope');
  }
  const scopes = requested ?? approved;
  if (scopes.length === 0) throw new OAuthError(400, 'invalid_scope');

  const accessToken = generateAccessToken();
  const expiresIn = env.automation.tokenTtlSeconds;
  await prisma.automationAccessToken.create({
    data: {
      tokenHash: hashToken(accessToken),
      clientId: client.id,
      scopes,
      expiresAt: new Date(Date.now() + expiresIn * 1000),
    },
  });
  return {
    accessToken,
    tokenType: 'Bearer',
    expiresIn,
    scope: scopes.join(' '),
  };
}

export async function authenticateAutomationBearer(
  rawToken: string,
): Promise<AutomationPrincipal | null> {
  if (!rawToken.startsWith(ACCESS_TOKEN_PREFIX) || rawToken.length > 500) return null;
  const token = await prisma.automationAccessToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: {
      client: {
        include: { owner: { select: { id: true, name: true } } },
      },
    },
  });
  if (!token) return null;
  if (token.expiresAt.getTime() <= Date.now()) return null;
  const client = token.client;
  if (client.status !== 'active' || !client.owner) return null;

  const current = activeScopes(client.scopes);
  const scopes = activeScopes(token.scopes).filter((scope) => current.includes(scope));
  if (scopes.length === 0) return null;

  const now = new Date();
  if (!token.lastUsedAt || now.getTime() - token.lastUsedAt.getTime() > 60_000) {
    await prisma.automationAccessToken.updateMany({
      where: { id: token.id },
      data: { lastUsedAt: now },
    });
  }

  const base = {
    ownerId: client.ownerId,
    ownerName: client.owner.name,
    accessMode: client.accessMode as AutomationAccessMode,
  };
  return {
    tokenId: token.id,
    clientId: client.id,
    publicClientId: client.clientId,
    clientName: client.name,
    ownerId: client.ownerId,
    ownerName: client.owner.name,
    accessMode: base.accessMode,
    scopes,
    policyUser: policyUserFor(base),
  };
}

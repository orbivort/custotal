// Authentication service: login/logout, session management, purpose-scoped
// password set/reset tokens (invite | reset, delivered by email), password
// change with global revocation, and temporary-credential expiry.
import bcrypt from 'bcryptjs';
import { prisma } from '../db.ts';
import { env, type OidcEnabledConfig } from '../config.ts';
import { logger } from '../logger.ts';
import { recordAudit } from '../lib/audit.ts';
import { errors, type FieldError } from '../lib/errors.ts';
import { hashToken, generateToken } from '../lib/tokens.ts';
import { mapOidcRoles } from '../lib/oidc.ts';
import { isValidEmail } from '../lib/validation.ts';
import { toUser } from '../serializers.ts';
import type { User } from '@custotal/contracts/domain';
import type { Prisma } from '../generated/prisma/client.ts';
import type { ValidatedOidcIdentity } from './oidc-service.ts';
import { sendPasswordReset } from './mailer.ts';

const BCRYPT_ROUNDS = 10;

export async function findUserByEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  return prisma.user.findUnique({ where: { email: normalized } });
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export interface LoginResult {
  user: User;
  /** Raw one-time session token; the caller sets it as the session cookie. */
  sessionToken: string;
}

type LoginFailureReason = 'invalid_email' | 'invalid_credentials' | 'expired_credential';

/**
 * Records a refused sign-in. The actor has no id — that is the point of the
 * event — so the attempted address is snapshotted on `actorEmail` and the
 * reason on `after`. Never includes the submitted password.
 */
async function recordLoginFailure(
  attemptedEmail: string,
  reason: LoginFailureReason,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await recordAudit(tx, {
      action: 'login_failed',
      entity: 'auth',
      actor: attemptedEmail ? { email: attemptedEmail } : null,
      after: { reason },
    });
  });
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const attempted = email.trim().toLowerCase();
  if (!isValidEmail(email.trim())) {
    await recordLoginFailure(attempted, 'invalid_email');
    throw errors.invalidCredentials();
  }
  const user = await findUserByEmail(email);
  if (
    !user ||
    user.authMethod !== 'local' ||
    !user.passwordHash ||
    !(await verifyPassword(password, user.passwordHash))
  ) {
    await recordLoginFailure(attempted, 'invalid_credentials');
    throw errors.invalidCredentials();
  }
  try {
    assertTempCredentialUsable(user);
  } catch (error) {
    await recordLoginFailure(attempted, 'expired_credential');
    throw error;
  }
  // The session row and its `login` event commit together: a session that exists
  // without a record of who opened it would be the wrong kind of trail.
  const sessionToken = await prisma.$transaction(async (tx) => {
    const token = generateToken();
    await tx.session.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + env.sessionTtlHours * 3_600_000),
      },
    });
    await recordAudit(tx, {
      action: 'login',
      entity: 'auth',
      entityId: user.id,
      actor: { id: user.id, name: user.name, email: user.email },
      after: toUser(user),
    });
    return token;
  });
  return { user: toUser(user), sessionToken };
}

/**
 * A user holding a temporary credential (invite email undeliverable) must
 * rotate it within `tempPasswordTtlDays`; afterwards only the reset flow works.
 */
function assertTempCredentialUsable(user: {
  mustChangePassword: boolean;
  passwordChangedAt: Date;
}): void {
  if (!user.mustChangePassword) return;
  const ageMs = Date.now() - user.passwordChangedAt.getTime();
  if (ageMs > env.tempPasswordTtlDays * 86_400_000) {
    throw errors.badRequest(
      'expired_credential',
      'This temporary password has expired. Use "Forgot password?" to receive a reset link.',
    );
  }
}

export async function logout(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  const session = await prisma.session.findUnique({ where: { id: sessionId } });
  // Signing out is best-effort and must never fail the browser: a vanished
  // session is already the desired end state.
  await prisma
    .$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { id: sessionId } });
      if (session) {
        // The actor comes from the request context (the session was loaded before
        // this call); the session row supplies the user id for the record.
        await recordAudit(tx, {
          action: 'logout',
          entity: 'auth',
          entityId: session.userId,
        });
      }
    })
    .catch(() => undefined);
}

export type TokenPurpose = 'invite' | 'reset';

/** Builds the frontend link for a one-time set-password token. */
export function authLinkUrl(purpose: TokenPurpose, token: string): string {
  const path = purpose === 'invite' ? '/invite/accept' : '/reset-password';
  return `${env.appPublicUrl}${path}?token=${encodeURIComponent(token)}`;
}

/** FR-CC-01 password reset: issue a purpose-scoped token and email the link. */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await findUserByEmail(email);
  // Always succeed to avoid account enumeration. SSO accounts have no local
  // password to reset and must never receive a link that could create one.
  if (!user || user.authMethod !== 'local') return;
  const token = generateToken();
  await prisma.$transaction(async (tx) => {
    // Revoke outstanding tokens for this user.
    await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
    await tx.passwordResetToken.create({
      data: {
        tokenHash: hashToken(token),
        purpose: 'reset',
        userId: user.id,
        expiresAt: new Date(Date.now() + env.resetTokenTtlMinutes * 60_000),
      },
    });
    // The endpoint is anonymous ("Forgot password?"), so there is no actor to
    // attribute: the event records that a reset was requested *for* this user.
    await recordAudit(tx, {
      action: 'password_reset_request',
      entity: 'user',
      entityId: user.id,
      actor: null,
    });
  });
  logger.info({ userId: user.id, action: 'password_reset.requested' }, 'Password reset requested');
  // The mailer logs the link itself only when SMTP is unconfigured; with SMTP
  // configured the link is never written to logs.
  await sendPasswordReset(user.email, user.name, authLinkUrl('reset', token));
}

export async function resetPassword(
  token: string,
  newPassword: string,
  expectedPurpose: TokenPurpose = 'reset',
): Promise<void> {
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { authMethod: true } } },
  });
  // Purpose scoping: an invite link cannot confirm a reset and vice versa.
  if (
    !record ||
    record.user.authMethod !== 'local' ||
    record.usedAt ||
    record.purpose !== expectedPurpose ||
    record.expiresAt.getTime() < Date.now()
  ) {
    throw errors.badRequest('invalid_token', 'This password reset link is invalid or has expired.');
  }
  if (newPassword.length < 8) {
    throw errors.validation([
      { field: 'password', message: 'Password must be at least 8 characters.' },
    ]);
  }
  const passwordHash = await hashPassword(newPassword);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: now } });
    const updated = await tx.user.update({
      where: { id: record.userId },
      data: { passwordHash, passwordChangedAt: now, mustChangePassword: false },
    });
    // FR-CC-09: a password change revokes every existing session.
    await tx.session.deleteMany({ where: { userId: record.userId } });
    // Both flows are anonymous (the token is the credential), so the actor is
    // null and the affected user is the entity.
    await recordAudit(tx, {
      action: expectedPurpose === 'invite' ? 'invite_accept' : 'password_reset',
      entity: 'user',
      entityId: record.userId,
      actor: null,
      after: toUser(updated),
    });
  });
  logger.info(
    { userId: record.userId, action: `password_${expectedPurpose}.confirmed` },
    expectedPurpose === 'invite' ? 'Invitation accepted' : 'Password reset completed',
  );
}

/** Accept an invitation: consume the invite token and set the first password. */
export async function acceptInvite(token: string, newPassword: string): Promise<void> {
  await resetPassword(token, newPassword, 'invite');
}

/** Change the password for an authenticated user; revokes all sessions (FR-CC-09). */
export async function changePassword(
  user: User,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  if (row.authMethod !== 'local' || !row.passwordHash) {
    throw errors.badRequest(
      'password_disabled',
      'Password changes are not available for SSO accounts.',
    );
  }
  if (!(await verifyPassword(currentPassword, row.passwordHash))) {
    throw errors.validation([
      { field: 'currentPassword', message: 'Your current password is incorrect.' },
    ]);
  }
  if (newPassword.length < 8) {
    throw errors.validation([
      { field: 'newPassword', message: 'Password must be at least 8 characters.' },
    ]);
  }
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false },
    });
    await tx.session.deleteMany({ where: { userId: user.id } });
    // Actor comes from the request context: this is the one password event made
    // by an authenticated user about their own account.
    await recordAudit(tx, {
      action: 'password_change',
      entity: 'user',
      entityId: user.id,
      after: toUser(updated),
    });
  });
  logger.info({ userId: user.id, action: 'password.changed' }, 'Password changed');
}

export function validateNewPassword(
  details: FieldError[],
  password: unknown,
  field = 'password',
): boolean {
  if (typeof password !== 'string' || password.length < 8) {
    details.push({ field, message: 'Password must be at least 8 characters.' });
    return false;
  }
  return true;
}

const OIDC_FLOW_TTL_MS = 10 * 60 * 1000;

export interface OidcFlowInput {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

/** Stores the one-time browser flow and returns the raw cookie token (never stored). */
export async function createOidcAuthFlow(input: OidcFlowInput): Promise<string> {
  const token = generateToken();
  await prisma.oidcAuthFlow.create({
    data: {
      tokenHash: hashToken(token),
      stateHash: hashToken(input.state),
      nonce: input.nonce,
      codeVerifier: input.codeVerifier,
      returnTo: input.returnTo,
      expiresAt: new Date(Date.now() + OIDC_FLOW_TTL_MS),
    },
  });
  return token;
}

export const OIDC_FLOW_COOKIE_MAX_AGE_MS = OIDC_FLOW_TTL_MS;

export interface OidcFlowTransaction {
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

/**
 * Atomically consumes a browser-bound flow. State is compared to the stored
 * digest before any code exchange; a failed attempt never consumes another
 * browser's flow because the lookup is also bound to its cookie.
 */
export async function consumeOidcAuthFlow(
  token: string,
  state: string,
): Promise<OidcFlowTransaction | null> {
  if (!token || token.length > 512 || !state || state.length > 512) return null;
  const now = new Date();
  const flow = await prisma.oidcAuthFlow.findUnique({ where: { tokenHash: hashToken(token) } });
  if (
    !flow ||
    flow.consumedAt !== null ||
    flow.expiresAt.getTime() <= now.getTime() ||
    flow.stateHash !== hashToken(state)
  ) {
    return null;
  }
  const claimed = await prisma.oidcAuthFlow.updateMany({
    where: {
      id: flow.id,
      consumedAt: null,
      expiresAt: { gt: now },
      stateHash: flow.stateHash,
    },
    data: { consumedAt: now },
  });
  if (claimed.count !== 1) return null;
  return { nonce: flow.nonce, codeVerifier: flow.codeVerifier, returnTo: flow.returnTo };
}

export type SsoLoginDenialReason =
  | 'account_not_provisioned'
  | 'email_unverified'
  | 'local_account'
  | 'identity_conflict'
  | 'role_unmapped'
  | 'account_unavailable';

export class SsoLoginError extends Error {
  readonly reason: SsoLoginDenialReason;

  constructor(reason: SsoLoginDenialReason) {
    super('SSO login was not allowed.');
    this.name = 'SsoLoginError';
    this.reason = reason;
  }
}

export interface SsoLoginResult {
  user: User;
  sessionToken: string;
  cookieMaxAgeMs: number;
}

type SsoLoginOutcome =
  ({ ok: true } & SsoLoginResult) | { ok: false; reason: SsoLoginDenialReason };

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

async function recordSsoDenial(
  tx: Prisma.TransactionClient,
  reason: SsoLoginDenialReason,
  userId?: string,
): Promise<void> {
  await recordAudit(tx, {
    action: 'login_failed',
    entity: 'auth',
    entityId: userId ?? null,
    actor: null,
    after: { method: 'oidc', reason },
  });
}

/**
 * Resolves a validated OIDC identity to an existing SSO account, links a
 * pre-provisioned unlinked account by verified email once, synchronizes its
 * role, and issues a fresh session. There is deliberately no account creation.
 */
export async function loginWithOidc(
  identity: ValidatedOidcIdentity,
  config: OidcEnabledConfig,
  priorSessionId?: string,
): Promise<SsoLoginResult> {
  const now = new Date();
  let outcome: SsoLoginOutcome;
  try {
    outcome = await prisma.$transaction(async (tx) => {
      const link = await tx.externalIdentity.findUnique({
        where: { issuer_subject: { issuer: identity.issuer, subject: identity.subject } },
        include: { user: true },
      });
      let user = link?.user ?? null;
      let linking = false;

      if (!user) {
        if (!identity.emailVerified || !identity.email || !isValidEmail(identity.email)) {
          await recordSsoDenial(tx, 'email_unverified');
          return { ok: false, reason: 'email_unverified' };
        }
        const candidate = await tx.user.findUnique({
          where: { email: identity.email },
          include: { externalIdentity: true },
        });
        if (!candidate) {
          await recordSsoDenial(tx, 'account_not_provisioned');
          return { ok: false, reason: 'account_not_provisioned' };
        }
        if (candidate.authMethod !== 'sso') {
          await recordSsoDenial(tx, 'local_account', candidate.id);
          return { ok: false, reason: 'local_account' };
        }
        if (candidate.externalIdentity) {
          await recordSsoDenial(tx, 'identity_conflict', candidate.id);
          return { ok: false, reason: 'identity_conflict' };
        }
        user = candidate;
        linking = true;
      }

      if (user.authMethod !== 'sso' || user.passwordHash !== null) {
        if (link) await tx.session.deleteMany({ where: { userId: user.id } });
        await recordSsoDenial(tx, 'account_unavailable', user.id);
        return { ok: false, reason: 'account_unavailable' };
      }

      const role = mapOidcRoles(identity.roles, config.roleMap);
      if (!role) {
        if (link) await tx.session.deleteMany({ where: { userId: user.id } });
        await recordSsoDenial(tx, 'role_unmapped', user.id);
        return { ok: false, reason: 'role_unmapped' };
      }

      let current = user;
      if (linking) {
        await tx.externalIdentity.create({
          data: {
            issuer: identity.issuer,
            subject: identity.subject,
            userId: user.id,
          },
        });
      } else if (link) {
        await tx.externalIdentity.update({
          where: { id: link.id },
          data: { lastLoginAt: now },
        });
      }

      if (current.role !== role) {
        const before = toUser(current);
        current = await tx.user.update({ where: { id: current.id }, data: { role } });
        await recordAudit(tx, {
          action: 'update',
          entity: 'user',
          entityId: current.id,
          actor: { id: current.id, name: current.name, email: current.email },
          before,
          after: toUser(current),
        });
      }

      if (priorSessionId) {
        await tx.session.deleteMany({ where: { id: priorSessionId } });
      }
      const sessionToken = generateToken();
      const idleExpiresAt = now.getTime() + env.sessionTtlHours * 3_600_000;
      const absoluteExpiresAt = now.getTime() + config.sessionMaxHours * 3_600_000;
      const effectiveExpiry = Math.min(idleExpiresAt, absoluteExpiresAt);
      await tx.session.create({
        data: {
          tokenHash: hashToken(sessionToken),
          userId: current.id,
          expiresAt: new Date(effectiveExpiry),
          absoluteExpiresAt: new Date(absoluteExpiresAt),
        },
      });
      await recordAudit(tx, {
        action: 'login',
        entity: 'auth',
        entityId: current.id,
        actor: { id: current.id, name: current.name, email: current.email },
        after: { ...toUser(current), method: 'oidc' },
      });

      return {
        ok: true,
        user: toUser(current),
        sessionToken,
        cookieMaxAgeMs: Math.max(1_000, effectiveExpiry - now.getTime()),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new SsoLoginError('identity_conflict');
    }
    throw error;
  }
  if (!outcome.ok) throw new SsoLoginError(outcome.reason);
  return {
    user: outcome.user,
    sessionToken: outcome.sessionToken,
    cookieMaxAgeMs: outcome.cookieMaxAgeMs,
  };
}

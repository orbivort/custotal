// Authentication service: login/logout, session management, purpose-scoped
// password set/reset tokens (invite | reset, delivered by email), password
// change with global revocation, and temporary-credential expiry.
import bcrypt from 'bcryptjs';
import { prisma } from '../db.ts';
import { env } from '../config.ts';
import { logger } from '../logger.ts';
import { recordAudit } from '../lib/audit.ts';
import { errors, type FieldError } from '../lib/errors.ts';
import { hashToken, generateToken } from '../lib/tokens.ts';
import { isValidEmail } from '../lib/validation.ts';
import { toUser } from '../serializers.ts';
import type { User } from '@custotal/contracts/domain';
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
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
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
  // Always succeed to avoid account enumeration.
  if (!user) return;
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
  });
  // Purpose scoping: an invite link cannot confirm a reset and vice versa.
  if (
    !record ||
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

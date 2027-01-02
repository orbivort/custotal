import { http } from 'msw';
import { recordAudit } from '../db/audit';
import { getDB, persist } from '../db/store';
import { err, json } from './helpers';

// The mock dataset stores no per-user credentials, so this single shared value
// is accepted for every seeded account and expected as the current password
// when changing it.
const MOCK_PASSWORD = 'demo1234';

export const authHandlers = [
  http.post('/api/auth/login', async ({ request }) => {
    const body = (await request.json()) as { email?: string; password?: string };
    const db = getDB();
    const email = (body.email ?? '').trim().toLowerCase();
    const user = db.users.find((u) => u.email.toLowerCase() === email);
    // Identity is strict: credentials must match a real account. Never fall back
    // to another user, otherwise an unknown "admin" login silently becomes a rep.
    if (!user || user.authMethod === 'sso' || body.password !== MOCK_PASSWORD) {
      recordAudit({
        action: 'login_failed',
        entity: 'auth',
        actor: { email },
        after: { reason: 'invalid_credentials' },
      });
      return err(401, 'invalid_credentials', 'Invalid email or password.');
    }
    db.sessionUserId = user.id;
    recordAudit({
      action: 'login',
      entity: 'auth',
      entityId: user.id,
      after: user,
    });
    persist();
    return json({ user });
  }),

  http.post('/api/auth/logout', () => {
    const db = getDB();
    const user = db.users.find((u) => u.id === db.sessionUserId);
    if (user) {
      recordAudit({ action: 'logout', entity: 'auth', entityId: user.id });
    }
    db.sessionUserId = null;
    persist();
    return json({ ok: true });
  }),

  http.get('/api/auth/me', () => {
    const db = getDB();
    const user = db.users.find((u) => u.id === db.sessionUserId) ?? null;
    if (!user) return err(401, 'unauthorized', 'Not authenticated.');
    return json({ user });
  }),

  // ---- Password recovery / invitation (token flows) ------------------------
  // The mock has no token store, so it accepts any well-formed request. Real
  // token validation (single-use, purpose-scoped, TTL) lives in the backend.

  http.post('/api/auth/password-reset/request', async ({ request }) => {
    const body = (await request.json()) as { email?: string };
    const email = (body.email ?? '').trim().toLowerCase();
    const user = getDB().users.find((u) => u.email.toLowerCase() === email);
    if (user && user.authMethod !== 'sso') {
      // Anonymous flow: no actor, the affected account is the entity.
      recordAudit({
        action: 'password_reset_request',
        entity: 'user',
        entityId: user.id,
        actor: null,
      });
    }
    // Always OK to avoid account enumeration, mirroring the backend.
    return json({ ok: true }, 202);
  }),

  http.post('/api/auth/password-reset/confirm', async ({ request }) => {
    const body = (await request.json()) as { token?: string; password?: string };
    if (!body.token)
      return err(400, 'invalid_token', 'This password reset link is invalid or has expired.');
    if (!body.password || body.password.length < 8) {
      return err(400, 'validation', 'Please correct the highlighted fields.', [
        { field: 'password', message: 'Password must be at least 8 characters.' },
      ]);
    }
    // The mock keeps no token table, so the affected user cannot be identified;
    // the event still records that a reset was completed.
    recordAudit({ action: 'password_reset', entity: 'auth', actor: null });
    return json({ ok: true });
  }),

  http.post('/api/auth/invite/accept', async ({ request }) => {
    const body = (await request.json()) as { token?: string; password?: string };
    if (!body.token)
      return err(400, 'invalid_token', 'This invitation link is invalid or has expired.');
    if (!body.password || body.password.length < 8) {
      return err(400, 'validation', 'Please correct the highlighted fields.', [
        { field: 'password', message: 'Password must be at least 8 characters.' },
      ]);
    }
    recordAudit({ action: 'invite_accept', entity: 'auth', actor: null });
    return json({ ok: true });
  }),

  http.post('/api/auth/change-password', async ({ request }) => {
    const db = getDB();
    const user = db.users.find((u) => u.id === db.sessionUserId);
    if (!user) return err(401, 'unauthorized', 'Not authenticated.');
    if (user.authMethod === 'sso') {
      return err(400, 'password_disabled', 'Password changes are not available for SSO accounts.');
    }
    const body = (await request.json()) as {
      currentPassword?: string;
      newPassword?: string;
    };
    if (body.currentPassword !== MOCK_PASSWORD) {
      return err(400, 'validation', 'Please correct the highlighted fields.', [
        { field: 'currentPassword', message: 'Your current password is incorrect.' },
      ]);
    }
    if (!body.newPassword || body.newPassword.length < 8) {
      return err(400, 'validation', 'Please correct the highlighted fields.', [
        { field: 'newPassword', message: 'Password must be at least 8 characters.' },
      ]);
    }
    recordAudit({ action: 'password_change', entity: 'user', entityId: user.id, after: user });
    return json({ ok: true });
  }),
];

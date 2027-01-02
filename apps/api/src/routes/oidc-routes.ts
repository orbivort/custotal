// Browser-facing OIDC login and callback. These responses are redirects, so
// failures are returned as fixed UI codes and a correlation reference, never
// provider text or protocol data. No token is sent to the browser.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { env } from '../config.ts';
import { logger } from '../logger.ts';
import { errors } from '../lib/errors.ts';
import { safeReturnTo } from '../lib/oidc.ts';
import { setSessionCookie } from '../middleware/auth.ts';
import { ssoCallbackLimiter, ssoStartLimiter } from '../middleware/rate-limit.ts';
import {
  OIDC_FLOW_COOKIE_MAX_AGE_MS,
  SsoLoginError,
  consumeOidcAuthFlow,
  createOidcAuthFlow,
  loginWithOidc,
} from '../services/auth-service.ts';
import { OidcFlowError, beginOidcLogin, completeOidcLogin } from '../services/oidc-service.ts';

const OIDC_COOKIE = 'ct_oidc_tx';
const OIDC_COOKIE_PATH = '/api/auth/oidc';
const SAFE_REQUEST_REF = /^[A-Za-z0-9_-]{1,64}$/;

export const oidcRouter = Router();

oidcRouter.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

function transactionCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax' as const,
    path: OIDC_COOKIE_PATH,
    maxAge,
  };
}

function setTransactionCookie(res: Response, token: string): void {
  res.cookie(OIDC_COOKIE, token, transactionCookieOptions(OIDC_FLOW_COOKIE_MAX_AGE_MS));
}

function clearTransactionCookie(res: Response): void {
  res.clearCookie(OIDC_COOKIE, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax',
    path: OIDC_COOKIE_PATH,
  });
}

function correlationRef(req: Request): string | null {
  return typeof req.id === 'string' && SAFE_REQUEST_REF.test(req.id) ? req.id : null;
}

function loginErrorUrl(code: string, returnTo: string | null, req: Request): string {
  const target = new URL('/login', env.appPublicUrl);
  target.searchParams.set('sso_error', code);
  if (returnTo) {
    const safe = safeReturnTo(returnTo, env.appPublicUrl);
    if (safe !== '/') target.searchParams.set('returnTo', safe);
  }
  const ref = correlationRef(req);
  if (ref) target.searchParams.set('ref', ref);
  return target.href;
}

function appUrl(returnTo: string): string {
  return new URL(safeReturnTo(returnTo, env.appPublicUrl), env.appPublicUrl).href;
}

function browserErrorCode(error: unknown): string {
  if (error instanceof OidcFlowError) {
    if (error.code === 'cancelled') return 'cancelled';
    if (error.code === 'unavailable') return 'unavailable';
    return 'failed';
  }
  if (error instanceof SsoLoginError) return 'not_authorized';
  return 'failed';
}

function logFailure(action: string, error: unknown): void {
  const category =
    error instanceof OidcFlowError
      ? error.code
      : error instanceof SsoLoginError
        ? error.reason
        : 'internal';
  logger.warn({ action, category }, 'OIDC sign-in failed');
}

function rawQuery(req: Request): URLSearchParams {
  return new URL(req.originalUrl, 'http://localhost').searchParams;
}

function singleQueryValue(query: URLSearchParams, name: string, maxLength: number): string | null {
  const values = query.getAll(name);
  if (values.length !== 1) return null;
  const value = values[0] ?? '';
  return value.length > 0 && value.length <= maxLength ? value : null;
}

oidcRouter.get('/login', ssoStartLimiter, async (req, res) => {
  if (!env.oidc.enabled) throw errors.notFound();
  const returnTo =
    typeof req.query.returnTo === 'string'
      ? safeReturnTo(req.query.returnTo, env.appPublicUrl)
      : '/';
  try {
    const request = await beginOidcLogin(env.oidc);
    const cookieToken = await createOidcAuthFlow({
      state: request.state,
      nonce: request.nonce,
      codeVerifier: request.codeVerifier,
      returnTo,
    });
    setTransactionCookie(res, cookieToken);
    res.redirect(302, request.url.href);
  } catch (error) {
    logFailure('auth.oidc.start', error);
    res.redirect(302, loginErrorUrl(browserErrorCode(error), returnTo, req));
  }
});

oidcRouter.get('/callback', ssoCallbackLimiter, async (req, res) => {
  if (!env.oidc.enabled) throw errors.notFound();
  const query = rawQuery(req);
  const cookieToken =
    typeof req.cookies?.[OIDC_COOKIE] === 'string' ? req.cookies[OIDC_COOKIE] : '';
  const state = singleQueryValue(query, 'state', 512);
  if (!cookieToken || !state) {
    res.redirect(302, loginErrorUrl('failed', null, req));
    return;
  }

  let flow;
  try {
    flow = await consumeOidcAuthFlow(cookieToken, state);
  } catch (error) {
    logFailure('auth.oidc.callback_transaction', error);
    res.redirect(302, loginErrorUrl('failed', null, req));
    return;
  }
  // An unmatched callback must not clear the cookie: a cross-site link with a
  // forged state could otherwise abort a legitimate sign-in already in flight.
  if (!flow) {
    res.redirect(302, loginErrorUrl('failed', null, req));
    return;
  }
  clearTransactionCookie(res);

  try {
    const identity = await completeOidcLogin(env.oidc, query, {
      nonce: flow.nonce,
      codeVerifier: flow.codeVerifier,
    });
    const result = await loginWithOidc(identity, env.oidc, req.sessionId);
    setSessionCookie(res, result.sessionToken, result.cookieMaxAgeMs);
    res.redirect(302, appUrl(flow.returnTo));
  } catch (error) {
    logFailure('auth.oidc.callback', error);
    // A revoked session cookie is cleared lazily by sessionLoader. Never clear
    // an unrelated session just because an SSO attempt failed.
    res.redirect(302, loginErrorUrl(browserErrorCode(error), flow.returnTo, req));
  }
});

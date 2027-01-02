import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { ErrorBanner, Spinner } from '../../components/ui/Feedback';
import { BrandLockup } from '../../components/BrandMark';
import { EyeIcon, EyeOffIcon, ServerIcon } from '../../components/icons';
import { env } from '../../config/env';
import { ApiError } from '../../lib/api';
import ForgotPasswordModal from './ForgotPasswordModal';
import { useSession } from './SessionContext';
import { useInstanceStatus } from './useInstanceStatus';
import { ssoLoginUrl } from './authApi';

// Every pre-auth state renders the same centring shell. The height is capped
// against the *dynamic* viewport where the engine supports it: `100vh`
// overshoots while a mobile browser shows its address bar, which pushes the
// centred card out of the visible area. `<main>` rather than a bare div, so the
// only screen an unauthenticated user has is reachable with a landmark jump.
const SHELL = 'grid min-h-screen place-items-center p-4 supports-[height:1dvh]:min-h-dvh sm:p-6';

// Credentials for the seeded mock workspace: the mock login accepts one shared
// password for every seeded account, and `admin@example.com` is the admin in the
// mock seed (see src/mocks/handlers/auth.ts and src/mocks/db/seed.ts). They are
// duplicated as literals on purpose — importing from src/mocks here would pull
// the MSW module graph into production bundles, which the `import.meta.env.DEV`
// gate in main.tsx otherwise keeps out.
const MOCK_DEMO_EMAIL = 'admin@example.com';
const MOCK_DEMO_PASSWORD = 'demo1234';

/**
 * Whether the email field may take focus on its own. On a phone that opens the
 * soft keyboard immediately, which pushes the letterhead (and, on iOS, zooms
 * the viewport) before the user has read anything — so automatic focus is
 * reserved for a mouse or trackpad, where the page is already at rest.
 */
const AUTO_FOCUS_EMAIL = (() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(pointer: fine)').matches;
})();

type FieldErrors = Partial<Record<'email' | 'password', string>>;

const SSO_ERROR_MESSAGES: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  not_authorized:
    "That account isn't authorized for this workspace. Contact your administrator if you need access.",
  unavailable:
    "Your organization's sign-in provider is unavailable. Try again, or sign in with a local account.",
  rate_limited: 'Too many sign-in attempts. Wait a minute and try again.',
  failed: 'Sign-in could not be completed. Try again.',
};

function ssoErrorText(code: string): string {
  return SSO_ERROR_MESSAGES[code] ?? SSO_ERROR_MESSAGES.failed!;
}

/** Client-side guard for a post-login destination; it must stay on this app. */
function localReturnPath(value: string | null): string | null {
  if (!value || value.length > 2048) return null;
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    /\p{Cc}/u.test(value) ||
    /%2f|%5c/i.test(value)
  ) {
    return null;
  }
  try {
    const target = new URL(value, window.location.origin);
    if (target.origin !== window.location.origin) return null;
    if (
      target.pathname.startsWith('/login') ||
      target.pathname.startsWith('/api') ||
      target.pathname === '/invite/accept' ||
      target.pathname === '/reset-password'
    ) {
      return null;
    }
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

function mapError(err: unknown): { form: string; fields: FieldErrors } {
  if (err instanceof ApiError) {
    if (err.code === 'invalid_credentials') {
      return {
        form: 'Invalid email or password.',
        fields: { email: 'Check your email address.', password: 'Check your password.' },
      };
    }
    if (err.code === 'unreachable') {
      return {
        form: "Can't reach the server. Check that it's running and reachable from this browser.",
        fields: {},
      };
    }
    const fields: FieldErrors = {};
    err.details?.forEach((d) => {
      if (d.field === 'email' || d.field === 'password') fields[d.field] = d.message;
    });
    return { form: err.message, fields };
  }
  // Network/transport failures surface as non-ApiError rejects from fetch.
  return {
    form: "Can't reach the server. Check your connection and that the server is running.",
    fields: {},
  };
}

export default function LoginPage() {
  const { login } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  // RequireAuth forwards the route the user was trying to reach; return there
  // after a successful sign-in (falls back to the dashboard). ChangePasswordPage
  // also passes a passwordChanged flag so we can confirm the rotation.
  const state = location.state as {
    from?: { pathname?: string; search?: string; hash?: string };
    passwordChanged?: boolean;
  } | null;
  const stateFrom = state?.from
    ? `${state.from.pathname ?? ''}${state.from.search ?? ''}${state.from.hash ?? ''}`
    : null;
  const from = localReturnPath(stateFrom) ?? localReturnPath(searchParams.get('returnTo')) ?? '/';
  const passwordChanged = state?.passwordChanged === true;
  const status = useInstanceStatus();
  const [ssoError] = useState<string | null>(() => {
    const code = searchParams.get('sso_error');
    return code ? ssoErrorText(code) : null;
  });
  const [ssoRef] = useState<string | null>(() => {
    const ref = searchParams.get('ref');
    return ref && /^[A-Za-z0-9_-]{1,64}$/.test(ref) ? ref : null;
  });
  // Once a provider error has been read, keep the address bar clean so a
  // refresh does not replay the message. `returnTo` remains for a retry.
  useEffect(() => {
    if (!searchParams.has('sso_error') && !searchParams.has('ref')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('sso_error');
    next.delete('ref');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  // While MSW serves the seeded demo dataset there are no real credentials to
  // type, so the form starts on the demo admin account. With mocks off (every
  // real deployment) both fields stay empty and behave as before.
  const [email, setEmail] = useState(env.mocksEnabled ? MOCK_DEMO_EMAIL : '');
  const [password, setPassword] = useState(env.mocksEnabled ? MOCK_DEMO_PASSWORD : '');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  function clearErrors() {
    setFormError(null);
    setFieldErrors({});
  }

  // The banner is the only place a server-side rejection is written down, so it
  // is also where the cursor goes: focus left on the submit button means a
  // keyboard user has to walk backwards through the form to find out why
  // nothing happened. `role="alert"` announces it, the focus makes it findable.
  useEffect(() => {
    if (formError || ssoError) alertRef.current?.focus();
  }, [formError, ssoError]);

  /** Moves the cursor to a field by name, through the form's own control list. */
  function focusField(name: 'email' | 'password') {
    const control = formRef.current?.elements.namedItem(name);
    if (control instanceof HTMLElement) control.focus();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // Trimmed before it is sent, not only before it is validated: a trailing
    // space from a phone's autocomplete would otherwise be rejected by the API
    // as bad credentials, with no clue why.
    const value = email.trim();
    const fe: FieldErrors = {};
    if (!value) fe.email = 'Email is required.';
    if (!password) fe.password = 'Password is required.';
    setFormError(null);
    setFieldErrors(fe);
    if (fe.email || fe.password) {
      focusField(fe.email ? 'email' : 'password');
      return;
    }

    setSubmitting(true);
    login(value, password)
      .then(() => navigate(from, { replace: true }))
      .catch((err: unknown) => {
        const mapped = mapError(err);
        setFormError(mapped.form);
        setFieldErrors(mapped.fields);
      })
      .finally(() => setSubmitting(false));
  }

  // Sign-in is the one surface where the brand leads the page rather than
  // labelling it, so the mark runs at hero size above the wordmark instead of
  // in the 32px side-by-side form the shell's rail uses. The plate carries its
  // own contrast, which keeps the lockup independent of the page background.
  //
  // The wordmark is deliberately stepped below the h1 instead of inheriting the
  // lockup's 26px hero step: the mark is what carries the brand at this size,
  // and a 26px name sitting directly above a 26px page title reads as two
  // competing titles with no hierarchy between them. At text-19 the name reads
  // as the imprint on the letterhead and the page keeps one display line.
  //
  // 56 rather than the rail's 32: large enough for the seal's clearances to
  // survive, small enough that the mark and the heading together still clear a
  // 640px-tall phone screen before the form begins.
  //
  // A landscape phone is the one viewport where even that does not fit: at
  // 320px of height the stacked lockup plus the title consumed the first
  // screen, so the form opened below the fold — the only field visible was the
  // one the user could not yet reach the button to submit. The lockup is
  // dropped there and the page title carries the screen.
  // The category line is the imprint under the letterhead: the people who see
  // this screen are invited users and operators, and the subtitle below names
  // *their* organization — on a self-hosted install that is usually the firm,
  // not the product. It uses the same 11px tracked label as the app's meta
  // lines, so it reads as part of the plate rather than as a fourth heading,
  // and it sits inside the lockup group so the short-viewport rule above takes
  // it away with the mark instead of leaving a stray line above the title.
  const wordmark = (
    <div className="[@media(max-height:34rem)]:hidden">
      <BrandLockup size={56} tile orientation="stacked" wordmarkClassName="text-19" />
      <p className="mt-2 text-center text-11 uppercase tracking-label text-ink-faint">
        The chain-of-custody CRM
      </p>
    </div>
  );

  if (status.state === 'loading') {
    return (
      <main className={SHELL}>
        <div className="flex flex-col items-center gap-3 text-ink-faint" role="status">
          <Spinner />
          <span className="text-sm">Connecting to your server…</span>
        </div>
      </main>
    );
  }

  if (status.state === 'unreachable') {
    return (
      <main className={SHELL}>
        <div className="w-full max-w-sm text-center">
          <div className="mx-auto mb-5 flex size-12 items-center justify-center rounded-xl border hairline bg-cream text-ink-faint">
            <ServerIcon className="size-6" />
          </div>
          {/* Size, family and tracking come from the base `h1` rule, which is
              the one definition of the page-title step. These screens have no
              PageHeader, so a local size utility was the only thing making
              their heading drift from every other page's. */}
          <h1>Can't reach your server</h1>
          <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-ink-muted">
            Custotal couldn't connect. Check that the server is running and that this browser can
            reach it.
          </p>
          {/* The address is the first thing an operator needs to compare against
              what they were told to open, so it is labelled rather than left to
              read as an unexplained string. */}
          <p className="mt-4 text-11 uppercase tracking-label text-ink-faint">Address</p>
          <p className="mt-1 font-mono text-12 text-ink-muted">{window.location.origin}</p>
          <p className="mx-auto mt-4 max-w-xs text-12 leading-relaxed text-ink-faint">
            On a new deployment the API container may still be starting. If this address serves
            another application, check the web server's proxy rules for this host.
          </p>
          <Button variant="secondary" className="mt-6" onClick={() => window.location.reload()}>
            Retry
          </Button>
        </div>
      </main>
    );
  }

  const instance = status.info;

  if (instance.setupRequired) {
    return (
      <main className={SHELL}>
        <div className="w-full max-w-sm text-center">
          {wordmark}
          <h1 className="mt-6">Finish setting up {instance.orgName}</h1>
          <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-ink-muted">
            No administrator account exists yet. Accounts are created on the server; there is no
            self-service sign-up.
          </p>
          {/* A dead end is the one thing this screen must not be. The command is
              the shortest form of the fix and is identical in a container, so
              an operator who has just deployed can act on it without leaving. */}
          <p className="well mt-5 overflow-x-auto px-3 py-2.5 text-left font-mono text-12 text-ink-muted">
            node scripts/create-admin.ts
          </p>
          <p className="mx-auto mt-3 max-w-xs text-12 leading-relaxed text-ink-faint">
            Run it in the API container (or{' '}
            <span className="whitespace-nowrap font-mono">pnpm db:create-admin</span> from source),
            then reload.
          </p>
          <Button variant="secondary" className="mt-6" onClick={() => window.location.reload()}>
            Check again
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className={SHELL}>
      <div className="w-full max-w-sm animate-fade-up">
        {wordmark}

        <div className="mt-6 text-center">
          {/* "Sign in", not a greeting: this screen is opened by whoever is on
              shift, on an instance that may never have seen them before. */}
          <h1>Sign in</h1>
          {/* The demo build has no accounts and no backend, so the standard
              line would describe something that does not exist. Say what the
              visitor is looking at: seeded data, in this tab only. */}
          <p className="mt-2 text-15 text-ink-muted">
            {env.isDemoBuild
              ? 'A seeded demo workspace. Everything here runs in your browser.'
              : `Use your ${instance.orgName} account to continue.`}
          </p>
        </div>

        {passwordChanged ? (
          <p
            role="status"
            className="mt-4 rounded-lg border border-success/30 bg-success/10 px-4 py-2.5 text-sm text-success"
          >
            Your password was updated. Sign in with your new password.
          </p>
        ) : null}

        <div className="mt-6 plate">
          {ssoError ? (
            <div
              ref={alertRef}
              role="alert"
              tabIndex={-1}
              className="rounded-lg px-5 pt-5 sm:px-6 sm:pt-6"
            >
              <ErrorBanner message={ssoError} />
              {ssoRef ? <p className="mt-2 text-12 text-ink-faint">Reference: {ssoRef}</p> : null}
            </div>
          ) : null}
          {instance.sso.enabled ? (
            <>
              <div className={ssoError ? 'px-5 pt-4 sm:px-6' : 'px-5 pt-5 sm:px-6 sm:pt-6'}>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => window.location.assign(ssoLoginUrl(from))}
                >
                  Sign in with {instance.sso.displayName}
                </Button>
              </div>
              <div className="flex items-center gap-3 px-5 py-4 sm:px-6">
                <span className="h-px flex-1 bg-line-strong/50" aria-hidden />
                <span className="text-11 uppercase tracking-label text-ink-faint">
                  or use a local account
                </span>
                <span className="h-px flex-1 bg-line-strong/50" aria-hidden />
              </div>
            </>
          ) : null}
          <form
            ref={formRef}
            onSubmit={submit}
            noValidate
            className={
              instance.sso.enabled ? 'space-y-4 px-5 pb-5 sm:px-6 sm:pb-6' : 'space-y-4 p-5 sm:p-6'
            }
          >
            {formError ? (
              <div ref={alertRef} role="alert" tabIndex={-1} className="rounded-lg">
                <ErrorBanner message={formError} />
              </div>
            ) : null}
            <Field label="Email" htmlFor="email" required error={fieldErrors.email}>
              <Input
                id="email"
                name="email"
                type="email"
                // `username`, not `email`: this is the account identifier of a
                // sign-in form, which is the key password managers fill as a
                // credential pair. Autocapitalisation off keeps a phone from
                // turning the first letter of the address into a capital.
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus={AUTO_FOCUS_EMAIL && !instance.sso.enabled}
                required
                invalid={Boolean(fieldErrors.email)}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  clearErrors();
                }}
              />
            </Field>
            <Field label="Password" htmlFor="password" required error={fieldErrors.password}>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  invalid={Boolean(fieldErrors.password)}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    clearErrors();
                  }}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="tap-target absolute right-2 top-1/2 flex size-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-fill hover:text-ink"
                >
                  {showPassword ? (
                    <EyeOffIcon className="size-4" />
                  ) : (
                    <EyeIcon className="size-4" />
                  )}
                </button>
              </div>
            </Field>
            {instance.allowPasswordReset ? (
              <div className="flex justify-end">
                {/* Padded rather than a bare inline link: the row sits alone at
                    the edge of the plate, where a 20px-tall target is the
                    easiest thing on the form to miss with a thumb. */}
                <button
                  type="button"
                  onClick={() => setForgotOpen(true)}
                  className="-my-2 inline-flex cursor-pointer items-center px-1 py-2 text-sm font-medium text-forest hover:underline"
                >
                  Forgot password?
                </button>
              </div>
            ) : null}
            <Button
              type="submit"
              variant={instance.sso.enabled ? 'secondary' : 'primary'}
              disabled={submitting}
              aria-busy={submitting}
              className="w-full"
            >
              {submitting ? (
                <>
                  <span
                    className="size-4 animate-spin rounded-full border-2 border-paper/40 border-t-paper"
                    aria-hidden
                  />
                  Signing in…
                </>
              ) : (
                'Sign in'
              )}
            </Button>
            {/* Recovery is a server-side capability on a self-hosted install,
                not a link every instance can honour. Saying who to ask beats a
                missing "Forgot password?" link the user would hunt for. */}
            {instance.allowPasswordReset ? null : (
              <p className="text-center text-12 leading-relaxed text-ink-faint">
                Password resets are disabled on this instance. Contact your administrator for a new
                password.
              </p>
            )}
          </form>
        </div>

        {/* A support detail, not decoration: when sign-in fails or an upgrade
            goes wrong, this page may be the only surface a user can reach, and
            the version is the first thing a bug report asks for. */}
        <p className="mt-6 text-center text-11 text-ink-faint">Custotal v{instance.version}</p>

        <ForgotPasswordModal open={forgotOpen} onClose={() => setForgotOpen(false)} />
      </div>
    </main>
  );
}

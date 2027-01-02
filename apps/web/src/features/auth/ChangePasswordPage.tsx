// Forced credential-rotation screen. Users created while their invitation
// email could not be delivered hold a temporary credential and are redirected
// here before they can use the app. Changing the password revokes all other
// sessions (FR-CC-09), so the user signs in again afterwards.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { ErrorBanner, Spinner } from '../../components/ui/Feedback';
import { EyeIcon, EyeOffIcon } from '../../components/icons';
import { ApiError } from '../../lib/api';
import { changePassword } from './authApi';
import { useSession } from './SessionContext';

type FieldErrors = Partial<Record<'currentPassword' | 'newPassword' | 'confirm', string>>;

/**
 * The control each validation key belongs to, in the order the form reports
 * them. A failed submit moves the cursor to the first one, so the message is
 * announced through that field's `aria-describedby` rather than written
 * somewhere above the user's scroll position — the rule the record forms
 * already follow (see ContactFormPage).
 */
const FIELD_IDS: Record<keyof FieldErrors, string> = {
  currentPassword: 'current-password',
  newPassword: 'new-password',
  confirm: 'confirm-password',
};

export default function ChangePasswordPage() {
  const { user, logout } = useSession();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const alertRef = useRef<HTMLDivElement>(null);

  // The banner is the only place a server-side rejection is written down, so it
  // is also where the cursor goes: focus left on the submit button means a
  // keyboard user has to walk backwards through the form to find out why
  // nothing happened. `role="alert"` announces it, the focus makes it findable
  // — the sign-in screen uses the same recipe (see LoginPage).
  useEffect(() => {
    if (formError) alertRef.current?.focus();
  }, [formError]);

  if (user?.authMethod === 'sso') return <Navigate to="/" replace />;

  function submit(e: FormEvent) {
    e.preventDefault();
    const fe: FieldErrors = {};
    if (!currentPassword) fe.currentPassword = 'Enter your temporary password.';
    if (newPassword.length < 8) fe.newPassword = 'Password must be at least 8 characters.';
    if (confirm !== newPassword) fe.confirm = 'Passwords do not match.';
    setFormError(null);
    setFieldErrors(fe);
    const firstInvalid = (Object.keys(FIELD_IDS) as (keyof FieldErrors)[]).find((key) => fe[key]);
    if (firstInvalid) {
      document.getElementById(FIELD_IDS[firstInvalid])?.focus();
      return;
    }

    setSubmitting(true);
    changePassword(currentPassword, newPassword)
      .then(() => setDone(true))
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.details?.length) {
          const fe: FieldErrors = {};
          err.details.forEach((d) => {
            if (d.field === 'currentPassword' || d.field === 'newPassword') {
              fe[d.field] = d.message;
            }
          });
          setFieldErrors(fe);
          setFormError(err.message);
          return;
        }
        setFormError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
      })
      .finally(() => setSubmitting(false));
  }

  async function finish() {
    await logout();
    navigate('/login', { replace: true, state: { passwordChanged: true } });
  }

  return (
    // This screen lives inside the app shell, so `min-h-screen` made it a
    // viewport tall *plus* the fixed topbar and the page padding above and
    // below it — 128px of scroll on a 1080-tall screen for a card that fits with
    // room to spare. The subtraction is the chrome the card is centred inside
    // (see AppLayout): 4rem of topbar plus the page padding at each end, which
    // is 1.5rem below `sm` and 2rem from `sm` up. Subtracting 8rem at every
    // width left the block 8px above the optical centre on a phone. No gutter
    // is added here — the shell already provides one, and a second `p-4` shaved
    // the card down to 256px on a 320px screen.
    <div className="grid min-h-[calc(100vh-7rem)] place-items-center sm:min-h-[calc(100vh-8rem)] supports-[height:1dvh]:min-h-[calc(100dvh-7rem)] supports-[height:1dvh]:sm:min-h-[calc(100dvh-8rem)]">
      <div className="w-full max-w-sm animate-fade-up">
        <div className="text-center">
          <h1>Choose your own password</h1>
          <p className="mt-2 text-15 text-ink-muted">
            {done
              ? 'Your other sessions have been signed out.'
              : "You're signed in with a temporary password. Set a new one to continue."}
          </p>
        </div>

        {done ? (
          <div
            role="status"
            className="mt-7 rounded-2xl border border-forest/30 bg-forest/5 p-6 text-center"
          >
            <p className="text-sm font-medium text-ink">
              Your password has been updated. Please sign in with your new password.
            </p>
            {/* The form — and the button that had focus — is gone at this
                point, which would drop the cursor back to <body> and leave a
                keyboard user to tab from the top of the shell. The one action
                on the screen takes focus instead. */}
            <Button className="mt-4 w-full" onClick={finish} autoFocus>
              Go to sign in
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="mt-7 space-y-4 plate p-6">
            {formError ? (
              <div ref={alertRef} role="alert" tabIndex={-1} className="rounded-lg">
                <ErrorBanner message={formError} />
              </div>
            ) : null}
            <Field
              label="Temporary password"
              htmlFor="current-password"
              required
              error={fieldErrors.currentPassword}
            >
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                required
                invalid={Boolean(fieldErrors.currentPassword)}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  setFieldErrors({});
                  setFormError(null);
                }}
              />
            </Field>
            <Field
              label="New password"
              htmlFor="new-password"
              required
              error={fieldErrors.newPassword}
              hint="At least 8 characters."
            >
              <div className="relative">
                <Input
                  id="new-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  invalid={Boolean(fieldErrors.newPassword)}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    setFieldErrors({});
                    setFormError(null);
                  }}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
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
            <Field
              label="Confirm new password"
              htmlFor="confirm-password"
              required
              error={fieldErrors.confirm}
            >
              <Input
                id="confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                invalid={Boolean(fieldErrors.confirm)}
                value={confirm}
                onChange={(e) => {
                  setConfirm(e.target.value);
                  setFieldErrors({});
                  setFormError(null);
                }}
              />
            </Field>
            <Button type="submit" disabled={submitting} aria-busy={submitting} className="w-full">
              {submitting ? (
                <>
                  <Spinner className="size-4" />
                  Updating…
                </>
              ) : (
                'Update password'
              )}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}

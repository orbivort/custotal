import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/Button';
import { ConflictPrompt } from '../../components/ui/ConflictPrompt';
import { Field, Input, Select, Textarea } from '../../components/ui/Field';
import { ErrorBanner, LoadingBlock } from '../../components/ui/Feedback';
import { ArrowLeftIcon } from '../../components/icons';
import { useMeta } from '../meta/MetaContext';
import { useSession } from '../auth/SessionContext';
import { canMutateOwnerScoped } from '../../lib/rbac';
import { toConflict, type ConflictInfo } from '../../lib/conflicts';
import { createAccount, getAccount, updateAccount } from './accountsApi';
import type { Account } from '@custotal/contracts/domain';

interface FormState {
  name: string;
  industry: string;
  website: string;
  phone: string;
  billingAddress: string;
  ownerId: string;
  notes: string;
}

/** Maps the server's account DTO onto the form (initial load and "Load latest"). */
function toFormState(a: Account): FormState {
  return {
    name: a.name,
    industry: a.industry ?? '',
    website: a.website ?? '',
    phone: a.phone ?? '',
    billingAddress: a.billingAddress ?? '',
    ownerId: a.ownerId,
    notes: a.notes ?? '',
  };
}

export default function AccountFormPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { users, refresh } = useMeta();
  const { user } = useSession();
  const [form, setForm] = useState<FormState>({
    name: '',
    industry: '',
    website: '',
    phone: '',
    billingAddress: '',
    ownerId: user?.id ?? '',
    notes: '',
  });
  const [loadedOwnerId, setLoadedOwnerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | undefined>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [conflict, setConflict] = useState<ConflictInfo<Account> | null>(null);

  // A rep may only hand records to themselves (FR-CC-02); managers and admins may
  // assign any teammate. The API enforces the same rule.
  const ownerOptions = user?.role === 'rep' ? users.filter((u) => u.id === user.id) : users;

  useEffect(() => {
    if (!id) return;
    getAccount(id)
      .then(({ account }) => {
        setLoadedOwnerId(account.ownerId);
        setForm(toFormState(account));
        setUpdatedAt(account.updatedAt);
      })
      .catch((err: unknown) => {
        setLoadError(err instanceof Error ? err.message : 'Failed to load account');
      })
      .finally(() => setLoading(false));
  }, [id]);

  // Editing never dismisses an unresolved 409: the draft keeps changing but the
  // token stays stale, so the prompt (and its two resolutions) must stay on screen.
  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  /**
   * Submits the current form. `token` overrides the last-seen `updatedAt` so a
   * re-apply after a 409 can target the version the server just returned, without
   * relying on state having flushed (AC-26).
   */
  function save(token: string | undefined = updatedAt) {
    setSaving(true);
    setSubmitError('');
    setConflict(null);
    const payload = {
      name: form.name.trim(),
      industry: form.industry.trim(),
      website: form.website.trim(),
      phone: form.phone.trim(),
      billingAddress: form.billingAddress.trim(),
      ownerId: form.ownerId,
      notes: form.notes.trim(),
      ...(isEdit && token ? { updatedAt: token } : {}),
    };

    const req = isEdit && id ? updateAccount(id, payload) : createAccount(payload);

    return req
      .then((a) => {
        void refresh();
        navigate(`/accounts/${a.id}`);
      })
      .catch((err: unknown) => {
        const stale = toConflict<Account>(err);
        if (stale) {
          // Keep the user's draft on screen; the prompt offers load-latest or re-apply.
          setConflict(stale);
          return;
        }
        setSubmitError(err instanceof Error ? err.message : 'Save failed');
      })
      .finally(() => setSaving(false));
  }

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const e: Record<string, string> = {};
    if (!form.name.trim()) e.name = 'Account name is required.';
    setErrors(e);
    if (Object.keys(e).length) return;
    void save();
  }

  /** Resubmit the draft against the version the server returned on the 409. */
  function reapply() {
    if (!conflict) return;
    const token = conflict.current.updatedAt;
    setUpdatedAt(token);
    void save(token);
  }

  /** Discard the draft and continue from the stored version. */
  function loadLatest() {
    if (!conflict) return;
    setLoadedOwnerId(conflict.current.ownerId);
    setForm(toFormState(conflict.current));
    setUpdatedAt(conflict.current.updatedAt);
    setErrors({});
    setSubmitError('');
    setConflict(null);
  }

  if (loading) return <LoadingBlock label="Loading account…" />;
  if (loadError) return <ErrorBanner message={loadError} />;

  // A hand-typed /accounts/:id/edit URL must not present a form the mutation guard
  // will reject (FR-CC-02). Ownership comes from the record itself, so this check
  // needs no extra request.
  if (loadedOwnerId !== null && !(user !== null && canMutateOwnerScoped(user, [loadedOwnerId]))) {
    return <ErrorBanner message="You do not have permission to edit this account." />;
  }

  return (
    <div className="space-y-6 animate-fade-up">
      <Link
        to={isEdit ? `/accounts/${id}` : '/accounts'}
        className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
      >
        <ArrowLeftIcon className="size-4" /> Back
      </Link>
      <PageHeader
        title={isEdit ? 'Edit account' : 'New account'}
        subtitle="Organizations are the anchor for contacts and deals."
      />

      <form onSubmit={submit} className="max-w-2xl space-y-6">
        {conflict ? (
          <ConflictPrompt
            message={conflict.message}
            busy={saving}
            onLoadLatest={loadLatest}
            onReapply={reapply}
          />
        ) : null}
        {submitError ? <ErrorBanner message={submitError} /> : null}
        <section className="plate p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Account name" htmlFor="name" required error={errors.name}>
                <Input id="name" value={form.name} onChange={(e) => set('name', e.target.value)} />
              </Field>
            </div>
            <Field label="Industry" htmlFor="industry">
              <Input
                id="industry"
                value={form.industry}
                onChange={(e) => set('industry', e.target.value)}
              />
            </Field>
            <Field label="Website" htmlFor="website">
              <Input
                id="website"
                value={form.website}
                onChange={(e) => set('website', e.target.value)}
              />
            </Field>
            <Field label="Phone" htmlFor="phone">
              <Input id="phone" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
            </Field>
            <Field label="Owner" htmlFor="ownerId">
              <Select
                id="ownerId"
                value={form.ownerId}
                onChange={(e) => set('ownerId', e.target.value)}
              >
                {ownerOptions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Billing address" htmlFor="billingAddress">
                <Input
                  id="billingAddress"
                  value={form.billingAddress}
                  onChange={(e) => set('billingAddress', e.target.value)}
                />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Notes" htmlFor="notes">
                <Textarea
                  id="notes"
                  value={form.notes}
                  onChange={(e) => set('notes', e.target.value)}
                />
              </Field>
            </div>
          </div>
        </section>

        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          {/* While a conflict is unresolved, only the prompt's two actions apply:
              a plain save would re-send the stale token and 409 again. */}
          <Button type="submit" disabled={saving || conflict !== null}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create account'}
          </Button>
        </div>
      </form>
    </div>
  );
}

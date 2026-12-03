import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/Button';
import { ConflictPrompt } from '../../components/ui/ConflictPrompt';
import { Field, Input, Select, Textarea } from '../../components/ui/Field';
import { ErrorBanner, LoadingBlock } from '../../components/ui/Feedback';
import { ArrowLeftIcon, PlusIcon, XIcon } from '../../components/icons';
import { useMeta } from '../meta/MetaContext';
import { useSession } from '../auth/SessionContext';
import { canMutateContact } from '../../lib/rbac';
import { isValidEmail } from '../../lib/validation';
import { toConflict, type ConflictInfo } from '../../lib/conflicts';
import { createContact, getContact, updateContact } from './contactsApi';
import type { AccountLink, Contact } from '@custotal/contracts/domain';

interface LinkRow {
  accountId: string;
  primary: boolean;
  role: string;
}

interface FormState {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  jobTitle: string;
  company: string;
  address: string;
  status: 'active' | 'inactive';
  notes: string;
  links: LinkRow[];
}

const emptyForm: FormState = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  jobTitle: '',
  company: '',
  address: '',
  status: 'active',
  notes: '',
  links: [],
};

/** Maps the server's contact DTO onto the form (initial load and "Load latest"). */
function toFormState(c: Contact): FormState {
  return {
    firstName: c.firstName,
    lastName: c.lastName,
    email: c.email ?? '',
    phone: c.phone ?? '',
    jobTitle: c.jobTitle ?? '',
    company: c.company ?? '',
    address: c.address ?? '',
    status: c.status,
    notes: c.notes ?? '',
    links: c.accountLinks.map((l) => ({
      accountId: l.accountId,
      primary: l.primary,
      role: l.role,
    })),
  };
}

export default function ContactFormPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { accounts } = useMeta();
  const { user } = useSession();
  const [form, setForm] = useState<FormState>(emptyForm);
  const [loaded, setLoaded] = useState<Contact | null>(null);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | undefined>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [conflict, setConflict] = useState<ConflictInfo<Contact> | null>(null);

  useEffect(() => {
    if (!id) return;
    getContact(id)
      .then((c) => {
        setLoaded(c);
        setForm(toFormState(c));
        setUpdatedAt(c.updatedAt);
      })
      .catch((err: unknown) => {
        setLoadError(err instanceof Error ? err.message : 'Failed to load contact');
      })
      .finally(() => setLoading(false));
  }, [id]);

  // Field edits never dismiss an unresolved 409: the draft keeps changing but the
  // token stays stale, so the prompt (and its two resolutions) must stay on screen.
  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function setLink(i: number, patch: Partial<LinkRow>) {
    setForm((f) => ({
      ...f,
      links: f.links.map((l, idx) => {
        if (idx !== i) return patch.primary ? { ...l, primary: false } : l;
        return { ...l, ...patch };
      }),
    }));
  }

  function addLink() {
    setForm((f) => ({
      ...f,
      links: [...f.links, { accountId: '', primary: f.links.length === 0, role: '' }],
    }));
  }

  function removeLink(i: number) {
    setForm((f) => ({ ...f, links: f.links.filter((_, idx) => idx !== i) }));
  }

  function validate(): boolean {
    const e: Record<string, string> = {};
    if (!form.firstName.trim()) e.firstName = 'First name is required.';
    if (!form.lastName.trim()) e.lastName = 'Last name is required.';
    if (form.email.trim() && !isValidEmail(form.email.trim())) e.email = 'Invalid email format.';
    if (!form.email.trim() && !form.phone.trim()) {
      e.phone = 'At least one of email or phone is required.';
    }
    setErrors(e);
    return Object.keys(e).length === 0;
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

    const accountLinks: AccountLink[] = form.links
      .filter((l) => l.accountId)
      .map((l) => ({ accountId: l.accountId, primary: l.primary, role: l.role }));

    const payload = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      jobTitle: form.jobTitle.trim(),
      company: form.company.trim(),
      address: form.address.trim(),
      status: form.status,
      notes: form.notes.trim(),
      accountLinks,
      ...(isEdit && token ? { updatedAt: token } : {}),
    };

    const req = isEdit && id ? updateContact(id, payload) : createContact(payload);

    return req
      .then((c) => navigate(`/contacts/${c.id}`))
      .catch((err: unknown) => {
        const stale = toConflict<Contact>(err);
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
    if (!validate()) return;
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
    setForm(toFormState(conflict.current));
    setUpdatedAt(conflict.current.updatedAt);
    setErrors({});
    setSubmitError('');
    setConflict(null);
  }

  if (loading) return <LoadingBlock label="Loading contact…" />;
  if (loadError) return <ErrorBanner message={loadError} />;

  // The server is authoritative, but a hand-typed /contacts/:id/edit URL must not
  // present a form the mutation guard will reject (FR-CC-02). Ownership depends on
  // linked-account owners, so we only deny once the shared meta index knows every
  // link; while it is still loading the server answers on submit.
  const ownershipKnown =
    loaded !== null &&
    loaded.accountLinks.every((link) => accounts.some((a) => a.id === link.accountId));
  if (loaded !== null && ownershipKnown && !canMutateContact(user, loaded, accounts)) {
    return <ErrorBanner message="You do not have permission to edit this contact." />;
  }

  return (
    <div className="space-y-6 animate-fade-up">
      <Link
        to={isEdit ? `/contacts/${id}` : '/contacts'}
        className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
      >
        <ArrowLeftIcon className="size-4" /> Back
      </Link>
      <PageHeader
        title={isEdit ? 'Edit contact' : 'New contact'}
        subtitle="Store the essentials for every person you work with."
      />

      <form onSubmit={submit} noValidate className="max-w-2xl space-y-6">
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
          <h2 className="mb-4 font-display text-lg text-ink">Profile</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="First name" htmlFor="firstName" required error={errors.firstName}>
              <Input
                id="firstName"
                value={form.firstName}
                onChange={(e) => set('firstName', e.target.value)}
              />
            </Field>
            <Field label="Last name" htmlFor="lastName" required error={errors.lastName}>
              <Input
                id="lastName"
                value={form.lastName}
                onChange={(e) => set('lastName', e.target.value)}
              />
            </Field>
            <Field label="Email" htmlFor="email" error={errors.email}>
              <Input
                id="email"
                type="email"
                value={form.email}
                onChange={(e) => set('email', e.target.value)}
              />
            </Field>
            <Field label="Phone" htmlFor="phone" error={errors.phone}>
              <Input id="phone" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
            </Field>
            <Field label="Job title" htmlFor="jobTitle">
              <Input
                id="jobTitle"
                value={form.jobTitle}
                onChange={(e) => set('jobTitle', e.target.value)}
              />
            </Field>
            <Field label="Company" htmlFor="company">
              <Input
                id="company"
                value={form.company}
                onChange={(e) => set('company', e.target.value)}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Address" htmlFor="address">
                <Input
                  id="address"
                  value={form.address}
                  onChange={(e) => set('address', e.target.value)}
                />
              </Field>
            </div>
            <Field label="Status" htmlFor="status">
              <Select
                id="status"
                value={form.status}
                onChange={(e) => set('status', e.target.value as 'active' | 'inactive')}
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </Select>
            </Field>
          </div>
          <div className="mt-4">
            <Field label="Notes" htmlFor="notes">
              <Textarea
                id="notes"
                value={form.notes}
                onChange={(e) => set('notes', e.target.value)}
              />
            </Field>
          </div>
        </section>

        <section className="plate p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-display text-lg text-ink">Linked accounts</h2>
            <Button type="button" variant="secondary" size="sm" onClick={addLink}>
              <PlusIcon className="size-4" /> Add account
            </Button>
          </div>
          {form.links.length === 0 ? (
            <p className="text-sm text-ink-faint">
              No accounts linked yet. A contact can belong to one or more accounts.
            </p>
          ) : (
            <div className="space-y-2">
              {form.links.map((l, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Select
                    value={l.accountId}
                    onChange={(e) => setLink(i, { accountId: e.target.value })}
                    className="min-w-44 flex-1"
                    aria-label="Account"
                  >
                    <option value="">Select account…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                  <Input
                    value={l.role}
                    onChange={(e) => setLink(i, { role: e.target.value })}
                    placeholder="Role"
                    className="w-40"
                    aria-label="Role at account"
                  />
                  <label className="flex items-center gap-1.5 text-sm text-ink-muted">
                    <input
                      type="checkbox"
                      checked={l.primary}
                      onChange={(e) => setLink(i, { primary: e.target.checked })}
                      className="size-4"
                    />
                    Primary
                  </label>
                  <button
                    type="button"
                    onClick={() => removeLink(i)}
                    className="rounded-md p-1.5 text-ink-faint transition-colors hover:text-danger cursor-pointer"
                    aria-label="Remove account link"
                  >
                    <XIcon className="size-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          {/* While a conflict is unresolved, only the prompt's two actions apply:
              a plain save would re-send the stale token and 409 again. */}
          <Button type="submit" disabled={saving || conflict !== null}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create contact'}
          </Button>
        </div>
      </form>
    </div>
  );
}

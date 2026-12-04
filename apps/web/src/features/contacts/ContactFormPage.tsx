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
    // Put the caret on the first problem rather than leaving the user to hunt
    // for red text that may be scrolled out of view (the footer submits from
    // the bottom of a long form). Each key is also the control's DOM id, and
    // focus is what announces the message through `aria-describedby`.
    const firstInvalid = Object.keys(e)[0];
    if (firstInvalid) document.getElementById(firstInvalid)?.focus();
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
    // A form is a document, not a list: it is centred in a `max-w-doc` column
    // instead of filling the page. Stretched to the shell's 1600px cap, the
    // field grid would put a 760px-wide input under a 20px label — and leaving
    // it left-aligned in that column would pin the whole document to one corner
    // of an otherwise empty screen. From `2xl` the measure steps up with the
    // viewport (see "9b. PAGE MEASURES" in src/index.css), because at 1920 the
    // 768px document is only 40% of the page and reads as an un-composed phone
    // layout rather than a document.
    <div className="mx-auto max-w-doc space-y-6 animate-fade-up 2xl:max-w-doc-wide">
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

      <form onSubmit={submit} noValidate className="space-y-6">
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
                autoComplete="given-name"
                value={form.firstName}
                onChange={(e) => set('firstName', e.target.value)}
              />
            </Field>
            <Field label="Last name" htmlFor="lastName" required error={errors.lastName}>
              <Input
                id="lastName"
                autoComplete="family-name"
                value={form.lastName}
                onChange={(e) => set('lastName', e.target.value)}
              />
            </Field>
            <Field label="Email" htmlFor="email" error={errors.email}>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                value={form.email}
                onChange={(e) => set('email', e.target.value)}
              />
            </Field>
            {/* The email-or-phone rule is only discoverable from the error
                otherwise: a required rule stated after the fact reads as a
                failure, the same rule stated beforehand reads as guidance. The
                wording differs from the error so the hint can never be mistaken
                for a validation message. */}
            <Field
              label="Phone"
              htmlFor="phone"
              error={errors.phone}
              hint="An email or a phone number is enough."
            >
              <Input
                id="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={form.phone}
                onChange={(e) => set('phone', e.target.value)}
              />
            </Field>
            <Field label="Job title" htmlFor="jobTitle">
              <Input
                id="jobTitle"
                autoComplete="organization-title"
                value={form.jobTitle}
                onChange={(e) => set('jobTitle', e.target.value)}
              />
            </Field>
            <Field label="Company" htmlFor="company">
              <Input
                id="company"
                autoComplete="organization"
                value={form.company}
                onChange={(e) => set('company', e.target.value)}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Address" htmlFor="address">
                <Input
                  id="address"
                  autoComplete="street-address"
                  value={form.address}
                  onChange={(e) => set('address', e.target.value)}
                />
              </Field>
            </div>
            {/* Status is the ninth field of an otherwise perfectly paired grid,
                so leaving it in one cell punched a hole in the row at every
                width above `sm`. It spans the row instead, with the control
                held at its natural width — a 700px select reads as a mistake,
                not as emphasis. */}
            <div className="sm:col-span-2">
              <Field label="Status" htmlFor="status">
                <Select
                  id="status"
                  className="sm:max-w-xs"
                  value={form.status}
                  onChange={(e) => set('status', e.target.value as 'active' | 'inactive')}
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </Select>
              </Field>
            </div>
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
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg text-ink">Linked accounts</h2>
            {/* `shrink-0` + `whitespace-nowrap`: on a narrow phone the heading
                yields its line instead of squeezing the button into two. */}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              onClick={addLink}
            >
              <PlusIcon className="size-4" /> Add account
            </Button>
          </div>
          {form.links.length === 0 ? (
            // A dashed slot rather than a sentence: the section states that it
            // is empty on purpose, and the add action above is the next step.
            <p className="rounded-lg border border-dashed px-4 py-6 text-center text-13 text-ink-faint">
              No accounts linked yet. A contact can belong to one or more accounts.
            </p>
          ) : (
            <div className="space-y-2">
              {form.links.map((l, i) => (
                // One bordered row per link. It is not a `well` — that reads as
                // read-only — and it is not bare fields either: at three or four
                // links the repeated select/role/checkbox cluster needs a
                // boundary, or the rows merge into one grid of controls.
                <div key={i} className="rounded-lg border bg-surface-tint p-3">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_auto] sm:items-center sm:gap-3">
                    <Select
                      value={l.accountId}
                      onChange={(e) => setLink(i, { accountId: e.target.value })}
                      className="min-w-0"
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
                      className="min-w-0"
                      aria-label="Role at account"
                    />
                    {/* Below `sm` the two trailing controls share one line under
                        the fields; from `sm` they sit at the end of the row. */}
                    <div className="flex items-center justify-between gap-2 sm:justify-end">
                      <label className="flex min-h-9 items-center gap-2 text-sm text-ink-muted touch:min-h-11">
                        <input
                          type="checkbox"
                          checked={l.primary}
                          onChange={(e) => setLink(i, { primary: e.target.checked })}
                          className="size-4 touch:size-5"
                        />
                        Primary
                      </label>
                      <button
                        type="button"
                        onClick={() => removeLink(i)}
                        className="tap-target cursor-pointer rounded-md p-2 text-ink-faint transition-colors hover:bg-fill hover:text-danger"
                        aria-label="Remove account link"
                      >
                        <XIcon className="size-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Below `md` the action bar rides the bottom of the viewport. A phone
            shows the contact form across nearly three screens, so a footer in
            normal flow means scrolling past everything to reach the only action
            that finishes the task. It stops being sticky at `md`: from there the
            document fits in about one screen, and a floating bar would do
            nothing but cover the last section. It bleeds to the phone's edges
            there too, so its hairline spans the screen instead of stopping at
            the plate's inset. */}
        <div className="flex items-center justify-end gap-2 max-md:sticky max-md:bottom-0 max-md:z-10 max-md:-mx-4 max-md:border-t max-md:bg-paper max-md:px-4 max-md:pt-3 max-md:pb-safe">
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

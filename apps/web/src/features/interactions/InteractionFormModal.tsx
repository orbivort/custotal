// Edit modal for an existing interaction (FR-IT-04). Mirrors the server-side
// contract: type/direction/dateTime/summary/responsible user, with the
// `updatedAt` token for optimistic-concurrency 409 handling.
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { ConflictPrompt } from '../../components/ui/ConflictPrompt';
import { Field, Input, Select, Textarea } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { ErrorBanner } from '../../components/ui/Feedback';
import { useMutation } from '../../lib/hooks';
import { toConflict } from '../../lib/conflicts';
import { formatDateTime } from '../../lib/format';
import { useMeta } from '../meta/MetaContext';
import { updateInteraction, type InteractionInput } from './interactionsApi';
import type {
  Interaction,
  InteractionDirection,
  InteractionType,
} from '@custotal/contracts/domain';

const TYPES: InteractionType[] = ['call', 'email', 'meeting', 'note', 'other'];

/** ISO string -> datetime-local input value ("YYYY-MM-DDTHH:mm", local time). */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function InteractionFormModal({
  interaction,
  onClose,
  onSaved,
}: {
  interaction: Interaction;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { users } = useMeta();
  const [type, setType] = useState<InteractionType>(interaction.type);
  const [direction, setDirection] = useState<InteractionDirection>(
    interaction.direction ?? 'outbound',
  );
  const [dateTime, setDateTime] = useState(toLocalInput(interaction.dateTime));
  const [summary, setSummary] = useState(interaction.summary);
  const [responsibleUserId, setResponsibleUserId] = useState(interaction.responsibleUserId);
  const [updatedAt, setUpdatedAt] = useState(interaction.updatedAt);

  const save = useMutation((input: Parameters<typeof updateInteraction>[1]) =>
    updateInteraction(interaction.id, input),
  );

  // Stale-write 409: the server also returned the stored record, so the user can
  // reload it or push the draft on top of it instead of losing the edit (AC-26).
  const conflict = toConflict<Interaction>(save.errorObject);

  function buildPayload(token: string): InteractionInput & { updatedAt: string } {
    const payload: InteractionInput & { updatedAt: string } = {
      type,
      contactId: interaction.contactId,
      summary: summary.trim(),
      responsibleUserId,
      updatedAt: token,
    };
    if (type !== 'note') payload.direction = direction;
    const parsed = new Date(dateTime);
    if (!Number.isNaN(parsed.getTime())) payload.dateTime = parsed.toISOString();
    return payload;
  }

  function persist(token: string) {
    save
      .run(buildPayload(token))
      .then(() => {
        onSaved();
        onClose();
      })
      .catch(() => undefined); // surfaced by ConflictPrompt or ErrorBanner
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    persist(updatedAt);
  }

  /** Resubmit the draft against the version the server returned on the 409. */
  function reapply() {
    if (!conflict) return;
    const token = conflict.current.updatedAt;
    setUpdatedAt(token);
    persist(token);
  }

  /** Discard the draft and continue from the stored version. */
  function loadLatest() {
    if (!conflict) return;
    const current = conflict.current;
    setType(current.type);
    setDirection(current.direction ?? 'outbound');
    setDateTime(toLocalInput(current.dateTime));
    setSummary(current.summary);
    setResponsibleUserId(current.responsibleUserId);
    setUpdatedAt(current.updatedAt);
    save.reset();
  }

  return (
    <Modal open onClose={onClose} title="Edit interaction">
      <form id="interaction-edit-form" onSubmit={submit} className="grid gap-3">
        {conflict ? (
          <ConflictPrompt
            message={conflict.message}
            busy={save.loading}
            onLoadLatest={loadLatest}
            onReapply={reapply}
          />
        ) : save.error ? (
          <ErrorBanner message={save.error} />
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type" htmlFor="iedit-type">
            <Select
              id="iedit-type"
              value={type}
              onChange={(e) => setType(e.target.value as InteractionType)}
            >
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t[0].toUpperCase() + t.slice(1)}
                </option>
              ))}
            </Select>
          </Field>
          {type !== 'note' ? (
            <Field label="Direction" htmlFor="iedit-direction">
              <Select
                id="iedit-direction"
                value={direction}
                onChange={(e) => setDirection(e.target.value as InteractionDirection)}
              >
                <option value="inbound">Inbound</option>
                <option value="outbound">Outbound</option>
              </Select>
            </Field>
          ) : null}
          <Field label="Responsible user" htmlFor="iedit-user">
            <Select
              id="iedit-user"
              value={responsibleUserId}
              onChange={(e) => setResponsibleUserId(e.target.value)}
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date & time" htmlFor="iedit-datetime">
            <Input
              id="iedit-datetime"
              type="datetime-local"
              value={dateTime}
              onChange={(e) => setDateTime(e.target.value)}
            />
          </Field>
        </div>
        <Field
          label={`Summary (originally logged ${formatDateTime(interaction.createdAt)})`}
          htmlFor="iedit-summary"
        >
          <Textarea
            id="iedit-summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="What happened?"
            maxLength={5000}
            required
          />
        </Field>
      </form>
      <div className="mt-4 flex items-center justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        {/* While a conflict is unresolved, only the prompt's two actions apply:
            a plain save would re-send the stale token and 409 again. */}
        <Button
          type="submit"
          form="interaction-edit-form"
          disabled={save.loading || conflict !== null || !summary.trim()}
        >
          {save.loading ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </Modal>
  );
}

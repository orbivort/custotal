// Presentation vocabulary for the audit trail: how an action reads, which tone
// it carries, where its record lives, and how a before/after pair is compared.
// Kept apart from the page so the ledger and the snapshot panel share exactly one
// definition of each label.
import { useState } from 'react';
import type { AuditAction, AuditEntity } from '@custotal/contracts/domain';
import { CheckIcon, CopyIcon } from '../../components/icons';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';

const ACTION_TONES: Record<AuditAction, BadgeTone> = {
  create: 'success',
  update: 'neutral',
  delete: 'danger',
  restore: 'success',
  purge: 'danger',
  stage_move: 'forest',
  complete: 'success',
  reopen: 'warn',
  link_add: 'forest',
  link_remove: 'warn',
  reorder: 'neutral',
  import: 'info',
  login: 'neutral',
  login_failed: 'warn',
  logout: 'neutral',
  password_change: 'neutral',
  password_reset_request: 'warn',
  password_reset: 'neutral',
  invite_accept: 'success',
};

const ENTITY_LABELS: Record<AuditEntity, string> = {
  account: 'Account',
  contact: 'Contact',
  interaction: 'Interaction',
  opportunity: 'Deal',
  task: 'Task',
  stage: 'Stage',
  user: 'User',
  import: 'Import',
  auth: 'Sign-in',
  system: 'System',
  automation_client: 'Automation client',
  automation_webhook: 'Webhook',
};

const ENTITY_PATHS: Partial<Record<AuditEntity, (id: string) => string>> = {
  account: (id) => `/accounts/${id}`,
  contact: (id) => `/contacts/${id}`,
  opportunity: (id) => `/opportunities/${id}`,
};

export function actionTone(action: AuditAction): BadgeTone {
  return ACTION_TONES[action] ?? 'neutral';
}

/** `login_failed` reads as "login failed" — a verb phrase, not a code. */
export function actionLabel(action: AuditAction): string {
  return action.replace(/_/g, ' ');
}

export function entityLabel(entity: AuditEntity): string {
  return ENTITY_LABELS[entity] ?? entity;
}

/** Detail-page path for a record, when the app has one. */
export function entityHref(entity: AuditEntity, id: string | undefined): string | null {
  if (!id) return null;
  return ENTITY_PATHS[entity]?.(id) ?? null;
}

export function ActionBadge({ action }: { action: AuditAction }) {
  const tone = actionTone(action);
  return (
    <Badge
      tone={tone}
      className={cn(
        // Sentence case, not `capitalize`: "Stage move" is a verb phrase, and the
        // dropdown that produces it reads the same way.
        'first-letter:uppercase',
        // A 5% ink wash vanishes on the tinted ledger rows and leaves the most
        // frequent verbs (update, login, logout) looking like empty space. An
        // outline keeps them quiet but present, without a colour they have not
        // earned — green is a write, red is a loss, brass is a warning.
        tone === 'neutral' && 'border hairline bg-transparent',
      )}
    >
      {actionLabel(action)}
    </Badge>
  );
}

type Snapshot = Record<string, unknown>;

/** Values past this many characters (or containing a newline) get a toggle. */
const CLAMP_AT = 96;

function display(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** A key present on this side and on the other one is the only kind that can differ. */
function bothSides(other: Snapshot | undefined, key: string): boolean {
  return other !== undefined && Object.prototype.hasOwnProperty.call(other, key);
}

function SnapshotValue({ value, changed }: { value: string; changed: boolean }) {
  const [open, setOpen] = useState(false);
  const long = value.length > CLAMP_AT || value.includes('\n');
  return (
    <dd className={cn('min-w-0 break-all', changed ? 'text-ink' : 'text-ink-muted')}>
      <span className={cn('whitespace-pre-wrap', long && !open && 'line-clamp-3')}>{value}</span>
      {long ? (
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          className="mt-1 block cursor-pointer text-11 text-forest hover:underline focus-visible:field-ring focus-visible:outline-hidden"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </dd>
  );
}

function SnapshotColumn({
  label,
  data,
  other,
}: {
  label: string;
  data: Snapshot | undefined;
  /** The opposite side, used only to decide which rows changed. */
  other: Snapshot | undefined;
}) {
  const keys = Object.keys(data ?? {}).sort();
  return (
    <section className="min-w-0">
      <p className="eyebrow">{label}</p>
      {keys.length === 0 ? (
        <p className="mt-2 text-13 text-ink-faint">No snapshot.</p>
      ) : (
        <dl className="mt-2 space-y-1 rounded-md border hairline bg-surface-sunken p-3 font-mono text-12 leading-relaxed">
          {keys.map((key) => {
            const value = display(data?.[key]);
            // Only a key the other side also holds can have *changed*; on a create
            // or a delete every field would otherwise light up as a diff.
            const changed = bothSides(other, key) && value !== display(other?.[key]);
            return (
              <div
                key={key}
                className={cn(
                  'flex gap-2 border-l-2 pl-2',
                  changed ? 'border-warn' : 'border-transparent',
                )}
              >
                <dt className="w-36 shrink-0 truncate text-ink-faint" title={key}>
                  {key}
                </dt>
                <SnapshotValue value={value} changed={changed} />
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}

/**
 * Clipboard write with a fallback for non-secure contexts. A self-hosted instance
 * served over plain http on a LAN address has no `navigator.clipboard`, and the
 * snapshot is exactly what an operator wants to paste into a ticket.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or a non-secure origin: fall through to the legacy path.
  }
  if (typeof document.execCommand !== 'function') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch (error) {
    console.error('Could not copy the snapshot', error);
  }
  area.remove();
  return copied;
}

/**
 * The stored before/after pair. Fields present on one side only stay on that
 * side (an added field is not back-filled into "before"), and a brass tick marks
 * the values that actually changed.
 */
export function SnapshotPair({ before, after }: { before?: Snapshot; after?: Snapshot }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  if (!before && !after) {
    return (
      <p className="text-13 text-ink-faint">
        No record snapshot for this event — sign-in, sign-out and system events do not change a
        record.
      </p>
    );
  }

  async function copySnapshot() {
    const payload = JSON.stringify({ before: before ?? null, after: after ?? null }, null, 2);
    const copied = await copyText(payload);
    if (!copied) console.error('Could not copy the snapshot');
    setCopyState(copied ? 'copied' : 'failed');
    window.setTimeout(() => setCopyState('idle'), 1600);
  }

  const label =
    copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy JSON';

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="eyebrow">Record snapshot</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-2 text-12"
          aria-live="polite"
          onClick={() => void copySnapshot()}
        >
          {copyState === 'copied' ? (
            <CheckIcon className="size-3.5" />
          ) : (
            <CopyIcon className="size-3.5" />
          )}
          {label}
        </Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <SnapshotColumn label="Before" data={before} other={after} />
        <SnapshotColumn label="After" data={after} other={before} />
      </div>
    </div>
  );
}

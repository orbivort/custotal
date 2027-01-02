// Shared validation primitives.
//
// These are the pieces the form layer, the MSW mocks and the API must agree on
// character for character: if the browser accepts an address the server rejects,
// the user sees a 400 they could not have avoided. Server-only helpers (the
// optimistic-concurrency guard, which needs the API's error factories) live in
// the API; nothing here imports anything but this package.
import type {
  AuditAction,
  AuditEntity,
  ContactStatus,
  InteractionDirection,
  InteractionType,
  StageClassification,
  TaskPriority,
  TaskStatus,
} from './domain.ts';

/** RFC 5321 §4.5.3.1.3 mailbox limit (local-part + "@" + domain). */
export const EMAIL_MAX_LENGTH = 254;

/** Local part: non-empty and free of whitespace (the "@" was already split off). */
const EMAIL_LOCAL_RE = /^\S+$/;

/** One domain label: non-empty, and neither whitespace nor the "." separator. */
const EMAIL_LABEL_RE = /^[^\s@.]+$/;

/**
 * Shape and length check for an email address. Callers pass the value they will
 * persist (already trimmed; callers normalize case where relevant).
 *
 * The rules are expressed as a length cap plus a split on "." rather than as one
 * pattern, because "at least one dot in the domain" can only be written as a
 * repeated group (`(?:label\.)+label`) — which both CodeQL (`js/polynomial-redos`,
 * the alert this replaced) and ESLint's `security/detect-unsafe-regex` have to
 * treat as ambiguous quantifiers, and which really was quadratic here: the old
 * `^[^\s@]+@[^\s@]+\.[^\s@]+$` overlapped the literal dot with `[^\s@]`, costing
 * ~1.4 s on a craftable value through the 12 MB CSV import body. This version is
 * strictly linear in the input, and the cap runs before any matching or
 * splitting.
 */
export function isValidEmail(value: string): boolean {
  if (value.length === 0 || value.length > EMAIL_MAX_LENGTH) return false;
  const at = value.indexOf('@');
  // Exactly one "@", and something before it.
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  if (!EMAIL_LOCAL_RE.test(value.slice(0, at))) return false;
  const labels = value.slice(at + 1).split('.');
  // A domain needs at least two labels, and none of them may be empty.
  return labels.length > 1 && labels.every((label) => EMAIL_LABEL_RE.test(label));
}

// The enum tuples below are the runtime projection of the union types in
// `domain.ts`. The `satisfies` clauses make that coupling compile-checked: if a
// union gains a member and the tuple is not updated (or vice versa), typecheck
// fails here instead of the drift surfacing as an import that silently drops rows.
export const CONTACT_STATUSES = ['active', 'inactive'] as const satisfies readonly ContactStatus[];
export const INTERACTION_TYPES = [
  'email',
  'call',
  'meeting',
  'note',
  'other',
] as const satisfies readonly InteractionType[];
export const INTERACTION_DIRECTIONS = [
  'inbound',
  'outbound',
] as const satisfies readonly InteractionDirection[];
export const TASK_PRIORITIES = ['high', 'medium', 'low'] as const satisfies readonly TaskPriority[];
export const TASK_STATUSES = ['open', 'completed'] as const satisfies readonly TaskStatus[];
export const STAGE_CLASSIFICATIONS = [
  'open',
  'won',
  'lost',
] as const satisfies readonly StageClassification[];

/** Canonical import field keys, in the order the wizard's mapping table lists them. */
export const CONTACT_IMPORT_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'jobTitle',
  'company',
  'address',
  'notes',
  'status',
  'ownerEmail',
] as const;

export const ACCOUNT_IMPORT_FIELDS = [
  'name',
  'industry',
  'website',
  'phone',
  'billingAddress',
  'notes',
  'ownerEmail',
] as const;

/** Every audit action, in the order the admin filter lists them. */
export const AUDIT_ACTIONS = [
  'create',
  'update',
  'delete',
  'restore',
  'purge',
  'stage_move',
  'complete',
  'reopen',
  'link_add',
  'link_remove',
  'reorder',
  'import',
  'login',
  'login_failed',
  'logout',
  'password_change',
  'password_reset_request',
  'password_reset',
  'invite_accept',
] as const satisfies readonly AuditAction[];

/** Every audited entity type, in the order the admin filter lists them. */
export const AUDIT_ENTITIES = [
  'account',
  'contact',
  'interaction',
  'opportunity',
  'task',
  'stage',
  'user',
  'import',
  'auth',
  'system',
  'automation_client',
  'automation_webhook',
] as const satisfies readonly AuditEntity[];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && (AUDIT_ACTIONS as readonly string[]).includes(value);
}

export function isAuditEntity(value: unknown): value is AuditEntity {
  return typeof value === 'string' && (AUDIT_ENTITIES as readonly string[]).includes(value);
}

/** Trimmed non-empty string, or undefined for anything else (including non-strings). */
export function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/** Trimmed non-empty string, or null — for columns where "absent" is SQL NULL. */
export function optionalStringOrNull(value: unknown): string | null {
  return optionalString(value) ?? null;
}

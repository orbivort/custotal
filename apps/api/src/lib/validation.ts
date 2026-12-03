// Field validation for the API.
//
// The primitives the browser and the server must agree on (email shape, the enum
// tuples, the import field lists) live in `@custotal/contracts/validation` and are
// re-exported here, so every service keeps a single import site. Only the
// server-specific guard below is defined locally — it depends on the API's error
// factories, which must never reach the SPA bundle.
import { errors } from './errors.ts';

export {
  ACCOUNT_IMPORT_FIELDS,
  CONTACT_IMPORT_FIELDS,
  CONTACT_STATUSES,
  EMAIL_MAX_LENGTH,
  INTERACTION_DIRECTIONS,
  INTERACTION_TYPES,
  STAGE_CLASSIFICATIONS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  isValidEmail,
  optionalString,
  optionalStringOrNull,
} from '@custotal/contracts/validation';

/**
 * Optimistic-concurrency guard (FR-CC-13): when the client sends the updatedAt token
 * it last saw, a mismatch means another writer changed the record -> 409. When the
 * client omits the token the check is skipped (some legacy callers do not send it).
 */
export function assertNoConflict(sentUpdatedAt: unknown, current: Date): void {
  if (typeof sentUpdatedAt === 'string' && sentUpdatedAt !== current.toISOString()) {
    throw errors.conflict();
  }
}

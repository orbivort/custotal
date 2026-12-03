// Owner-scoped write assertions for the shared collections (FR-CC-02).
//
// Contacts and accounts are readable team-wide but writable only by their
// owners: admin/manager may mutate anything, a rep only records they own, and
// readonly never reaches these functions because `requireCanEdit` rejects the
// request first. The policy itself lives in `@custotal/contracts/rbac`; this
// module only turns a failed check into the standard 403 envelope, mirroring the
// per-service `assertCanMutate` guards used by opportunities, tasks and
// interactions.
import { errors } from './errors.ts';
import { canMutateOwnerScoped } from './rbac.ts';
import type { User } from '@custotal/contracts/domain';

export const CONTACT_FORBIDDEN = 'You do not have permission to modify this contact.';
export const ACCOUNT_FORBIDDEN = 'You do not have permission to modify this account.';
export const OWNER_ASSIGNMENT_FORBIDDEN =
  'You do not have permission to assign a record to another user.';

/** Fields needed to decide who owns a contact (a row loaded with its links). */
export interface ContactOwnership {
  createdBy: string;
  accountLinks: {
    account: { ownerId: string; deletedAt: Date | null } | null;
  }[];
}

/**
 * A contact has two possible owners: whoever created it, and whoever owns each
 * account it is linked to. Soft-deleted accounts no longer confer ownership.
 */
export function contactOwnerIds(contact: ContactOwnership): string[] {
  const ownerIds = [contact.createdBy];
  for (const link of contact.accountLinks) {
    if (link.account && link.account.deletedAt === null) ownerIds.push(link.account.ownerId);
  }
  return ownerIds;
}

export function assertCanMutateOwned(
  user: User,
  ownerIds: readonly string[],
  message: string,
): void {
  if (canMutateOwnerScoped(user, ownerIds)) return;
  throw errors.forbidden(message);
}

export function assertCanMutateContact(user: User, contact: ContactOwnership): void {
  assertCanMutateOwned(user, contactOwnerIds(contact), CONTACT_FORBIDDEN);
}

/** Reps may only hand records to themselves; managers and admins may reassign. */
export function assertCanAssignOwner(user: User, ownerId: string): void {
  if (user.role !== 'rep' || ownerId === user.id) return;
  throw errors.forbidden(OWNER_ASSIGNMENT_FORBIDDEN);
}

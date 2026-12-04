// SPA-side role helpers.
//
// The policy comes from `@custotal/contracts/rbac` — the same module the API
// enforces — so a rule can only be changed in one place. What stays here is
// presentation: the human-readable labels the settings screens render, and the
// `canWrite(user)` predicate the components call with a session that may be null.
import { canEditRole, canMutateOwnerScoped } from '@custotal/contracts/rbac';
import type { Contact, Role, User } from '@custotal/contracts/domain';

export { ALL_ROLES, canMutateOwnerScoped } from '@custotal/contracts/rbac';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  manager: 'Manager',
  rep: 'Sales Rep',
  readonly: 'Read-Only',
};

/** True when the signed-in user may mutate records (admin | manager | rep). */
export function canWrite(user: User | null): boolean {
  return user !== null && canEditRole(user.role);
}

/**
 * Mirrors the API's contact guard (FR-CC-02): a contact is owned by its creator
 * and by the owner of every account it is linked to. `accounts` is the shared
 * meta index (`MetaContext.accounts`), which already carries `ownerId`.
 */
export function canMutateContact(
  user: User | null,
  contact: Pick<Contact, 'createdBy' | 'accountLinks'>,
  accounts: readonly { id: string; ownerId: string }[],
): boolean {
  if (!user) return false;
  const ownerIds = [contact.createdBy];
  for (const link of contact.accountLinks) {
    const account = accounts.find((a) => a.id === link.accountId);
    if (account) ownerIds.push(account.ownerId);
  }
  return canMutateOwnerScoped(user, ownerIds);
}

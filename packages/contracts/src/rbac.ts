// Role-based access control policy, shared by the API and the SPA.
//
// Only *policy* lives here: the rules that decide what a role may do. Presentation
// concerns (role labels, icons, ordering of the settings UI) stay in the app that
// renders them — the SPA's `src/lib/rbac.ts` re-exports this module and adds
// `ROLE_LABELS` on top.
import type { Role, User } from './domain.ts';

/** Every role, in the order the admin UI lists them. */
export const ALL_ROLES: readonly Role[] = ['rep', 'manager', 'admin', 'readonly'];

/** rep | manager | admin may mutate records; readonly cannot. */
export function canEditRole(role: Role): boolean {
  return role === 'admin' || role === 'manager' || role === 'rep';
}

/**
 * Owner-scoped visibility for opportunities, tasks, and interactions.
 * admin / manager / readonly see everything; reps only see their own.
 */
export function canViewOwnerScoped(user: User, ownerId: string): boolean {
  if (user.role === 'admin' || user.role === 'manager' || user.role === 'readonly') return true;
  return ownerId === user.id;
}

/**
 * Owner-scoped *write* permission (FR-CC-02). admin / manager may mutate any
 * record; a rep may only mutate a record they own; readonly never may.
 *
 * A record can expose more than one owner id — a contact is owned by its creator
 * *and* by whoever owns each account it is linked to — so the check passes when
 * the user owns any of them. Mirrors the per-service `assertCanMutate` guards in
 * `opportunity-service`, `task-service` and `interaction-service`.
 */
export function canMutateOwnerScoped(user: User, ownerIds: readonly string[]): boolean {
  if (user.role === 'admin' || user.role === 'manager') return true;
  if (user.role === 'readonly') return false;
  return ownerIds.includes(user.id);
}

// SPA-side role helpers.
//
// The policy comes from `@custotal/contracts/rbac` — the same module the API
// enforces — so a rule can only be changed in one place. What stays here is
// presentation: the human-readable labels the settings screens render, and the
// `canWrite(user)` predicate the components call with a session that may be null.
import { canEditRole } from '@custotal/contracts/rbac';
import type { Role, User } from '@custotal/contracts/domain';

export { ALL_ROLES } from '@custotal/contracts/rbac';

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

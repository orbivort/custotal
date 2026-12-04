// Role-based access control primitives.
//
// The policy itself lives in the shared contract (`@custotal/contracts/rbac`) so
// the API and the SPA cannot disagree about what a role may do. This module stays
// as the API-side entry point because enforcement is a server concern: middleware
// and the service layer (deny-by-default) import from here.
export {
  ALL_ROLES,
  canEditRole,
  canMutateOwnerScoped,
  canViewOwnerScoped,
} from '@custotal/contracts/rbac';

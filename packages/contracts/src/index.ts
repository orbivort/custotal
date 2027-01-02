// Barrel for `@custotal/contracts`.
//
// The subpath exports (`./domain`, `./rbac`, `./validation`) are the preferred
// entry points because they keep the dependency explicit at the call site and let
// a bundler drop what an app does not use. This root entry exists for code that
// genuinely wants the whole contract (tests, and small helper modules); prefer the
// subpaths everywhere else.
export * from './domain.ts';
export * from './rbac.ts';
export * from './validation.ts';
export * from './automation.ts';

// SPA-side validation entry point.
//
// The checks the contact form, the import wizard and the MSW handlers perform are
// the API's checks: they live in `@custotal/contracts/validation` and are
// re-exported here so the four call sites keep one import path. Do not add a
// second copy of these rules — a form that accepts an address the server rejects
// produces a 400 the user could not have avoided.
export { EMAIL_MAX_LENGTH, isValidEmail } from '@custotal/contracts/validation';

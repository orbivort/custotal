// Request-scoped facts the audit trail needs but the services do not otherwise
// take as parameters: the correlation id, the client address, and the actor.
//
// `requestId` and `ip` are properties of the HTTP request, not of the domain
// operation, so threading an extra argument through every mutating service (and
// every route that calls one) would add ~40 signatures for no behavioural gain —
// and a forgotten call site would silently break the "exactly one event per
// mutation" guarantee. An AsyncLocalStorage store keeps the context implicit but
// typed, and degrades honestly: outside a request (direct service calls, tests,
// maintenance scripts) it is simply absent and audit rows carry nulls.
import { AsyncLocalStorage } from 'node:async_hooks';

/** Identity snapshot written onto an audit row. */
export interface AuditActor {
  id?: string;
  name?: string;
  email?: string;
  /** Defaults to 'user' for interactive session actors. */
  type?: 'user' | 'automation';
  /** Access-token id for automation actors; never the token itself. */
  credentialId?: string;
}

export interface RequestIdempotency {
  key: string;
  requestHash: string;
}

export interface RequestContext {
  requestId: string | null;
  ip: string | null;
  actor: AuditActor | null;
  idempotency?: RequestIdempotency | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` (and everything it awaits) inside a fresh request context. */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** The active context, or undefined outside a request. */
export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * Binds the authenticated user to the active context. Called once per request by
 * the `bindActor` middleware; a no-op outside a request.
 */
export function setRequestActor(actor: AuditActor | null): void {
  const context = storage.getStore();
  if (context) context.actor = actor;
}

/** The actor of the active request, or null when there is none. */
export function currentActor(): AuditActor | null {
  return storage.getStore()?.actor ?? null;
}

/** Binds the automation write idempotency key for the audit insert. */
export function setRequestIdempotency(value: RequestIdempotency | null): void {
  const context = storage.getStore();
  if (context) context.idempotency = value;
}

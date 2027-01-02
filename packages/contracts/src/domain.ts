// The Custotal wire contract.
//
// This file is the single definition of the JSON shapes exchanged between the
// API (`apps/api`) and the SPA (`apps/web`). It replaces the two hand-mirrored
// copies that used to live in `packages/backend/src/types/domain.ts` and
// `packages/frontend/src/types/domain.ts`; that duplication had already drifted
// (the trash payload was declared with two collections on the server and five on
// the client).
//
// Consumers import through the declared subpaths only — `@custotal/contracts/domain`
// — never by reaching into `src/`. Pure derived types and view-model payloads
// belong here as well, as long as they describe something the API returns; UI-only
// shapes stay in the app that renders them.

export type Role = 'admin' | 'manager' | 'rep' | 'readonly';

/** An account authenticates either locally or through the configured OIDC provider. */
export type AuthMethod = 'local' | 'sso';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  authMethod: AuthMethod;
  /** True when the user holds a temporary credential that must be rotated. */
  mustChangePassword?: boolean;
}

export interface CreateUserInput {
  name: string;
  email: string;
  role: Role;
  authMethod: AuthMethod;
}

/** Admin user view adds whether an SSO account is already bound to an IdP subject. */
export interface AdminUser extends User {
  ssoLinked: boolean;
}

export type StageClassification = 'open' | 'won' | 'lost';

export interface Stage {
  id: string;
  name: string;
  order: number;
  winProbability: number;
  classification: StageClassification;
}

export interface AccountLink {
  accountId: string;
  primary: boolean;
  role: string;
}

export interface Account {
  id: string;
  name: string;
  industry?: string;
  website?: string;
  phone?: string;
  billingAddress?: string;
  ownerId: string;
  notes?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

export type ContactStatus = 'active' | 'inactive';

export interface Contact {
  id: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  company?: string;
  address?: string;
  notes?: string;
  status: ContactStatus;
  accountLinks: AccountLink[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

export type InteractionType = 'email' | 'call' | 'meeting' | 'note' | 'other';
export type InteractionDirection = 'inbound' | 'outbound';

export interface Interaction {
  id: string;
  type: InteractionType;
  dateTime: string;
  channel?: string;
  direction?: InteractionDirection;
  summary: string;
  contactId: string;
  accountId?: string;
  opportunityId?: string;
  taskId?: string;
  responsibleUserId: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

export interface Opportunity {
  id: string;
  name: string;
  contactId?: string;
  accountId: string;
  valueMinor: number;
  currency: string;
  expectedCloseDate: string;
  stageId: string;
  probability: number;
  probabilityManual: boolean;
  ownerId: string;
  description?: string;
  lossReason?: string;
  /** Instant the deal entered a won/lost stage; absent while the deal is open. */
  closedAt?: string;
  /** User who moved the deal into its closed stage. */
  closedBy?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

export interface StageHistoryEntry {
  id: string;
  opportunityId: string;
  fromStageId: string | null;
  toStageId: string;
  userId: string;
  timestamp: string;
}

export type TaskPriority = 'high' | 'medium' | 'low';
export type TaskStatus = 'open' | 'completed';

export interface Task {
  id: string;
  title: string;
  description?: string;
  dueDate?: string;
  priority: TaskPriority;
  status: TaskStatus;
  assigneeId: string;
  contactId?: string;
  accountId?: string;
  opportunityId?: string;
  completedAt?: string;
  completedBy?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

/**
 * Any record-shaped entity the API may hand back on a stale-write `409 conflict`
 * (FR-CC-13). The snapshot is the same wire DTO the matching `GET` returns.
 */
export type ConflictRecord = Account | Contact | Interaction | Opportunity | Task;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: { field: string; message: string }[];
    /** Present only on `409 conflict` raised by a stale `updatedAt` token. */
    current?: ConflictRecord;
  };
}

export type ImportEntity = 'contact' | 'account';
export type DuplicatePolicy = 'skip' | 'overwrite';

/** A saved column-to-field mapping template for the CSV import wizard. */
export interface ImportMappingTemplate {
  id: string;
  entity: ImportEntity;
  name: string;
  /** csvHeader -> canonical field key */
  mapping: Record<string, string>;
  /** Optional CSV header that contains the record owner's email. */
  ownerColumn?: string;
  createdAt: string;
  updatedAt: string;
}

/** Canonical field keys accepted by the import handlers for each entity. */
export type ContactImportFields =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'jobTitle'
  | 'company'
  | 'address'
  | 'notes'
  | 'status'
  | 'ownerEmail';
export type AccountImportFields =
  'name' | 'industry' | 'website' | 'phone' | 'billingAddress' | 'notes' | 'ownerEmail';

export interface ImportDryRunRow {
  /** 1-based row number from the original file (for error messages). */
  index: number;
  valid: boolean;
  reasons: string[];
  duplicate?: boolean;
  data: Record<string, string>;
}

export interface ImportDryRunResult {
  entity: ImportEntity;
  rows: ImportDryRunRow[];
  validCount: number;
  errorCount: number;
}

export interface ImportCommitSummary {
  entity: ImportEntity;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

/**
 * Payload returned by the admin trash list endpoint (`GET /api/admin/trash`).
 * All five collections are returned; the API's `listTrash()` selects them in a
 * single `Promise.all`.
 */
export interface TrashPayload {
  contacts: Contact[];
  accounts: Account[];
  opportunities: Opportunity[];
  tasks: Task[];
  interactions: Interaction[];
}

/** Grouped global-search totals returned alongside search results. */
export interface SearchCounts {
  contacts: number;
  accounts: number;
  opportunities: number;
  tasks: number;
  interactions: number;
}

/** Global search payload (`GET /api/search`) with per-entity totals. */
export interface SearchResults {
  contacts: Contact[];
  accounts: Account[];
  opportunities: Opportunity[];
  tasks: Task[];
  interactions: Interaction[];
  counts: SearchCounts;
}

// ---------------------------------------------------------------------------
// Server / view-model payloads shared between API services and UI components.
// Each interface documents the endpoint that returns it.
// ---------------------------------------------------------------------------

export type AppEnvironment = 'production' | 'staging' | 'development';

/** Static deployment-level facts about the instance (GET /api/health). */
export interface InstanceInfo {
  orgName: string;
  version: string;
  environment: AppEnvironment;
  hostname: string;
  allowPasswordReset: boolean;
  setupRequired: boolean;
  sso: {
    enabled: boolean;
    displayName: string;
  };
  /** Machine API/webhook capability advertised to the admin UI. */
  automation?: {
    enabled: boolean;
    webhooksEnabled: boolean;
  };
}

/** Task badge counts for the top bar (GET /api/tasks/summary). */
export interface TaskSummary {
  dueToday: number;
  overdue: number;
}

/** Account detail view (GET /api/accounts/:id). */
export interface AccountDetailPayload {
  account: Account;
  /** Account contacts, each carrying its link metadata for this account. */
  contacts: (Contact & { link?: AccountLink })[];
  opportunities: Opportunity[];
}

/** Contact export bundle (GET /api/contacts/:id/export). */
export interface ContactExportPayload {
  contact: Contact;
  interactions: Interaction[];
  opportunities: Opportunity[];
  tasks: Task[];
}

/** Opportunity detail view incl. stage history (GET /api/opportunities/:id). */
export interface OpportunityDetail extends Opportunity {
  history: StageHistoryEntry[];
}

/** Generic non-paginated list envelope used by list endpoints. */
export interface ListResult<T> {
  items: T[];
  total: number;
}

/** Paginated list envelope used by contacts/accounts/interactions endpoints. */
export interface PaginatedResult<T> extends ListResult<T> {
  page: number;
  pageSize: number;
}

/** One stage row of the pipeline report (GET /api/reports/pipeline). */
export interface PipelineReportRow {
  stageId: string;
  stageName: string;
  count: number;
  totalValue: number;
  weightedValue: number;
}

export interface PipelineReportPayload {
  rows: PipelineReportRow[];
}

export interface LossReasonBreakdown {
  reason: string;
  count: number;
}

/** Win/loss report summary (GET /api/reports/winloss). */
export interface WinLossReportPayload {
  wonCount: number;
  lostCount: number;
  wonValue: number;
  lostValue: number;
  winRate: number;
  lossReasons: LossReasonBreakdown[];
}

// ---------------------------------------------------------------------------
// Audit trail (custody P0). One append-only row per mutation, written from the
// API service layer inside the same transaction as the change it records.
// ---------------------------------------------------------------------------

/** Verb of an audited change. */
export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'restore'
  | 'purge'
  | 'stage_move'
  | 'complete'
  | 'reopen'
  | 'link_add'
  | 'link_remove'
  | 'reorder'
  | 'import'
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'password_change'
  | 'password_reset_request'
  | 'password_reset'
  | 'invite_accept';

/** Record type an audited change applies to. */
export type AuditEntity =
  | 'account'
  | 'contact'
  | 'interaction'
  | 'opportunity'
  | 'task'
  | 'stage'
  | 'user'
  | 'import'
  | 'auth'
  | 'system'
  | 'automation_client'
  | 'automation_webhook';

export type AuditActorType = 'user' | 'automation';

/**
 * One immutable audit row (GET /api/admin/audit).
 *
 * `before`/`after` are the record as the API serializes it — never the raw
 * database row, so credentials and token digests cannot appear. Auth and system
 * events carry no snapshot.
 */
export interface AuditEvent {
  id: string;
  timestamp: string;
  actorId?: string;
  /** Snapshot of the actor's name, kept so a deleted user stays attributable. */
  actorName?: string;
  /** Snapshot of the actor's email. For a failed sign-in this is the attempted address. */
  actorEmail?: string;
  /** User or non-human automation client. Existing rows are always users. */
  actorType?: AuditActorType;
  /** Automation access token id; never the token itself. */
  credentialId?: string;
  action: AuditAction;
  entity: AuditEntity;
  entityId?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  requestId?: string;
  ip?: string;
}

/** Filters accepted by the admin audit list and export endpoints. */
export interface AuditFilter {
  actorId?: string;
  entity?: AuditEntity;
  action?: AuditAction;
  /** Inclusive lower bound (ISO date or date-time). */
  from?: string;
  /** Inclusive upper bound (ISO date or date-time). */
  to?: string;
}

/** Paginated audit list (GET /api/admin/audit). */
export type AuditTrailPayload = PaginatedResult<AuditEvent>;

/** Serialisation of an audit export (GET /api/admin/audit/export). */
export type AuditExportFormat = 'csv' | 'json';

/** Archive layout version of the custody export (gateway for future changes). */
export type CustodyExportFormatVersion = 1;

/**
 * One entity inside the custody archive (GET /api/admin/export).
 *
 * `rows` includes soft-deleted records on purpose: a custody export that hid the
 * trash would not be an honest copy of the database. `deletedRows` says how many
 * of them there are.
 */
export interface CustodyExportEntitySummary {
  /** Stable machine key, also the file stem (`entities/<key>.json`). */
  key: string;
  /** Prisma model / quoted table name. */
  table: string;
  /** Human label for the admin page. */
  label: string;
  rows: number;
  deletedRows: number;
  /** Position in the foreign-key-safe restore order (1-based). */
  restoreOrder: number;
}

/** A table the archive deliberately leaves out, with the reason shown in the UI. */
export interface CustodyExportExclusion {
  table: string;
  reason: string;
}

/** Snapshot shown on the admin page before the archive is assembled. */
export interface CustodyExportSummary {
  formatVersion: CustodyExportFormatVersion;
  custotalVersion: string;
  generatedAt: string;
  entities: CustodyExportEntitySummary[];
  excluded: CustodyExportExclusion[];
  totals: {
    entities: number;
    rows: number;
    deletedRows: number;
  };
}

/** Kind of file an archive entry represents. */
export type CustodyExportFileKind = 'schema' | 'json' | 'csv' | 'manifest' | 'checksums';

/**
 * One entry in `manifest.json`. `bytes` and `sha256` describe the *uncompressed*
 * content, so they can be verified with `sha256sum -c` after unzipping.
 */
export interface CustodyExportFile {
  path: string;
  kind: CustodyExportFileKind;
  bytes: number;
  sha256: string;
  /** Data rows for JSON/CSV entries; absent for schema, manifest and checksums. */
  rows?: number;
}

/** `manifest.json` — the archive's table of contents. Last data entry, so hashes are known. */
export interface CustodyExportManifest extends CustodyExportSummary {
  exportedBy: { id: string; name: string; email: string };
  /**
   * Every entry except `manifest.json` itself and `SHA256SUMS`. `SHA256SUMS`
   * carries the hash of `manifest.json`; the manifest cannot contain its own.
   */
  files: CustodyExportFile[];
}

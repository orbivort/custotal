# n8n integration guide

Custotal integrates with the parent platform's n8n instance in two directions:

1. **Inbound** — n8n workflows call the scoped Automation API
   (`/api/automation/v1`) with OAuth2 client credentials to read and create/update
   records.
2. **Outbound** — Custotal delivers signed event webhooks to n8n webhook
   endpoints, so workflows can react to record changes.

The integration is vendor-neutral (n8n is just an HTTPS client/server) and is
disabled by default. Everything below is configured by the operator; workspace
admins manage clients and webhooks in **Admin → Automation**.

## 1. Enable the machine API

Set in `.env` (source runs) or `.env.docker` (Compose) and restart the API:

```bash
AUTOMATION_ENABLED=true
# Optional: token lifetime in seconds (60–3600, default 900).
AUTOMATION_TOKEN_TTL_SECONDS=900
```

`pnpm check:env` validates the whole automation block with the same parser the API
uses at start-up, so a bad value fails the check instead of crash-looping the API.
When enabled, `GET /api/health` advertises `automation.enabled`, and the admin UI
gains the **Automation** page.

## 2. Create a machine client

In **Admin → Automation**, create a client and choose:

- **Owner** — the human record owner automation acts on behalf of. Every write is
  attributed to the client in the audit trail, but ownership scoping uses this
  account.
- **Access mode** — `assigned` (owner-scoped, like a `rep`) or `workspace`
  (full-workspace, like a `manager`). `workspace` requires an explicit
  confirmation click in the UI.
- **Scopes** — grant the minimum set. Recommended first release: all five `:read`
  scopes plus the `:write` scopes your workflows need. There are no delete,
  admin, user, import or export scopes.

The `clientSecret` is shown exactly once. Store it in n8n's credential store; if
it leaks, rotate it (`rotate-secret` keeps the old secret valid for 24 h so you
can update workflows without downtime) and revoke the client if necessary.

### Calling the API from n8n

Use an n8n **HTTP Request** node with Generic Credential Type → OAuth2 (or set
the header manually from a credential):

```text
POST /api/automation/oauth/token
Authorization: Basic base64(clientId:clientSecret)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
```

Response: `{ "access_token": "...", "token_type": "Bearer", "expires_in": 900 }`.
Then call the scoped endpoints:

```text
GET  /api/automation/v1/opportunities?stageId=<uuid>&page=1&pageSize=50
Authorization: Bearer <access_token>
```

Writes should carry an `Idempotency-Key` header (any stable string per logical
operation) so an n8n retry after a timeout cannot create duplicates; replays
return the original result with `Idempotent-Replayed: true`.

Browse every endpoint, scope rule and error code in `docs/api.md`
(“Automation API”).

## 3. Event webhooks (Custotal → n8n)

Create a webhook endpoint in n8n (Webhook node, method POST), then in
**Admin → Automation → Webhooks** register it and pick the subscribed event types
(`account.created`, `opportunity.stage_changed`, `task.completed`, …).

Webhook delivery requires operator configuration on the Custotal side:

```bash
# HTTPS origins n8n endpoints may live on, comma-separated, origin only.
AUTOMATION_WEBHOOK_ALLOWED_ORIGINS=https://n8n.example.com
# Optional additional CIDR allowlist for self-hosted n8n on a private network.
AUTOMATION_WEBHOOK_ALLOWED_CIDRS=
# Signing keyring: comma-separated "keyId:base64" entries, 32 bytes each.
# Generate one with: openssl rand -base64 32
AUTOMATION_WEBHOOK_KEYS=primary:REPLACE_WITH_GENERATED_KEY
AUTOMATION_WEBHOOK_ACTIVE_KEY=primary
```

Security properties of delivery:

- The outbound request is pinned to the operator-allowlisted HTTPS origin; the
  IP is resolved and validated (private, loopback, link-local and metadata
  addresses are refused unless covered by `AUTOMATION_WEBHOOK_ALLOWED_CIDRS`).
- Redirects are never followed; TLS is always on.
- The body is a content-free notification
  (`{ id, type, occurredAt, resource: { type, id } }`); the workflow fetches the
  record through the read API, so no customer data rides on the webhook.

The delivery worker runs inside the API process; disable it (e.g. for probes)
with `AUTOMATION_WORKER_ENABLED=false`.

### Verifying signatures in n8n

Each delivery carries `X-Custotal-Event-Id`, `X-Custotal-Timestamp`,
`X-Custotal-Key-Id` and `X-Custotal-Signature: t=<timestamp>,v1=<base64url>`. The
signed input is `v1.<eventId>.<timestamp>.<sha256hex(body)>`, HMAC-SHA256 with the
signing secret, base64url-encoded. In an n8n Code node after the Webhook node:

```javascript
const crypto = require('crypto');

const SECRET = $env.CUSTOTAL_WEBHOOK_SECRET; // configure per deployment
const body = JSON.stringify($json.body);
const eventId = $json.headers['x-custotal-event-id'];
const timestamp = $json.headers['x-custotal-timestamp'];
const pair = $json.headers['x-custotal-signature']
  .split(',')
  .map((part) => part.split('='))
  .find(([k]) => k === 'v1');

const canonical =
  'v1.' + eventId + '.' + timestamp + '.' + crypto.createHash('sha256').update(body).digest('hex');
const expected = crypto.createHmac('sha256', SECRET).update(canonical).digest('base64url');

// Also reject timestamps older than ~5 minutes to stop replay.
if (!pair || pair[1] !== expected) {
  throw new Error('webhook signature mismatch');
}
```

## 4. Operational notes

- **Audit** — every automation write lands in the admin audit trail attributed to
  the client (`actorType: "automation"`, `credentialId` = token id) acting for its
  owner. Admin client/webhook changes are audited with the
  `automation_client`/`automation_webhook` entities.
- **Rate limits** — automation traffic is rate-limited separately from browser
  traffic (per client for reads, stricter per client for writes); a throttled
  workflow receives `429` and should back off.
- **Failures** — failed webhook deliveries retry with exponential backoff; after
  the final attempt they are listed as `dead` in **Admin → Automation** and can be
  retried by hand. Revoking a client kills its tokens immediately; revoking a
  webhook stops delivery without deleting its history.
- **Custody export** — client metadata, webhooks and deliveries are excluded from
  the custody archive; signing secrets and client secrets exist only as hashes
  inside the database.
  EOF

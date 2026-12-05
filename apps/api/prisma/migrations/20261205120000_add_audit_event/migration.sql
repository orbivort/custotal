-- Append-only audit trail (custody P0).
--
-- The table is written from the API service layer, in the same transaction as
-- the change it records. `before`/`after` hold the serialized record (the same
-- DTO the API returns), so credential material never reaches this table.
--
-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" UUID,
    "actorName" TEXT,
    "actorEmail" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "before" JSONB,
    "after" JSONB,
    "requestId" TEXT,
    "ip" TEXT,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditEvent_timestamp_idx" ON "AuditEvent"("timestamp");

-- CreateIndex
CREATE INDEX "AuditEvent_actorId_timestamp_idx" ON "AuditEvent"("actorId", "timestamp");

-- CreateIndex
CREATE INDEX "AuditEvent_entity_action_timestamp_idx" ON "AuditEvent"("entity", "action", "timestamp");

-- CreateIndex
CREATE INDEX "AuditEvent_entityId_idx" ON "AuditEvent"("entityId");

-- Append-only enforcement.
--
-- No application code updates or deletes an audit row, and this trigger makes
-- the database refuse the statement outright. Honest limit: the owning role can
-- still disable the trigger or TRUNCATE the table (the test harness TRUNCATEs
-- between suites), so this guards against application bugs and ad-hoc operator
-- mistakes rather than a hostile superuser.
CREATE OR REPLACE FUNCTION "audit_event_append_only"()
RETURNS trigger AS $$
BEGIN
    -- Deliberately no custom ERRCODE: a raised-exception code near the
    -- constraint classes would make Prisma report the violation as a foreign-key
    -- error, which is misleading. The default P0001 keeps the message intact.
    RAISE EXCEPTION 'AuditEvent is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AuditEvent_append_only"
BEFORE UPDATE OR DELETE ON "AuditEvent"
FOR EACH ROW EXECUTE FUNCTION "audit_event_append_only"();

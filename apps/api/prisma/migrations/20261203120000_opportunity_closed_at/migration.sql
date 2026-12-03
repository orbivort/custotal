-- Persist the actual close moment of a deal (FR-RA-02/04, GAP-02).
-- `expectedCloseDate` remains the forecast; `closedAt`/`closedBy` record the
-- real transition into a won/lost stage.
ALTER TABLE "Opportunity"
    ADD COLUMN "closedAt" TIMESTAMP(3),
    ADD COLUMN "closedBy" UUID;

-- Backfill: deals already sitting in a closed stage take the timestamp and
-- actor of the stage-history row that moved them there, falling back to the
-- record's own audit columns when no such transition exists (e.g. a deal
-- created directly into Won/Lost). Only closed rows are touched, so the
-- statement is safe to re-run.
UPDATE "Opportunity" o
SET
    "closedAt" = COALESCE(
        (
            SELECT h."timestamp"
            FROM "StageHistory" h
            JOIN "Stage" s ON s."id" = h."toStageId"
            WHERE h."opportunityId" = o."id" AND s."classification" <> 'open'
            ORDER BY h."timestamp" DESC
            LIMIT 1
        ),
        o."updatedAt"
    ),
    "closedBy" = COALESCE(
        (
            SELECT h."userId"
            FROM "StageHistory" h
            JOIN "Stage" s ON s."id" = h."toStageId"
            WHERE h."opportunityId" = o."id" AND s."classification" <> 'open'
            ORDER BY h."timestamp" DESC
            LIMIT 1
        ),
        o."updatedBy"
    )
WHERE o."stageId" IN (SELECT s."id" FROM "Stage" s WHERE s."classification" <> 'open');

-- CreateIndex
CREATE INDEX "Opportunity_closedAt_idx" ON "Opportunity"("closedAt");

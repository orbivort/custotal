-- Scoped machine access and signed webhook delivery for external automation.
-- Existing audit rows are human actors and receive the column defaults.

-- AlterTable
ALTER TABLE "AuditEvent"
ADD COLUMN "actorType" TEXT NOT NULL DEFAULT 'user',
ADD COLUMN "credentialId" UUID,
ADD COLUMN "idempotencyKey" TEXT,
ADD COLUMN "idempotencyRequestHash" TEXT;

-- CreateIndex
CREATE INDEX "AuditEvent_credentialId_idx" ON "AuditEvent"("credentialId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvent_actorId_idempotencyKey_key" ON "AuditEvent"("actorId", "idempotencyKey");

-- CreateTable
CREATE TABLE "AutomationClient" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "ownerId" UUID NOT NULL,
    "accessMode" TEXT NOT NULL,
    "scopes" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationClientSecret" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "clientId" UUID NOT NULL,
    "secretHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationClientSecret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationAccessToken" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tokenHash" TEXT NOT NULL,
    "clientId" UUID NOT NULL,
    "scopes" TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationAccessToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationWebhook" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "urlCiphertext" TEXT NOT NULL,
    "signingSecretCiphertext" TEXT NOT NULL,
    "events" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdBy" UUID,
    "lastDeliveryAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationWebhook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationEvent" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "type" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" UUID NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationDelivery" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "eventId" UUID NOT NULL,
    "webhookId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastStatusCode" INTEGER,
    "lastErrorCode" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AutomationClient_clientId_key" ON "AutomationClient"("clientId");

-- CreateIndex
CREATE INDEX "AutomationClient_ownerId_idx" ON "AutomationClient"("ownerId");

-- CreateIndex
CREATE INDEX "AutomationClient_status_idx" ON "AutomationClient"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationClientSecret_secretHash_key" ON "AutomationClientSecret"("secretHash");

-- CreateIndex
CREATE INDEX "AutomationClientSecret_clientId_idx" ON "AutomationClientSecret"("clientId");

-- CreateIndex
CREATE INDEX "AutomationClientSecret_expiresAt_idx" ON "AutomationClientSecret"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationAccessToken_tokenHash_key" ON "AutomationAccessToken"("tokenHash");

-- CreateIndex
CREATE INDEX "AutomationAccessToken_clientId_idx" ON "AutomationAccessToken"("clientId");

-- CreateIndex
CREATE INDEX "AutomationAccessToken_expiresAt_idx" ON "AutomationAccessToken"("expiresAt");

-- CreateIndex
CREATE INDEX "AutomationWebhook_status_idx" ON "AutomationWebhook"("status");

-- CreateIndex
CREATE INDEX "AutomationEvent_occurredAt_idx" ON "AutomationEvent"("occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationDelivery_webhookId_eventId_key" ON "AutomationDelivery"("webhookId", "eventId");

-- CreateIndex
CREATE INDEX "AutomationDelivery_status_nextAttemptAt_idx" ON "AutomationDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "AutomationDelivery_webhookId_createdAt_idx" ON "AutomationDelivery"("webhookId", "createdAt");

-- AddForeignKey
ALTER TABLE "AutomationClient" ADD CONSTRAINT "AutomationClient_ownerId_fkey"
FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationClientSecret" ADD CONSTRAINT "AutomationClientSecret_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "AutomationClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationAccessToken" ADD CONSTRAINT "AutomationAccessToken_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "AutomationClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationDelivery" ADD CONSTRAINT "AutomationDelivery_eventId_fkey"
FOREIGN KEY ("eventId") REFERENCES "AutomationEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationDelivery" ADD CONSTRAINT "AutomationDelivery_webhookId_fkey"
FOREIGN KEY ("webhookId") REFERENCES "AutomationWebhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

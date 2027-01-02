-- Keycloak OIDC SSO: one authentication authority per account, one immutable
-- external identity, absolute session bounds and single-use OIDC transactions.
--
-- The raw transaction token stays in an HttpOnly cookie; only its digest is
-- stored here. No authorization code, access token, refresh token or ID token
-- is persisted.

-- AlterTable
ALTER TABLE "User"
ADD COLUMN "authMethod" TEXT NOT NULL DEFAULT 'local',
ALTER COLUMN "passwordHash" DROP NOT NULL;

-- A local account must have a password; an SSO account must not.
ALTER TABLE "User"
ADD CONSTRAINT "User_authMethod_passwordHash_check" CHECK (
    ("authMethod" = 'local' AND "passwordHash" IS NOT NULL) OR
    ("authMethod" = 'sso' AND "passwordHash" IS NULL)
);

-- AlterTable
ALTER TABLE "Session" ADD COLUMN "absoluteExpiresAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ExternalIdentity" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastLoginAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OidcAuthFlow" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tokenHash" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "codeVerifier" TEXT NOT NULL,
    "returnTo" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OidcAuthFlow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExternalIdentity_issuer_subject_key" ON "ExternalIdentity"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalIdentity_userId_key" ON "ExternalIdentity"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "OidcAuthFlow_tokenHash_key" ON "OidcAuthFlow"("tokenHash");

-- CreateIndex
CREATE INDEX "OidcAuthFlow_expiresAt_idx" ON "OidcAuthFlow"("expiresAt");

-- AddForeignKey
ALTER TABLE "ExternalIdentity" ADD CONSTRAINT "ExternalIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

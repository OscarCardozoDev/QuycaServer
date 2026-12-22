-- CreateEnum
CREATE TYPE "LegalDocument" AS ENUM ('TERMS', 'PRIVACY');

-- CreateTable
CREATE TABLE "LegalAcceptance" (
    "uid" UUID NOT NULL,
    "credentialUid" UUID NOT NULL,
    "document" "LegalDocument" NOT NULL,
    "version" VARCHAR(20) NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalAcceptance_pkey" PRIMARY KEY ("uid")
);

-- CreateIndex
CREATE UNIQUE INDEX "LegalAcceptance_credentialUid_document_version_key" ON "LegalAcceptance"("credentialUid", "document", "version");

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Language" AS ENUM ('hi', 'ta', 'te', 'mr', 'en');

-- CreateEnum
CREATE TYPE "EnrolmentStatus" AS ENUM ('NOT_ENROLLED', 'PENDING', 'ENROLLED', 'DECLINED');

-- CreateEnum
CREATE TYPE "TrustedPersonStatus" AS ENUM ('PENDING_CONSENT', 'ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "TrustedPersonChangeStatus" AS ENUM ('PENDING', 'APPLIED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'BLOCKED');

-- CreateEnum
CREATE TYPE "TransactionStatus" AS ENUM ('COMPLETED', 'HELD', 'APPROVED', 'DECLINED', 'EXPIRED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "DecidedBy" AS ENUM ('SYSTEM', 'TRUSTED_PERSON', 'TIMEOUT');

-- CreateEnum
CREATE TYPE "DecisionMethod" AS ENUM ('VOICE', 'KEYPAD', 'API');

-- CreateEnum
CREATE TYPE "PersonType" AS ENUM ('SENIOR', 'TRUSTED_PERSON');

-- CreateEnum
CREATE TYPE "CallFlow" AS ENUM ('ENROL', 'WARNING', 'DECISION', 'STOP_RECOVER', 'STOP_LINE', 'TP_REACTIVATE');

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('QUEUED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AlertType" AS ENUM ('WARNING_NOTE', 'DECISION_RESULT', 'STOP_SWITCH', 'TRUSTED_PERSON_CHANGE');

-- CreateEnum
CREATE TYPE "ConsentSubjectType" AS ENUM ('CUSTOMER', 'TRUSTED_PERSON');

-- CreateEnum
CREATE TYPE "ApprovalPurpose" AS ENUM ('STOP_SWITCH_OFF');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVE', 'REJECT');

-- CreateEnum
CREATE TYPE "WebhookStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "IdempotencyState" AS ENUM ('IN_PROGRESS', 'COMPLETED');

-- CreateTable
CREATE TABLE "Bank" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "apiKeyHash" TEXT NOT NULL,
    "webhookUrl" TEXT,
    "webhookSecret" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankSettings" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "tpThresholdPaise" BIGINT NOT NULL DEFAULT 5000000,
    "newPayeeWindowDays" INTEGER NOT NULL DEFAULT 7,
    "warnNewPayeeCount" INTEGER NOT NULL DEFAULT 2,
    "cumulativeWindowDays" INTEGER NOT NULL DEFAULT 30,
    "cumulativeLimitPaise" BIGINT NOT NULL DEFAULT 10000000,
    "newPayeeDefinitionDays" INTEGER NOT NULL DEFAULT 30,
    "tpResponseSeconds" INTEGER NOT NULL DEFAULT 60,
    "eligibleMinAge" INTEGER NOT NULL DEFAULT 60,
    "tpChangeCoolingHours" INTEGER NOT NULL DEFAULT 24,
    "approvalValidityMinutes" INTEGER NOT NULL DEFAULT 15,
    "enabledLanguages" "Language"[] DEFAULT ARRAY['hi', 'ta', 'te', 'mr', 'en']::"Language"[],
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BankSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "externalRef" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dateOfBirth" DATE NOT NULL,
    "phoneEncrypted" TEXT NOT NULL,
    "preferredLanguage" "Language" NOT NULL,
    "enrolmentStatus" "EnrolmentStatus" NOT NULL DEFAULT 'NOT_ENROLLED',
    "stopSwitchOn" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrustedPerson" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "contactId" TEXT,
    "name" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "phoneEncrypted" TEXT NOT NULL,
    "preferredLanguage" "Language" NOT NULL,
    "status" "TrustedPersonStatus" NOT NULL DEFAULT 'PENDING_CONSENT',
    "activeFrom" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrustedPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrustedPersonChange" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "oldTpId" TEXT NOT NULL,
    "newTpId" TEXT NOT NULL,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL,
    "effectiveAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "TrustedPersonChangeStatus" NOT NULL DEFAULT 'PENDING',
    "appliedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TrustedPersonChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "phoneEncrypted" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payee" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountRef" TEXT NOT NULL,
    "firstPaidAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "payeeId" TEXT NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "riskLevel" "RiskLevel" NOT NULL,
    "status" "TransactionStatus" NOT NULL,
    "decidedBy" "DecidedBy",
    "decidedAt" TIMESTAMPTZ(3),
    "decisionMethod" "DecisionMethod",
    "decidedByRef" TEXT,
    "trustedPersonId" TEXT,
    "holdExpiresAt" TIMESTAMPTZ(3),
    "holdPausedAt" TIMESTAMPTZ(3),
    "holdRemainingMs" INTEGER,

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiskEvaluation" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "level" "RiskLevel" NOT NULL,
    "reasons" JSONB NOT NULL,
    "inputsSnapshot" JSONB NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RiskEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Call" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "transactionId" TEXT,
    "trustedPersonId" TEXT,
    "personType" "PersonType" NOT NULL,
    "flow" "CallFlow" NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'QUEUED',
    "outcome" TEXT,
    "language" "Language" NOT NULL,
    "startedAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Call_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "trustedPersonId" TEXT NOT NULL,
    "type" "AlertType" NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "readAt" TIMESTAMPTZ(3),

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "subjectType" "ConsentSubjectType" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "accepted" BOOLEAN NOT NULL,
    "method" "DecisionMethod" NOT NULL,
    "evidenceRef" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrustedPersonApproval" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "trustedPersonId" TEXT NOT NULL,
    "purpose" "ApprovalPurpose" NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "method" "DecisionMethod" NOT NULL,
    "actorRef" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TrustedPersonApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "WebhookStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "deliveredAt" TIMESTAMPTZ(3),

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "state" "IdempotencyState" NOT NULL DEFAULT 'IN_PROGRESS',
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Bank_apiKeyHash_key" ON "Bank"("apiKeyHash");

-- CreateIndex
CREATE UNIQUE INDEX "BankSettings_bankId_key" ON "BankSettings"("bankId");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_bankId_externalRef_key" ON "Customer"("bankId", "externalRef");

-- CreateIndex
CREATE INDEX "TrustedPerson_customerId_status_idx" ON "TrustedPerson"("customerId", "status");

-- CreateIndex
CREATE INDEX "TrustedPersonChange_status_effectiveAt_idx" ON "TrustedPersonChange"("status", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "Payee_customerId_accountRef_key" ON "Payee"("customerId", "accountRef");

-- CreateIndex
CREATE INDEX "Transaction_customerId_createdAt_idx" ON "Transaction"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "Transaction_status_holdExpiresAt_idx" ON "Transaction"("status", "holdExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_bankId_idempotencyKey_key" ON "Transaction"("bankId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "RiskEvaluation_transactionId_key" ON "RiskEvaluation"("transactionId");

-- CreateIndex
CREATE INDEX "Call_customerId_createdAt_idx" ON "Call"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "ConsentRecord_subjectType_subjectId_idx" ON "ConsentRecord"("subjectType", "subjectId");

-- CreateIndex
CREATE INDEX "AuditLog_bankId_entityId_idx" ON "AuditLog"("bankId", "entityId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_status_idx" ON "WebhookDelivery"("status");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_bankId_key_key" ON "IdempotencyRecord"("bankId", "key");

-- AddForeignKey
ALTER TABLE "BankSettings" ADD CONSTRAINT "BankSettings_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustedPerson" ADD CONSTRAINT "TrustedPerson_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustedPersonChange" ADD CONSTRAINT "TrustedPersonChange_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payee" ADD CONSTRAINT "Payee_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_payeeId_fkey" FOREIGN KEY ("payeeId") REFERENCES "Payee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RiskEvaluation" ADD CONSTRAINT "RiskEvaluation_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_trustedPersonId_fkey" FOREIGN KEY ("trustedPersonId") REFERENCES "TrustedPerson"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustedPersonApproval" ADD CONSTRAINT "TrustedPersonApproval_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustedPersonApproval" ADD CONSTRAINT "TrustedPersonApproval_trustedPersonId_fkey" FOREIGN KEY ("trustedPersonId") REFERENCES "TrustedPerson"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written constraints (not expressible in Prisma schema)
-- ---------------------------------------------------------------------------

-- Only one ACTIVE trusted person per customer.
CREATE UNIQUE INDEX "TrustedPerson_one_active_per_customer"
  ON "TrustedPerson" ("customerId") WHERE "status" = 'ACTIVE';

-- Only one PENDING trusted-person change per customer.
CREATE UNIQUE INDEX "TrustedPersonChange_one_pending_per_customer"
  ON "TrustedPersonChange" ("customerId") WHERE "status" = 'PENDING';

-- Money must be positive.
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_amount_positive" CHECK ("amountPaise" > 0);

-- AuditLog is append-only: reject UPDATE and DELETE. (TRUNCATE is still allowed for dev reset / tests.)
CREATE OR REPLACE FUNCTION saavdhan_audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only (% rejected)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AuditLog_append_only"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION saavdhan_audit_append_only();

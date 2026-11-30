-- AlterTable
ALTER TABLE "Bank" ADD COLUMN     "callerId" TEXT NOT NULL DEFAULT 'Bank (Official)';

-- AlterTable
ALTER TABLE "BankSettings" ADD COLUMN     "voiceOverrides" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "Officer" (
    "id" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Officer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Officer_email_key" ON "Officer"("email");

-- AddForeignKey
ALTER TABLE "Officer" ADD CONSTRAINT "Officer_bankId_fkey" FOREIGN KEY ("bankId") REFERENCES "Bank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


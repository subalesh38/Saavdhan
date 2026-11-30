-- CreateEnum
CREATE TYPE "Speaker" AS ENUM ('SYSTEM', 'PERSON');

-- CreateEnum
CREATE TYPE "SpeechQuality" AS ENUM ('OK', 'LOW', 'NOISE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AlertType" ADD VALUE 'PAYMENT_BLOCKED';
ALTER TYPE "AlertType" ADD VALUE 'RECOVERY_LIST';

-- CreateTable
CREATE TABLE "CallTurn" (
    "id" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "speaker" "Speaker" NOT NULL,
    "key" TEXT,
    "stepKey" TEXT,
    "text" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "method" TEXT,
    "intent" TEXT,
    "noSpeechProb" DOUBLE PRECISION,
    "avgLogprob" DOUBLE PRECISION,
    "durationSec" DOUBLE PRECISION,
    "quality" "SpeechQuality",
    "fallbackNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CallTurn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CallTurn_callId_index_key" ON "CallTurn"("callId", "index");

-- AddForeignKey
ALTER TABLE "CallTurn" ADD CONSTRAINT "CallTurn_callId_fkey" FOREIGN KEY ("callId") REFERENCES "Call"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


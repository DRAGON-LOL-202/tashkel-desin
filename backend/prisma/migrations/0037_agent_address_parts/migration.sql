-- AlterTable
ALTER TABLE "AgentOrder"
  ADD COLUMN "customerGovernorate" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "customerArea" TEXT NOT NULL DEFAULT '';

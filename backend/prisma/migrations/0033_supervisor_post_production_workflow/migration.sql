-- Add post-production accountant handoff and post-execution edit/cancel flags to SalesOrder
ALTER TABLE "SalesOrder" ADD COLUMN "sentToAccountantAt" TIMESTAMP(3);
ALTER TABLE "SalesOrder" ADD COLUMN "sentToAccountantById" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "editFlagged" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SalesOrder" ADD COLUMN "editNote" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "editFlaggedAt" TIMESTAMP(3);
ALTER TABLE "SalesOrder" ADD COLUMN "editFlaggedById" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "cancelFlagged" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SalesOrder" ADD COLUMN "cancelFlagReason" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN "cancelFlaggedAt" TIMESTAMP(3);
ALTER TABLE "SalesOrder" ADD COLUMN "cancelFlaggedById" TEXT;

-- Backfill sentToAccountantAt ONLY for manual orders or orders already shipped/delivered/returned.
-- Existing EXECUTED agent orders wait for Girls' Supervisor handoff to Accountant.
UPDATE "SalesOrder"
SET "sentToAccountantAt" = COALESCE("shippedAt", "deliveredAt", "updatedAt")
WHERE "source" = 'MANUAL' OR "status" IN ('SHIPPED', 'DELIVERED', 'RETURNED');

CREATE INDEX "SalesOrder_sentToAccountantAt_idx" ON "SalesOrder"("sentToAccountantAt");

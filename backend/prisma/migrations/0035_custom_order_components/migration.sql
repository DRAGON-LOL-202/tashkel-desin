-- Allow custom (non-inventory) components inside order box contents with optional customPrice
ALTER TABLE "AgentOrderLineComponent"
  ALTER COLUMN "itemId" DROP NOT NULL,
  ADD COLUMN "customName" TEXT,
  ADD COLUMN "customPrice" DECIMAL(12,2);

ALTER TABLE "SalesOrderComponent"
  ALTER COLUMN "itemId" DROP NOT NULL,
  ADD COLUMN "customName" TEXT,
  ADD COLUMN "customPrice" DECIMAL(12,2);

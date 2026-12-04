ALTER TABLE "AgentOrder"
  ADD COLUMN "postponedTo" VARCHAR(10),
  ADD COLUMN "postponedAt" TIMESTAMP(3),
  ADD COLUMN "postponedById" TEXT;

ALTER TABLE "SalesOrder"
  ADD COLUMN "postponedTo" VARCHAR(10),
  ADD COLUMN "postponedAt" TIMESTAMP(3),
  ADD COLUMN "postponedById" TEXT;

CREATE INDEX "AgentOrder_postponedTo_idx" ON "AgentOrder"("postponedTo");
CREATE INDEX "SalesOrder_postponedTo_idx" ON "SalesOrder"("postponedTo");

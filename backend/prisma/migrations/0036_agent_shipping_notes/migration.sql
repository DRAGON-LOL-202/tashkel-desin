-- Add shipping notes field on AgentOrder (hidden from waybill, reserved for shipping Excel export)
ALTER TABLE "AgentOrder" ADD COLUMN "shippingNotes" TEXT NOT NULL DEFAULT '';

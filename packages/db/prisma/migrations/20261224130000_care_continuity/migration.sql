-- Billing never stands between a hospital and its patients: the operator's promise of more time, and the hand-over window after an account closes.

-- Extra time an operator gave a hospital that still owes an invoice. The hourly billing run leaves the account alone until then.
ALTER TABLE "platform"."tenants" ADD COLUMN "billing_grace_until" TIMESTAMPTZ(3);
ALTER TABLE "platform"."tenants" ADD COLUMN "billing_grace_reason" TEXT;
-- A closed hospital's organization admin can still sign in, only to read and download its records, until this moment.
-- Hospitals closed before this change stay as they are (no window) until an operator opens one.
ALTER TABLE "platform"."tenants" ADD COLUMN "handover_until" TIMESTAMPTZ(3);

-- Extra time always says why, and a hand-over window only exists on a closed account.
ALTER TABLE "platform"."tenants" ADD CONSTRAINT "tenants_billing_grace_chk" CHECK (("billing_grace_until" IS NULL) = ("billing_grace_reason" IS NULL));
ALTER TABLE "platform"."tenants" ADD CONSTRAINT "tenants_handover_chk" CHECK ("handover_until" IS NULL OR "status" = 'CLOSED');

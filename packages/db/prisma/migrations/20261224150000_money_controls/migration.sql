-- Money controls: every rupee is counted on the day and by the tender it was received, once; a request sent twice has one effect; a closed day
-- stays closed; a discount above the hospital's ceiling needs a second person; and the final bill of a stay belongs to the billing desk.
--
-- What happens to records that already exist
--  * A deposit used on a bill was posted as a CASH payment with the reference "Adjusted from Advance: ...". The deposit itself was never in the
--    day's collections. Those payment rows are kept exactly as they were written (method CASH, same time, same reference) and are labelled
--    kind = 'ADVANCE'. From now on collections and reports count the deposit on the day it was received and skip rows of kind 'ADVANCE'.
--  * Days that were already closed are not touched: the expected cash, the counted cash and the total stay as the person who closed them saw
--    them. They are marked basis = 'PAYMENTS_ONLY', and the screen says that such a day was closed before deposits were counted.
--  * Where such a payment names one deposit receipt, the link is written to advance_allocations. Where it names several, the split was never
--    recorded, so none is invented.

-- The value is only named here. PostgreSQL does not allow it to be used in the transaction that adds it.
ALTER TYPE "hms"."PaymentMethod" ADD VALUE IF NOT EXISTS 'ADVANCE';

-- Row security applies to the table owner too. It is lifted for the owner only while existing rows are labelled, and put back below.
ALTER TABLE "hms"."payments" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."refunds" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."patient_advances" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."daily_closings" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."invoices" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."invoice_lines" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."dispenses" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."sale_returns" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admissions" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."audit_logs" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."branches" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."pos_shifts" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."payment_links" NO FORCE ROW LEVEL SECURITY;

-- ═════════ Invoices ═════════
-- What came off a bill without money arriving: goods returned before they were paid for, tax the payer deducted, an amount written off (one row
-- each in invoice_credits). Money handed back stays in refunded_paise. Due = total - credited - paid.
ALTER TABLE "hms"."invoices" ADD COLUMN "credited_paise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hms"."invoices" ADD COLUMN "discount_reason" TEXT;
ALTER TABLE "hms"."invoices" ADD COLUMN "discount_approved_by" UUID;
-- The part of the discount nobody decided at the desk: a health card, a package. Reports on discounts leave it out.
ALTER TABLE "hms"."invoices" ADD COLUMN "agreed_paise" INTEGER NOT NULL DEFAULT 0;
UPDATE "hms"."invoices" SET "agreed_paise" = "discount_paise" WHERE "note" = 'Covered by health card' AND "discount_paise" > 0;
ALTER TABLE "hms"."invoices" ADD CONSTRAINT "invoices_agreed_chk" CHECK ("agreed_paise" BETWEEN 0 AND "discount_paise");
ALTER TABLE "hms"."invoices" ADD COLUMN "voided_by" UUID;
ALTER TABLE "hms"."invoices" ADD COLUMN "void_reason" TEXT;
UPDATE "hms"."invoices" SET "discount_reason" = CASE WHEN "note" = 'Covered by health card' THEN "note" ELSE 'Given before reasons were recorded' END WHERE "discount_paise" > 0;
ALTER TABLE "hms"."invoices" ADD CONSTRAINT "invoices_discount_reason_chk" CHECK ("discount_paise" = 0 OR length(btrim(coalesce("discount_reason", ''))) >= 3);
ALTER TABLE "hms"."invoices" ADD CONSTRAINT "invoices_credited_chk" CHECK ("credited_paise" >= 0 AND "paid_paise" + "credited_paise" <= "total_paise");

-- ═════════ Payments and refunds ═════════
ALTER TABLE "hms"."payments" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'RECEIVED';
ALTER TABLE "hms"."payments" ADD COLUMN "branch_id" UUID;
ALTER TABLE "hms"."payments" ADD COLUMN "business_date" DATE;
ALTER TABLE "hms"."payments" ADD COLUMN "shift_id" UUID;
UPDATE "hms"."payments" p SET "branch_id" = i."branch_id", "business_date" = (p."received_at" AT TIME ZONE 'Asia/Kolkata')::date FROM "hms"."invoices" i WHERE i."id" = p."invoice_id";
ALTER TABLE "hms"."payments" ALTER COLUMN "branch_id" SET NOT NULL;
ALTER TABLE "hms"."payments" ALTER COLUMN "business_date" SET NOT NULL;
ALTER TABLE "hms"."payments" ALTER COLUMN "business_date" SET DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date);
CREATE UNIQUE INDEX "payments_tenant_id_id_key" ON "hms"."payments"("tenant_id", "id");
CREATE INDEX "payments_tenant_id_branch_id_business_date_idx" ON "hms"."payments"("tenant_id", "branch_id", "business_date");
CREATE INDEX "payments_tenant_id_shift_id_idx" ON "hms"."payments"("tenant_id", "shift_id");
ALTER TABLE "hms"."payments" ADD CONSTRAINT "payments_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."payments" ADD CONSTRAINT "payments_tenant_id_shift_id_fkey" FOREIGN KEY ("tenant_id", "shift_id") REFERENCES "hms"."pos_shifts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."refunds" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'PAID_OUT';
ALTER TABLE "hms"."refunds" ADD COLUMN "branch_id" UUID;
ALTER TABLE "hms"."refunds" ADD COLUMN "business_date" DATE;
ALTER TABLE "hms"."refunds" ADD COLUMN "shift_id" UUID;
UPDATE "hms"."refunds" p SET "branch_id" = i."branch_id", "business_date" = (p."created_at" AT TIME ZONE 'Asia/Kolkata')::date FROM "hms"."invoices" i WHERE i."id" = p."invoice_id";
ALTER TABLE "hms"."refunds" ALTER COLUMN "branch_id" SET NOT NULL;
ALTER TABLE "hms"."refunds" ALTER COLUMN "business_date" SET NOT NULL;
ALTER TABLE "hms"."refunds" ALTER COLUMN "business_date" SET DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date);
CREATE UNIQUE INDEX "refunds_tenant_id_id_key" ON "hms"."refunds"("tenant_id", "id");
CREATE INDEX "refunds_tenant_id_branch_id_business_date_idx" ON "hms"."refunds"("tenant_id", "branch_id", "business_date");
CREATE INDEX "refunds_tenant_id_shift_id_idx" ON "hms"."refunds"("tenant_id", "shift_id");
ALTER TABLE "hms"."refunds" ADD CONSTRAINT "refunds_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."refunds" ADD CONSTRAINT "refunds_tenant_id_shift_id_fkey" FOREIGN KEY ("tenant_id", "shift_id") REFERENCES "hms"."pos_shifts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A cheque that comes back is a second row with the opposite amount, so the first one is never rewritten.
ALTER TABLE "hms"."payments" ADD COLUMN "reverses_id" UUID;
ALTER TABLE "hms"."payments" ADD COLUMN "cheque_status" TEXT;
ALTER TABLE "hms"."payments" ADD COLUMN "cheque_decided_by" UUID;
ALTER TABLE "hms"."payments" ADD COLUMN "cheque_decided_at" TIMESTAMPTZ(3);
CREATE UNIQUE INDEX "payments_tenant_id_reverses_id_key" ON "hms"."payments"("tenant_id", "reverses_id");
ALTER TABLE "hms"."payments" ADD CONSTRAINT "payments_tenant_id_reverses_id_fkey" FOREIGN KEY ("tenant_id", "reverses_id") REFERENCES "hms"."payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
UPDATE "hms"."payments" SET "kind" = 'ADVANCE' WHERE "method" = 'CASH' AND "reference" LIKE 'Adjusted from Advance: ADV-%';
-- Cheques taken before clearing was tracked: nobody recorded whether they cleared, and refunds on them worked. They stay unmarked.
ALTER TABLE "hms"."payments" DROP CONSTRAINT "payments_amount_chk";
ALTER TABLE "hms"."payments" ADD CONSTRAINT "payments_amount_chk" CHECK (("amount_paise" > 0 AND "reverses_id" IS NULL) OR ("amount_paise" < 0 AND "reverses_id" IS NOT NULL));
ALTER TABLE "hms"."payments" ADD CONSTRAINT "payments_kind_chk" CHECK ("kind" IN ('RECEIVED', 'ADVANCE') AND ("kind" = 'ADVANCE' OR "method"::text <> 'ADVANCE') AND ("cheque_status" IS NULL OR ("method"::text = 'CHEQUE' AND "cheque_status" IN ('PENDING', 'CLEARED', 'BOUNCED'))));
ALTER TABLE "hms"."refunds" ADD COLUMN "other_method_reason" TEXT;
ALTER TABLE "hms"."refunds" ADD CONSTRAINT "refunds_kind_chk" CHECK (("kind" = 'PAID_OUT' AND "method"::text <> 'ADVANCE') OR ("kind" = 'TO_ADVANCE' AND "method"::text = 'ADVANCE'));
-- The drawer a payment went into: the shift of the sale it was taken with. Payments taken later at another desk were not in that drawer.
UPDATE "hms"."payments" p SET "shift_id" = d."shift_id" FROM "hms"."dispenses" d WHERE d."invoice_id" = p."invoice_id" AND d."shift_id" IS NOT NULL AND p."received_at" <= d."created_at" + interval '1 minute';
UPDATE "hms"."refunds" r SET "shift_id" = (SELECT s."id" FROM "hms"."pos_shifts" s WHERE s."tenant_id" = r."tenant_id" AND s."branch_id" = r."branch_id" AND s."opened_by" = r."created_by" AND r."created_at" >= s."opened_at" AND (s."closed_at" IS NULL OR r."created_at" <= s."closed_at") ORDER BY s."opened_at" DESC LIMIT 1)
  WHERE r."reason" LIKE 'Sale return RET-%';

-- ═════════ Deposits ═════════
ALTER TABLE "hms"."patient_advances" ADD COLUMN "branch_id" UUID;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "admission_id" UUID;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "applied_paise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "refunded_paise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "business_date" DATE;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "external_id" TEXT;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "cheque_status" TEXT;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "cheque_decided_by" UUID;
ALTER TABLE "hms"."patient_advances" ADD COLUMN "cheque_decided_at" TIMESTAMPTZ(3);
-- The branch was not recorded before. The hospital's main branch is the only one that always existed.
UPDATE "hms"."patient_advances" a SET "branch_id" = (SELECT b."id" FROM "hms"."branches" b WHERE b."tenant_id" = a."tenant_id" ORDER BY b."is_main" DESC, b."created_at" LIMIT 1),
  "applied_paise" = a."amount_paise" - a."balance_paise", "business_date" = (a."created_at" AT TIME ZONE 'Asia/Kolkata')::date;
ALTER TABLE "hms"."patient_advances" ALTER COLUMN "branch_id" SET NOT NULL;
ALTER TABLE "hms"."patient_advances" ALTER COLUMN "business_date" SET NOT NULL;
ALTER TABLE "hms"."patient_advances" ALTER COLUMN "business_date" SET DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date);
ALTER TABLE "hms"."patient_advances" ADD CONSTRAINT "patient_advances_balance_chk" CHECK ("applied_paise" >= 0 AND "refunded_paise" >= 0 AND "balance_paise" = "amount_paise" - "applied_paise" - "refunded_paise"
  AND "method"::text <> 'ADVANCE' AND ("cheque_status" IS NULL OR ("method"::text = 'CHEQUE' AND "cheque_status" IN ('PENDING', 'CLEARED', 'BOUNCED'))));
CREATE UNIQUE INDEX "patient_advances_tenant_id_external_id_key" ON "hms"."patient_advances"("tenant_id", "external_id");
CREATE INDEX "patient_advances_tenant_id_branch_id_business_date_idx" ON "hms"."patient_advances"("tenant_id", "branch_id", "business_date");
ALTER TABLE "hms"."patient_advances" ADD CONSTRAINT "patient_advances_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."patient_advances" ADD CONSTRAINT "patient_advances_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Money given back from a deposit. CHEQUE_RETURNED: the cheque the deposit was made with did not clear, so nothing was handed over.
CREATE TABLE "hms"."advance_refunds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "voucher_no" TEXT NOT NULL,
    "advance_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PAID_OUT',
    "amount_paise" INTEGER NOT NULL,
    "method" "hms"."PaymentMethod" NOT NULL,
    "reason" TEXT NOT NULL,
    "other_method_reason" TEXT,
    "reference" TEXT,
    "business_date" DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advance_refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "advance_refunds_chk" CHECK ("amount_paise" > 0 AND length(btrim("reason")) >= 3 AND "kind" IN ('PAID_OUT', 'CHEQUE_RETURNED') AND "method"::text <> 'ADVANCE')
);
CREATE UNIQUE INDEX "advance_refunds_tenant_id_id_key" ON "hms"."advance_refunds"("tenant_id", "id");
CREATE UNIQUE INDEX "advance_refunds_tenant_id_voucher_no_key" ON "hms"."advance_refunds"("tenant_id", "voucher_no");
CREATE INDEX "advance_refunds_tenant_id_advance_id_idx" ON "hms"."advance_refunds"("tenant_id", "advance_id");
CREATE INDEX "advance_refunds_tenant_id_branch_id_business_date_idx" ON "hms"."advance_refunds"("tenant_id", "branch_id", "business_date");
ALTER TABLE "hms"."advance_refunds" ADD CONSTRAINT "advance_refunds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."advance_refunds" ADD CONSTRAINT "advance_refunds_tenant_id_advance_id_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "hms"."patient_advances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."advance_refunds" ADD CONSTRAINT "advance_refunds_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Which deposit paid which bill. Negative when a refund or a returned cheque puts the money back on the deposit.
CREATE TABLE "hms"."advance_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "advance_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "payment_id" UUID,
    "refund_id" UUID,
    "amount_paise" INTEGER NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advance_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "advance_allocations_chk" CHECK ("amount_paise" <> 0 AND num_nonnulls("payment_id", "refund_id") = 1 AND ("refund_id" IS NULL OR "amount_paise" < 0))
);
CREATE UNIQUE INDEX "advance_allocations_tenant_id_id_key" ON "hms"."advance_allocations"("tenant_id", "id");
CREATE INDEX "advance_allocations_tenant_id_advance_id_idx" ON "hms"."advance_allocations"("tenant_id", "advance_id");
CREATE INDEX "advance_allocations_tenant_id_invoice_id_idx" ON "hms"."advance_allocations"("tenant_id", "invoice_id");
ALTER TABLE "hms"."advance_allocations" ADD CONSTRAINT "advance_allocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."advance_allocations" ADD CONSTRAINT "advance_allocations_tenant_id_advance_id_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "hms"."patient_advances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."advance_allocations" ADD CONSTRAINT "advance_allocations_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."advance_allocations" ADD CONSTRAINT "advance_allocations_tenant_id_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "hms"."payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."advance_allocations" ADD CONSTRAINT "advance_allocations_tenant_id_refund_id_fkey" FOREIGN KEY ("tenant_id", "refund_id") REFERENCES "hms"."refunds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
INSERT INTO "hms"."advance_allocations" ("id", "tenant_id", "advance_id", "invoice_id", "payment_id", "amount_paise", "created_by", "created_at")
  SELECT gen_random_uuid(), p."tenant_id", a."id", p."invoice_id", p."id", p."amount_paise", p."received_by", p."received_at"
  FROM "hms"."payments" p JOIN "hms"."patient_advances" a ON a."tenant_id" = p."tenant_id" AND a."receipt_no" = substr(p."reference", length('Adjusted from Advance: ') + 1)
  WHERE p."kind" = 'ADVANCE' AND position(',' IN p."reference") = 0;

-- ═════════ Day closing ═════════
ALTER TABLE "hms"."daily_closings" ADD COLUMN "basis" TEXT NOT NULL DEFAULT 'PAYMENTS_ONLY';
ALTER TABLE "hms"."daily_closings" ADD COLUMN "expected" JSONB;
ALTER TABLE "hms"."daily_closings" ADD COLUMN "counted" JSONB;
ALTER TABLE "hms"."daily_closings" ADD COLUMN "open_shifts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hms"."daily_closings" ADD COLUMN "reopened_at" TIMESTAMPTZ(3);
ALTER TABLE "hms"."daily_closings" ADD COLUMN "reopened_by" UUID;
ALTER TABLE "hms"."daily_closings" ADD COLUMN "reopen_reason" TEXT;
-- On a day when more cash was handed back than taken, the expected cash is below zero. That is a fact to record, not an error.
ALTER TABLE "hms"."daily_closings" DROP CONSTRAINT "daily_closings_chk";
ALTER TABLE "hms"."daily_closings" ADD CONSTRAINT "daily_closings_chk" CHECK ("counted_cash_paise" >= 0 AND "basis" IN ('PAYMENTS_ONLY', 'ALL_MONEY')
  AND (("reopened_at" IS NULL AND "reopened_by" IS NULL) OR ("reopened_at" IS NOT NULL AND length(btrim(coalesce("reopen_reason", ''))) >= 10)));
-- A day is closed once at a time. A reopened closing stays on record beside the one that replaces it.
DROP INDEX "hms"."daily_closings_tenant_id_branch_id_date_key";
CREATE UNIQUE INDEX "daily_closings_one_open" ON "hms"."daily_closings"("tenant_id", "branch_id", "date") WHERE "reopened_at" IS NULL;
CREATE INDEX "daily_closings_tenant_id_branch_id_date_idx" ON "hms"."daily_closings"("tenant_id", "branch_id", "date");

-- Money is always posted to an open day: after a branch closes its day, the next rupee belongs to the next one. The shared lock makes a closing
-- wait for postings under way, and a posting wait for a closing under way, so nothing falls between the two.
CREATE FUNCTION "hms"."post_on_open_day"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('day:' || NEW.tenant_id || ':' || NEW.branch_id, 0));
  WHILE EXISTS (SELECT 1 FROM hms.daily_closings c WHERE c.tenant_id = NEW.tenant_id AND c.branch_id = NEW.branch_id AND c.date = NEW.business_date AND c.reopened_at IS NULL) LOOP
    NEW.business_date := NEW.business_date + 1;
  END LOOP;
  RETURN NEW;
END $$;
GRANT EXECUTE ON FUNCTION "hms"."post_on_open_day"() TO "hms_app";
CREATE TRIGGER "post_on_open_day" BEFORE INSERT ON "hms"."payments" FOR EACH ROW EXECUTE FUNCTION "hms"."post_on_open_day"();
CREATE TRIGGER "post_on_open_day" BEFORE INSERT ON "hms"."refunds" FOR EACH ROW EXECUTE FUNCTION "hms"."post_on_open_day"();
CREATE TRIGGER "post_on_open_day" BEFORE INSERT ON "hms"."patient_advances" FOR EACH ROW EXECUTE FUNCTION "hms"."post_on_open_day"();
CREATE TRIGGER "post_on_open_day" BEFORE INSERT ON "hms"."advance_refunds" FOR EACH ROW EXECUTE FUNCTION "hms"."post_on_open_day"();

-- ═════════ A request sent twice has one effect ═════════
CREATE TABLE "hms"."idempotency_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "status" INTEGER,
    "response" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "idempotency_keys_chk" CHECK (length("key") BETWEEN 8 AND 100)
);
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_id_key" ON "hms"."idempotency_keys"("tenant_id", "id");
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_key_key" ON "hms"."idempotency_keys"("tenant_id", "key");
CREATE INDEX "idempotency_keys_tenant_id_expires_at_idx" ON "hms"."idempotency_keys"("tenant_id", "expires_at");
ALTER TABLE "hms"."idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Discounts above the ceiling ═════════
CREATE TABLE "hms"."discount_approvals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "context" TEXT NOT NULL,
    "patient_id" UUID,
    "customer_name" TEXT,
    "subtotal_paise" INTEGER NOT NULL,
    "discount_paise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "used_at" TIMESTAMPTZ(3),
    "invoice_id" UUID,

    CONSTRAINT "discount_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "discount_approvals_chk" CHECK ("context" IN ('BILL', 'POS', 'IPD') AND "subtotal_paise" >= 0 AND "discount_paise" >= 0 AND "discount_paise" <= "subtotal_paise" AND length(btrim("reason")) >= 3
      AND "status" IN ('PENDING', 'APPROVED', 'REFUSED', 'USED', 'CANCELLED') AND ("status" IN ('PENDING', 'CANCELLED') OR "decided_by" IS NOT NULL)
      -- Nobody approves their own discount, whatever the software above this line does.
      AND ("decided_by" IS NULL OR "decided_by" <> "requested_by"))
);
CREATE UNIQUE INDEX "discount_approvals_tenant_id_id_key" ON "hms"."discount_approvals"("tenant_id", "id");
CREATE INDEX "discount_approvals_tenant_id_branch_id_status_idx" ON "hms"."discount_approvals"("tenant_id", "branch_id", "status");
ALTER TABLE "hms"."discount_approvals" ADD CONSTRAINT "discount_approvals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."discount_approvals" ADD CONSTRAINT "discount_approvals_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."discount_approvals" ADD CONSTRAINT "discount_approvals_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."discount_approvals" ADD CONSTRAINT "discount_approvals_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Online money that no bill could take ═════════
CREATE TABLE "hms"."unmatched_payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "invoice_id" UUID,
    "patient_id" UUID,
    "gateway_payment_id" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "method" "hms"."PaymentMethod",
    "cause" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "applied_paise" INTEGER NOT NULL DEFAULT 0,
    "advance_id" UUID,
    "payment_id" UUID,

    CONSTRAINT "unmatched_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "unmatched_payments_chk" CHECK ("amount_paise" > 0 AND "cause" IN ('MORE_THAN_DUE', 'BILL_VOID', 'BILL_REFUNDED', 'LINK_NOT_FOUND', 'NOT_RECORDED') AND "status" IN ('OPEN', 'RESOLVED')
      AND (("status" = 'OPEN' AND "resolution" IS NULL) OR ("status" = 'RESOLVED' AND "resolution" IN ('APPLIED', 'DEPOSIT', 'REFUNDED') AND "resolved_by" IS NOT NULL AND "resolved_at" IS NOT NULL AND length(btrim(coalesce("note", ''))) >= 3)))
);
CREATE UNIQUE INDEX "unmatched_payments_tenant_id_id_key" ON "hms"."unmatched_payments"("tenant_id", "id");
CREATE UNIQUE INDEX "unmatched_payments_tenant_id_gateway_payment_id_key" ON "hms"."unmatched_payments"("tenant_id", "gateway_payment_id");
CREATE INDEX "unmatched_payments_tenant_id_branch_id_status_idx" ON "hms"."unmatched_payments"("tenant_id", "branch_id", "status");
ALTER TABLE "hms"."unmatched_payments" ADD CONSTRAINT "unmatched_payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."unmatched_payments" ADD CONSTRAINT "unmatched_payments_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."unmatched_payments" ADD CONSTRAINT "unmatched_payments_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."unmatched_payments" ADD CONSTRAINT "unmatched_payments_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."unmatched_payments" ADD CONSTRAINT "unmatched_payments_tenant_id_advance_id_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "hms"."patient_advances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."unmatched_payments" ADD CONSTRAINT "unmatched_payments_tenant_id_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "hms"."payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- These were only visible in the audit trail until now. How each was dealt with was not recorded, so all of them start as open.
INSERT INTO "hms"."unmatched_payments" ("id", "tenant_id", "branch_id", "invoice_id", "patient_id", "gateway_payment_id", "amount_paise", "cause", "received_at")
  SELECT gen_random_uuid(), x."tenant_id", i."branch_id", i."id", i."patient_id", x.gid, x.amt, 'NOT_RECORDED', x."created_at"
  FROM (SELECT DISTINCT ON ("tenant_id", "meta"->>'gatewayPaymentId') "tenant_id", "entity_id", "meta"->>'gatewayPaymentId' AS gid, ("meta"->>'amountPaise')::int AS amt, "created_at" FROM "hms"."audit_logs"
        WHERE "action" = 'payment.unmatched' AND "meta"->>'gatewayPaymentId' IS NOT NULL AND ("meta"->>'amountPaise') ~ '^[1-9][0-9]{0,8}$' ORDER BY "tenant_id", "meta"->>'gatewayPaymentId', "created_at") x
  JOIN "hms"."invoices" i ON i."tenant_id" = x."tenant_id" AND i."id"::text = x."entity_id";

-- ═════════ The bill of an inpatient stay ═════════
-- OPEN while the patient is in; PENDING once discharged until the desk raises the final bill; then BILLED, or NOTHING_TO_BILL.
ALTER TABLE "hms"."admissions" ADD COLUMN "bill_status" TEXT NOT NULL DEFAULT 'OPEN';
UPDATE "hms"."admissions" SET "bill_status" = CASE WHEN "invoice_id" IS NOT NULL THEN 'BILLED' ELSE 'NOTHING_TO_BILL' END WHERE "status" <> 'ADMITTED';
ALTER TABLE "hms"."admissions" ADD CONSTRAINT "admissions_bill_status_chk" CHECK ("bill_status" IN ('OPEN', 'PENDING', 'BILLED', 'NOTHING_TO_BILL'));
CREATE INDEX "admissions_tenant_id_bill_status_idx" ON "hms"."admissions"("tenant_id", "bill_status");

-- Everything an inpatient will be billed for besides the bed, as it builds up. The final bill takes the pending rows. A wrong one is waived with a
-- reason, never erased, and a voided final bill puts its rows back to pending.
CREATE TABLE "hms"."admission_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    -- What it came from: LAB (a test on an order), ER or OT (a row of care_charges), or MANUAL. The pair is unique, so nothing is captured twice.
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "fee_item_id" UUID,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_paise" INTEGER NOT NULL,
    "charged_on" DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "invoice_id" UUID,
    "reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_charges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admission_charges_status_chk" CHECK ("status" IN ('PENDING', 'BILLED', 'WAIVED') AND ("status" = 'BILLED') = ("invoice_id" IS NOT NULL) AND ("status" <> 'WAIVED' OR length(btrim(coalesce("reason", ''))) >= 3)),
    CONSTRAINT "admission_charges_amount_chk" CHECK ("quantity" > 0 AND "unit_paise" >= 0 AND length(btrim("description")) >= 2)
);
CREATE UNIQUE INDEX "admission_charges_tenant_id_id_key" ON "hms"."admission_charges"("tenant_id", "id");
CREATE UNIQUE INDEX "admission_charges_tenant_id_source_type_source_id_key" ON "hms"."admission_charges"("tenant_id", "source_type", "source_id");
CREATE INDEX "admission_charges_tenant_id_admission_id_status_idx" ON "hms"."admission_charges"("tenant_id", "admission_id", "status");
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_fee_item_id_fkey" FOREIGN KEY ("tenant_id", "fee_item_id") REFERENCES "hms"."fee_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Medicines ═════════
-- A voided sale keeps its lines; the medicines are back on the shelf and the prescription can be dispensed again.
ALTER TABLE "hms"."dispenses" ADD COLUMN "voided_at" TIMESTAMPTZ(3);
ALTER TABLE "hms"."dispenses" ADD COLUMN "voided_by" UUID;
-- The part of a return that lowered what the customer owed. amount_paise stays the money handed back.
ALTER TABLE "hms"."sale_returns" ADD COLUMN "credit_paise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hms"."sale_returns" ADD CONSTRAINT "sale_returns_credit_chk" CHECK ("credit_paise" >= 0);

-- ═════════ Reports ═════════
-- "Discounts given" can be scheduled like the other reports.
ALTER TABLE "hms"."report_schedules" DROP CONSTRAINT "report_schedules_chk";
ALTER TABLE "hms"."report_schedules" ADD CONSTRAINT "report_schedules_chk" CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY') AND report IN ('COLLECTIONS', 'DISCOUNTS', 'GST_REGISTER', 'DOCTOR_SHARE', 'RECEIVABLES', 'CLAIMS'));

-- ═════════ Roles a hospital has edited ═════════
-- Built-in roles that nobody changed follow the product's defaults. An edited one is left alone, except that whoever could discharge a patient
-- or close the day yesterday must not lose it tonight.
UPDATE "platform"."tenant_roles" SET "permissions" = array_append("permissions", 'ipd:discharge') WHERE "customized" AND "key" IN ('DOCTOR', 'ADMIN') AND 'ipd:write' = ANY("permissions") AND NOT 'ipd:discharge' = ANY("permissions");
UPDATE "platform"."tenant_roles" SET "permissions" = "permissions" || ARRAY['billing:discount_approve', 'billing:reopen'] WHERE "customized" AND "key" = 'ADMIN' AND 'billing:close' = ANY("permissions") AND NOT 'billing:discount_approve' = ANY("permissions");

ALTER TABLE "hms"."payments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."refunds" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."patient_advances" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."daily_closings" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."invoices" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."invoice_lines" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."dispenses" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."sale_returns" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admissions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."audit_logs" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."branches" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."pos_shifts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."payment_links" FORCE ROW LEVEL SECURITY;

-- ═════════ Tenant isolation (RLS) ═════════
ALTER TABLE "hms"."advance_refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."advance_refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."advance_refunds"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."advance_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."advance_allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."advance_allocations"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."idempotency_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."idempotency_keys"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."discount_approvals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."discount_approvals" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."discount_approvals"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."unmatched_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."unmatched_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."unmatched_payments"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."admission_charges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admission_charges" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."admission_charges"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());

-- ═════════ History does not change ═════════
REVOKE UPDATE, DELETE ON "hms"."advance_refunds", "hms"."advance_allocations" FROM "hms_app";
REVOKE UPDATE, DELETE ON "hms"."patient_advances" FROM "hms_app";
GRANT UPDATE ("balance_paise", "applied_paise", "refunded_paise", "cheque_status", "cheque_decided_by", "cheque_decided_at") ON "hms"."patient_advances" TO "hms_app";
GRANT UPDATE ("cheque_status", "cheque_decided_by", "cheque_decided_at") ON "hms"."payments" TO "hms_app";
GRANT UPDATE ("reopened_at", "reopened_by", "reopen_reason") ON "hms"."daily_closings" TO "hms_app";
GRANT UPDATE ("voided_at", "voided_by") ON "hms"."dispenses" TO "hms_app";
REVOKE UPDATE, DELETE ON "hms"."discount_approvals", "hms"."unmatched_payments", "hms"."admission_charges" FROM "hms_app";
GRANT UPDATE ("status", "decided_by", "decided_at", "decision_note", "used_at", "invoice_id") ON "hms"."discount_approvals" TO "hms_app";
GRANT UPDATE ("status", "resolution", "resolved_by", "resolved_at", "note", "applied_paise", "advance_id", "payment_id") ON "hms"."unmatched_payments" TO "hms_app";
-- A charge is billed or waived; its price and what it was for are never rewritten.
GRANT UPDATE ("status", "invoice_id", "reason", "decided_by", "decided_at") ON "hms"."admission_charges" TO "hms_app";

-- Offers on our own plans (the first year at a lower price), the price each hospital was promised, and the invoices that follow from it.

-- ═════════ Offers ═════════
-- What a new hospital can get. Editing one, or switching it off, changes nothing for a hospital that already has its price.
CREATE TABLE "platform"."plan_offers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "plan_code" "platform"."PlanCode" NOT NULL,
    -- One of the two: the price for the whole period before GST, or so much per cent off the plan's price.
    "price_paise" INTEGER,
    "percent_off" INTEGER,
    "months" INTEGER NOT NULL,
    "billing" TEXT NOT NULL,
    -- New hospitals get it from this day up to and including the last one. No last day: until it is switched off.
    "open_from" DATE NOT NULL,
    "open_until" DATE,
    "active" BOOLEAN NOT NULL DEFAULT false,
    -- When an operator confirmed how it is billed and until when it is open. Never offered before that.
    "confirmed_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_offers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "plan_offers_price_chk" CHECK (("price_paise" IS NULL) <> ("percent_off" IS NULL) AND ("price_paise" IS NULL OR "price_paise" > 0) AND ("percent_off" IS NULL OR "percent_off" BETWEEN 1 AND 99)),
    -- A plan without a monthly fee has nothing to take a part off.
    CONSTRAINT "plan_offers_terms_chk" CHECK ("plan_code" <> 'PAY_PER_PATIENT' AND "months" BETWEEN 1 AND 36 AND "billing" IN ('MONTHLY', 'UPFRONT') AND ("open_until" IS NULL OR "open_until" >= "open_from")),
    CONSTRAINT "plan_offers_active_chk" CHECK (NOT "active" OR "confirmed_at" IS NOT NULL)
);
-- Two offers on one plan at the same time would leave it to chance which price a hospital gets.
CREATE UNIQUE INDEX "plan_offers_one_active_per_plan" ON "platform"."plan_offers"("plan_code") WHERE "active";
REVOKE DELETE ON "platform"."plan_offers" FROM "hms_app";

-- The launch offer: Unlimited at half price for the first year, ₹1,20,000 instead of ₹2,40,000. How it is billed and until when it is open are still to be
-- decided, so it waits here, switched off, for an operator to confirm both.
INSERT INTO "platform"."plan_offers" ("id", "name", "plan_code", "price_paise", "months", "billing", "open_from", "active")
VALUES ('01934f00-0000-7000-8000-000000000001', 'Launch offer', 'UNLIMITED', 12000000, 12, 'MONTHLY', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date, false);

-- ═════════ The price a hospital was promised ═════════
-- Written down once, with who gave it and why. The dates are filled in when its paid plan starts. An early end keeps the row and says why.
CREATE TABLE "platform"."tenant_plan_prices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "offer_id" UUID NOT NULL,
    "plan_code" "platform"."PlanCode" NOT NULL,
    -- For the whole period, before GST.
    "price_paise" INTEGER NOT NULL,
    "months" INTEGER NOT NULL,
    "billing" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "granted_by" UUID,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- First and last day, in India. Empty while the free trial is running.
    "starts_on" DATE,
    "ends_on" DATE,
    -- The first day it no longer applied, when it stopped before its last day.
    "ended_on" DATE,
    "ended_reason" TEXT,
    "ended_by" UUID,
    -- Money paid ahead when it stopped early: an operator decides what happens to it. Nothing is returned by itself.
    "review_reason" TEXT,
    "reviewed_at" TIMESTAMPTZ(3),
    "reviewed_by" UUID,
    "review_note" TEXT,

    CONSTRAINT "tenant_plan_prices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tenant_plan_prices_terms_chk" CHECK ("price_paise" > 0 AND "months" BETWEEN 1 AND 36 AND "billing" IN ('MONTHLY', 'UPFRONT') AND "source" IN ('SIGNUP', 'ONBOARD', 'PLAN_CHANGE', 'OPERATOR') AND char_length("reason") > 0),
    CONSTRAINT "tenant_plan_prices_dates_chk" CHECK (("starts_on" IS NULL) = ("ends_on" IS NULL) AND ("starts_on" IS NULL OR "ends_on" >= "starts_on") AND ("ended_on" IS NULL) = ("ended_reason" IS NULL)),
    CONSTRAINT "tenant_plan_prices_review_chk" CHECK (("reviewed_at" IS NULL) = ("review_note" IS NULL) AND ("reviewed_at" IS NULL OR "review_reason" IS NOT NULL))
);
CREATE INDEX "tenant_plan_prices_tenant_id_granted_at_idx" ON "platform"."tenant_plan_prices"("tenant_id", "granted_at");
CREATE INDEX "tenant_plan_prices_offer_id_idx" ON "platform"."tenant_plan_prices"("offer_id");
ALTER TABLE "platform"."tenant_plan_prices" ADD CONSTRAINT "tenant_plan_prices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform"."tenant_plan_prices" ADD CONSTRAINT "tenant_plan_prices_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "platform"."plan_offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- What was promised never changes: only when it runs, how it ended, and what was decided about money paid ahead.
REVOKE UPDATE, DELETE ON "platform"."tenant_plan_prices" FROM "hms_app";
GRANT UPDATE ("starts_on", "ends_on", "ended_on", "ended_reason", "ended_by", "review_reason", "reviewed_at", "reviewed_by", "review_note") ON "platform"."tenant_plan_prices" TO "hms_app";

-- ═════════ Invoices ═════════
-- MONTH is the invoice for a calendar month; TERM is the single invoice for a period paid ahead.
ALTER TABLE "platform"."platform_invoices" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'MONTH', ADD COLUMN "plan_price_id" UUID;
ALTER TABLE "platform"."platform_invoices" ADD CONSTRAINT "platform_invoices_kind_chk" CHECK ("kind" IN ('MONTH', 'TERM') AND ("kind" <> 'TERM' OR "plan_price_id" IS NOT NULL));
ALTER TABLE "platform"."platform_invoices" ADD CONSTRAINT "platform_invoices_plan_price_id_fkey" FOREIGN KEY ("plan_price_id") REFERENCES "platform"."tenant_plan_prices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Still one invoice per hospital and month; and one for a period paid ahead, unless the earlier one was cancelled.
DROP INDEX "platform"."platform_invoices_tenant_id_period_start_key";
CREATE INDEX "platform_invoices_tenant_id_period_start_idx" ON "platform"."platform_invoices"("tenant_id", "period_start");
CREATE UNIQUE INDEX "platform_invoices_one_per_month" ON "platform"."platform_invoices"("tenant_id", "period_start") WHERE "kind" = 'MONTH';
CREATE UNIQUE INDEX "platform_invoices_one_per_term" ON "platform"."platform_invoices"("plan_price_id") WHERE "kind" = 'TERM' AND "status" <> 'VOID';

-- GST as dated configuration, tax decided and stored per bill line, legal document types and numbers, credit notes,
-- and the prescription particulars the Drugs Rules ask a pharmacy to keep. Nothing already billed is changed.

-- ═════════ Dated tax rules, the same for every hospital. The operator adds a row when a notification changes a rate; no code changes. ═════════
CREATE TABLE "platform"."gst_rules" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,                       -- GOODS_RATE, SERVICE_RATE, ROOM_RENT, NIL_MEDICINE
    "label" TEXT NOT NULL,
    "rate_percent" INTEGER,
    "threshold_paise" INTEGER,                  -- ROOM_RENT: taxable when the charge per day is more than this
    "exempt_ward_kinds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,                        -- last day it applies; empty while in force
    "source" TEXT NOT NULL,
    "source_url" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gst_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gst_rules_kind_chk" CHECK ("kind" IN ('GOODS_RATE', 'SERVICE_RATE', 'ROOM_RENT', 'NIL_MEDICINE')),
    CONSTRAINT "gst_rules_dates_chk" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
    CONSTRAINT "gst_rules_value_chk" CHECK (
      ("kind" = 'NIL_MEDICINE' AND "rate_percent" IS NULL)
      OR ("kind" <> 'NIL_MEDICINE' AND "rate_percent" BETWEEN 1 AND 100 AND ("kind" <> 'ROOM_RENT' OR "threshold_paise" >= 0)))
);
CREATE INDEX "gst_rules_kind_effective_from_idx" ON "platform"."gst_rules"("kind", "effective_from");
-- A rule is never rewritten: a change is a new row, and the old one only gets its last day.
REVOKE UPDATE, DELETE ON "platform"."gst_rules" FROM "hms_app";
GRANT UPDATE ("effective_to") ON "platform"."gst_rules" TO "hms_app";

-- Combined rates (central + state). Goods: Notifications 1/2017 and 9/2025-Central Tax (Rate); services: 11/2017 as amended by 15/2025.
INSERT INTO "platform"."gst_rules" ("id", "kind", "label", "rate_percent", "effective_from", "effective_to", "source", "source_url") VALUES
  (gen_random_uuid(), 'GOODS_RATE', '5%', 5, '2017-07-01', NULL, 'Notification 1/2017-Central Tax (Rate) dt 28 Jun 2017, replaced by 9/2025-Central Tax (Rate) dt 17 Sep 2025, G.S.R. 641(E), Schedule I (headings 3003 and 3004 among them)', 'https://egazette.gov.in/WriteReadData/2025/266209.pdf'),
  (gen_random_uuid(), 'GOODS_RATE', '12%', 12, '2017-07-01', '2025-09-21', 'Notification 1/2017-Central Tax (Rate); not carried into 9/2025-Central Tax (Rate), in force from 22 Sep 2025', 'https://gstcouncil.gov.in/sites/default/files/2025-09/press_release_press_information_bureau.pdf'),
  (gen_random_uuid(), 'GOODS_RATE', '18%', 18, '2017-07-01', NULL, 'Notification 1/2017-Central Tax (Rate), replaced by 9/2025-Central Tax (Rate), G.S.R. 641(E), Schedule II', 'https://egazette.gov.in/WriteReadData/2025/266209.pdf'),
  (gen_random_uuid(), 'GOODS_RATE', '28%', 28, '2017-07-01', '2026-01-31', 'Schedule VII of 9/2025-Central Tax (Rate) omitted by 19/2025-Central Tax (Rate) dt 31 Dec 2025, G.S.R. 946(E), from 1 Feb 2026', 'https://egazette.gov.in/WriteReadData/2025/268978.pdf'),
  (gen_random_uuid(), 'GOODS_RATE', '40%', 40, '2025-09-22', NULL, 'Notification 9/2025-Central Tax (Rate), G.S.R. 641(E), Schedule III', 'https://egazette.gov.in/WriteReadData/2025/266209.pdf'),
  (gen_random_uuid(), 'SERVICE_RATE', '5%', 5, '2017-07-01', NULL, 'Notification 11/2017-Central Tax (Rate), as amended by 15/2025-Central Tax (Rate) dt 17 Sep 2025, G.S.R. 663(E)', 'https://egazette.gov.in/WriteReadData/2025/266220.pdf'),
  (gen_random_uuid(), 'SERVICE_RATE', '18%', 18, '2017-07-01', NULL, 'Notification 11/2017-Central Tax (Rate), as amended by 15/2025-Central Tax (Rate) dt 17 Sep 2025, G.S.R. 663(E)', 'https://egazette.gov.in/WriteReadData/2025/266220.pdf');

INSERT INTO "platform"."gst_rules" ("id", "kind", "label", "rate_percent", "threshold_paise", "exempt_ward_kinds", "effective_from", "source", "source_url") VALUES
  (gen_random_uuid(), 'ROOM_RENT', 'Hospital room above Rs 5,000 per day, other than ICU, CCU, ICCU and NICU', 5, 500000, ARRAY['ICU', 'NICU'], '2022-07-18',
   'Notification 03/2022-Central Tax (Rate) dt 13 Jul 2022, serial 31A (no input tax credit), and the proviso to serial 74 inserted by 04/2022-Central Tax (Rate)', 'https://gstcouncil.gov.in/sites/default/files/2024-05/03_2022-ctr-eng_1.pdf');

-- Medicines exempt by name. The annexure to serial 113 prints 37 lines; the tax goes by the medicine's name, not by its HSN.
INSERT INTO "platform"."gst_rules" ("id", "kind", "label", "effective_from", "source", "source_url")
SELECT gen_random_uuid(), 'NIL_MEDICINE', n, '2025-09-22', 'Notification 10/2025-Central Tax (Rate) dt 17 Sep 2025, G.S.R. 660(E), serial 113, Annexure I', 'https://egazette.gov.in/WriteReadData/2025/266210.pdf'
FROM unnest(ARRAY[
  'Gene Therapy', 'Agalsidase Beta', 'Imiglucerase', 'Eptacog alfa activated recombinant coagulation factor VIIa', 'Onasemnogene abeparvovec', 'Asciminib', 'Mepolizumab',
  'Pegylated Liposomal Irinotecan', 'Daratumumab', 'Daratumumab subcutaneous', 'Teclistamab', 'Amivantamab', 'Alectinib', 'Risdiplam', 'Obinutuzumab', 'Polatuzumab vedotin',
  'Entrectinib', 'Atezolizumab', 'Spesolimab', 'Velaglucerase Alpha', 'Agalsidase Alfa', 'Rurioctocog Alpha Pegol', 'Idursulphatase', 'Alglucosidase Alfa', 'Laronidase',
  'Olipudase Alfa', 'Tepotinib', 'Avelumab', 'Emicizumab', 'Belumosudil', 'Miglustat', 'Velmanase Alfa', 'Alirocumab', 'Evolocumab', 'Cystamine Bitartrate',
  'CI-Inhibitor injection', 'Inclisiran']) AS n;

-- The backfills below read and write existing rows, and the owner role is subject to row-level security too, hence NO FORCE until the end.
ALTER TABLE "hms"."medicines" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."fee_items" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."bed_stays" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."beds" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."wards" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."invoice_lines" NO FORCE ROW LEVEL SECURITY;

-- ═════════ Branches: the licence and the registration belong to the premises, and every branch numbers its own bills ═════════
ALTER TABLE "hms"."branches"
  ADD COLUMN "gstin" TEXT,                      -- only when it differs from the hospital's own
  ADD COLUMN "drug_licence" TEXT,
  ADD COLUMN "invoice_series" TEXT;             -- 1 to 3 letters or digits, given on the first bill
ALTER TABLE "hms"."branches" ADD CONSTRAINT "branches_invoice_series_chk" CHECK ("invoice_series" IS NULL OR "invoice_series" ~ '^[A-Z0-9]{1,3}$');
CREATE UNIQUE INDEX "branches_tenant_id_invoice_series_key" ON "hms"."branches"("tenant_id", "invoice_series");

-- ═════════ Medicines and price list: a tax treatment someone chose, never a silent default ═════════
-- UNSPECIFIED: nobody has chosen yet. Rates and prices already entered stay exactly as they are; ended rates show up in a worklist.
ALTER TABLE "hms"."medicines" ALTER COLUMN "gst_percent" SET DEFAULT 0;
ALTER TABLE "hms"."medicines"
  ADD COLUMN "tax_category" TEXT NOT NULL DEFAULT 'UNSPECIFIED',
  ADD COLUMN "tax_confirmed_by" UUID,
  ADD COLUMN "tax_confirmed_at" TIMESTAMPTZ(3),
  ADD COLUMN "schedule_class" TEXT NOT NULL DEFAULT 'NONE';
UPDATE "hms"."medicines" SET "tax_category" = 'TAXABLE' WHERE "gst_percent" > 0;
-- The old tick said "Schedule H or H1" without saying which. The pharmacist settles it; until then the stricter H rules apply.
UPDATE "hms"."medicines" SET "schedule_class" = 'UNCLASSIFIED' WHERE "schedule_drug";
-- The old check named the rates themselves, so a new rate needed a migration. Which rates are allowed is now decided by platform.gst_rules.
ALTER TABLE "hms"."medicines" DROP CONSTRAINT "medicines_gst_chk";
ALTER TABLE "hms"."medicines" ADD CONSTRAINT "medicines_tax_chk" CHECK (
  "tax_category" IN ('TAXABLE', 'NIL', 'EXEMPT', 'UNSPECIFIED') AND ("tax_category" = 'TAXABLE') = ("gst_percent" > 0) AND "gst_percent" BETWEEN 0 AND 100);
ALTER TABLE "hms"."medicines" ADD CONSTRAINT "medicines_schedule_chk" CHECK (
  "schedule_class" IN ('NONE', 'H', 'H1', 'X', 'UNCLASSIFIED') AND ("schedule_class" <> 'NONE') = "schedule_drug");

ALTER TABLE "hms"."fee_items"
  ADD COLUMN "tax_category" TEXT NOT NULL DEFAULT 'UNSPECIFIED',
  ADD COLUMN "gst_percent" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sac_code" TEXT;
ALTER TABLE "hms"."fee_items" ADD CONSTRAINT "fee_items_tax_chk" CHECK (
  "tax_category" IN ('TAXABLE', 'NIL', 'EXEMPT', 'UNSPECIFIED') AND ("tax_category" = 'TAXABLE') = ("gst_percent" > 0) AND "gst_percent" BETWEEN 0 AND 100
  AND ("sac_code" IS NULL OR "sac_code" ~ '^[0-9]{4}([0-9]{2}){0,2}$'));
-- A consultation is a health care service, exempt under serial 74 of Notification 12/2017-Central Tax (Rate); classification 999312.
UPDATE "hms"."fee_items" SET "tax_category" = 'EXEMPT', "sac_code" = '999312' WHERE "kind" = 'CONSULTATION';

-- The kind of room is kept with the stay, because intensive care is outside the room-rent tax even if the ward is renamed later.
ALTER TABLE "hms"."bed_stays" ADD COLUMN "ward_kind" TEXT;
UPDATE "hms"."bed_stays" s SET "ward_kind" = w."kind" FROM "hms"."beds" b JOIN "hms"."wards" w ON w."tenant_id" = b."tenant_id" AND w."id" = b."ward_id"
  WHERE b."tenant_id" = s."tenant_id" AND b."id" = s."bed_id";

-- ═════════ Bills: what kind of document it is, who issued it (as they were that day), and tax per line ═════════
ALTER TABLE "hms"."invoices"
  ADD COLUMN "doc_type" TEXT NOT NULL DEFAULT 'INVOICE',   -- INVOICE: made before documents were told apart
  ADD COLUMN "seller" JSONB,
  ADD COLUMN "customer_gstin" TEXT,
  ADD COLUMN "customer_address" TEXT,
  ADD COLUMN "place_of_supply" TEXT;
ALTER TABLE "hms"."invoices" ADD CONSTRAINT "invoices_doc_type_chk" CHECK ("doc_type" IN ('INVOICE', 'TAX_INVOICE', 'BILL_OF_SUPPLY', 'INVOICE_CUM_BILL_OF_SUPPLY', 'RECEIPT'));
-- Rules 46(b) and 49(b): at most 16 characters, letters, digits, hyphen and slash only. Older bills keep the number they were given.
ALTER TABLE "hms"."invoices" ADD CONSTRAINT "invoices_number_chk" CHECK ("doc_type" = 'INVOICE' OR ("seller" IS NOT NULL AND "invoice_no" ~ '^[A-Za-z0-9/-]{1,16}$'));

ALTER TABLE "hms"."invoice_lines"
  ADD COLUMN "tax_category" TEXT NOT NULL DEFAULT 'UNSPECIFIED',
  ADD COLUMN "hsn_sac" TEXT,
  ADD COLUMN "unit_label" TEXT,
  ADD COLUMN "medicine_id" UUID,
  ADD COLUMN "discount_paise" INTEGER,          -- this line's share of the bill's discount; empty on older bills
  ADD COLUMN "value_paise" INTEGER,             -- value of supply: after discount, before tax
  ADD COLUMN "cgst_paise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sgst_paise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "igst_paise" INTEGER NOT NULL DEFAULT 0;
UPDATE "hms"."invoice_lines" SET "tax_category" = 'TAXABLE' WHERE "gst_percent" > 0;
ALTER TABLE "hms"."invoice_lines" DROP CONSTRAINT "invoice_lines_gst_chk";
ALTER TABLE "hms"."invoice_lines" ADD CONSTRAINT "invoice_lines_tax_chk" CHECK (
  "tax_category" IN ('TAXABLE', 'NIL', 'EXEMPT', 'UNSPECIFIED') AND "gst_percent" BETWEEN 0 AND 100
  AND "cgst_paise" >= 0 AND "sgst_paise" >= 0 AND "igst_paise" >= 0 AND ("igst_paise" = 0 OR "cgst_paise" + "sgst_paise" = 0)
  AND ("value_paise" IS NULL) = ("discount_paise" IS NULL)
  AND ("value_paise" IS NULL OR ("value_paise" >= 0 AND "discount_paise" >= 0 AND "value_paise" + "cgst_paise" + "sgst_paise" + "igst_paise" + "discount_paise" = "amount_paise")));
ALTER TABLE "hms"."invoice_lines" ADD CONSTRAINT "invoice_lines_tenant_id_medicine_id_fkey" FOREIGN KEY ("tenant_id", "medicine_id") REFERENCES "hms"."medicines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "invoice_lines_tenant_id_id_key" ON "hms"."invoice_lines"("tenant_id", "id");

ALTER TABLE "hms"."medicines" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."fee_items" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."bed_stays" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."beds" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."wards" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."invoice_lines" FORCE ROW LEVEL SECURITY;

-- ═════════ Credit notes (section 34, rule 53(1A)): numbered, tied to the bill, never edited ═════════
CREATE TABLE "hms"."credit_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "sale_return_id" UUID,
    "note_no" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "seller" JSONB NOT NULL,
    "value_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL,
    "sgst_paise" INTEGER NOT NULL,
    "igst_paise" INTEGER NOT NULL,
    "total_paise" INTEGER NOT NULL,
    "within_time" BOOLEAN NOT NULL,             -- false: past 30 November after the financial year, so the tax already due does not go down
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_notes_chk" CHECK ("kind" IN ('RETURN', 'REFUND', 'VOID') AND "note_no" ~ '^[A-Za-z0-9/-]{1,16}$' AND "total_paise" > 0
      AND "value_paise" >= 0 AND "cgst_paise" >= 0 AND "sgst_paise" >= 0 AND "igst_paise" >= 0
      AND "value_paise" + "cgst_paise" + "sgst_paise" + "igst_paise" = "total_paise")
);
CREATE UNIQUE INDEX "credit_notes_tenant_id_id_key" ON "hms"."credit_notes"("tenant_id", "id");
CREATE UNIQUE INDEX "credit_notes_tenant_id_note_no_key" ON "hms"."credit_notes"("tenant_id", "note_no");
CREATE INDEX "credit_notes_tenant_id_invoice_id_idx" ON "hms"."credit_notes"("tenant_id", "invoice_id");
CREATE INDEX "credit_notes_tenant_id_branch_id_created_at_idx" ON "hms"."credit_notes"("tenant_id", "branch_id", "created_at");
ALTER TABLE "hms"."credit_notes" ADD CONSTRAINT "credit_notes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."credit_notes" ADD CONSTRAINT "credit_notes_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."credit_notes" ADD CONSTRAINT "credit_notes_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."credit_notes" ADD CONSTRAINT "credit_notes_tenant_id_sale_return_id_fkey" FOREIGN KEY ("tenant_id", "sale_return_id") REFERENCES "hms"."sale_returns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "hms"."credit_note_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "credit_note_id" UUID NOT NULL,
    "invoice_line_id" UUID NOT NULL,
    "quantity" INTEGER,                         -- units returned; empty when only money goes back
    "value_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL,
    "sgst_paise" INTEGER NOT NULL,
    "igst_paise" INTEGER NOT NULL,
    "amount_paise" INTEGER NOT NULL,

    CONSTRAINT "credit_note_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_note_lines_chk" CHECK ("amount_paise" > 0 AND "value_paise" >= 0 AND "cgst_paise" >= 0 AND "sgst_paise" >= 0 AND "igst_paise" >= 0
      AND "value_paise" + "cgst_paise" + "sgst_paise" + "igst_paise" = "amount_paise")
);
CREATE INDEX "credit_note_lines_tenant_id_credit_note_id_idx" ON "hms"."credit_note_lines"("tenant_id", "credit_note_id");
CREATE INDEX "credit_note_lines_tenant_id_invoice_line_id_idx" ON "hms"."credit_note_lines"("tenant_id", "invoice_line_id");
ALTER TABLE "hms"."credit_note_lines" ADD CONSTRAINT "credit_note_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."credit_note_lines" ADD CONSTRAINT "credit_note_lines_tenant_id_credit_note_id_fkey" FOREIGN KEY ("tenant_id", "credit_note_id") REFERENCES "hms"."credit_notes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."credit_note_lines" ADD CONSTRAINT "credit_note_lines_tenant_id_invoice_line_id_fkey" FOREIGN KEY ("tenant_id", "invoice_line_id") REFERENCES "hms"."invoice_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_notes', 'credit_note_lines'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;

-- ═════════ Pharmacy sales: who prescribed, and which schedule the medicine was in on the day it was sold (Drugs Rules 1945, rule 65) ═════════
ALTER TABLE "hms"."dispenses"
  ADD COLUMN "prescriber_name" TEXT,
  ADD COLUMN "prescriber_address" TEXT,
  ADD COLUMN "prescriber_reg_no" TEXT,
  ADD COLUMN "customer_address" TEXT;
ALTER TABLE "hms"."dispense_lines" ADD COLUMN "schedule_class" TEXT;  -- empty on sales made before classes were recorded
ALTER TABLE "hms"."dispense_lines" ADD CONSTRAINT "dispense_lines_schedule_chk" CHECK ("schedule_class" IS NULL OR "schedule_class" IN ('NONE', 'H', 'H1', 'X', 'UNCLASSIFIED'));
CREATE INDEX "dispense_lines_tenant_id_schedule_class_idx" ON "hms"."dispense_lines"("tenant_id", "schedule_class");

-- ═════════ Purchases: the GST on the supplier's bill, copied from that bill ═════════
ALTER TABLE "hms"."goods_receipt_lines" ADD COLUMN "gst_percent" INTEGER, ADD COLUMN "hsn_code" TEXT;
ALTER TABLE "hms"."goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_gst_chk" CHECK ("gst_percent" IS NULL OR "gst_percent" BETWEEN 0 AND 100);

-- The GST reports can be scheduled like the others.
ALTER TABLE "hms"."report_schedules" DROP CONSTRAINT "report_schedules_chk";
ALTER TABLE "hms"."report_schedules" ADD CONSTRAINT "report_schedules_chk" CHECK ("frequency" IN ('DAILY', 'WEEKLY', 'MONTHLY') AND "report" IN (
  'COLLECTIONS', 'DISCOUNTS', 'GST_REGISTER', 'DOCTOR_SHARE', 'RECEIVABLES', 'CLAIMS', 'GST_B2B', 'GST_B2C', 'GST_HSN', 'GST_EXEMPT', 'GST_CREDIT_NOTES', 'GST_DOCUMENTS', 'GST_PURCHASES'));

-- ═════════ The operator's own invoices to hospitals ═════════
CREATE TABLE "platform"."operator_profile" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "legal_name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "state_code" TEXT NOT NULL,
    "gstin" TEXT,
    "sac_code" TEXT,
    "gst_percent" INTEGER,
    "email" TEXT,
    "phone" TEXT,
    "invoice_series" TEXT NOT NULL DEFAULT 'SWA',
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_profile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "operator_profile_chk" CHECK ("id" = 1 AND "invoice_series" ~ '^[A-Z0-9]{1,3}$'
      -- Without a GSTIN no tax may be collected; with one, the rate and the service code are needed on every invoice.
      AND ("gstin" IS NULL) = ("gst_percent" IS NULL) AND ("gstin" IS NULL OR ("sac_code" IS NOT NULL AND "gst_percent" BETWEEN 1 AND 100)))
);
CREATE TABLE "platform"."document_counters" (
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "document_counters_pkey" PRIMARY KEY ("key")
);
-- What the invoice said when it was issued. Empty on invoices made before this change.
ALTER TABLE "platform"."platform_invoices"
  ADD COLUMN "doc_type" TEXT NOT NULL DEFAULT 'INVOICE',
  ADD COLUMN "seller" JSONB,
  ADD COLUMN "buyer" JSONB,
  ADD COLUMN "place_of_supply" TEXT,
  ADD COLUMN "sac_code" TEXT,
  ADD COLUMN "gst_percent" INTEGER,
  ADD COLUMN "cgst_paise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sgst_paise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "igst_paise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "platform"."platform_invoices" ADD CONSTRAINT "platform_invoices_doc_chk" CHECK (
  "doc_type" IN ('INVOICE', 'TAX_INVOICE', 'RECEIPT') AND ("doc_type" <> 'TAX_INVOICE' OR ("seller" IS NOT NULL AND "invoice_no" ~ '^[A-Za-z0-9/-]{1,16}$' AND "cgst_paise" + "sgst_paise" + "igst_paise" = "gst_paise")));

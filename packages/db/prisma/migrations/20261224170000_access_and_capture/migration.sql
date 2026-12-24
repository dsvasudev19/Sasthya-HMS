-- Who may do what, dates that can be true, orders received in parts, and a record of every charge for care that was given.

-- ═════════ Purchase orders received in parts ═════════
ALTER TYPE "hms"."PurchaseOrderStatus" ADD VALUE IF NOT EXISTS 'PARTIAL';
ALTER TYPE "hms"."PurchaseOrderStatus" ADD VALUE IF NOT EXISTS 'CLOSED';
ALTER TABLE "hms"."purchase_order_lines" ADD COLUMN "received_qty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hms"."purchase_orders" ADD COLUMN "closed_at" TIMESTAMPTZ(3);
ALTER TABLE "hms"."purchase_orders" ADD COLUMN "closed_by" UUID;
ALTER TABLE "hms"."purchase_orders" ADD COLUMN "close_reason" TEXT;
ALTER TABLE "hms"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_received_chk" CHECK ("received_qty" >= 0);

-- What already came in is worked out from the goods receipts. An order lists a medicine once in practice; where it does not, the first line takes the count.
ALTER TABLE "hms"."purchase_order_lines" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."goods_receipts" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."goods_receipt_lines" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."purchase_order_lines" l SET "received_qty" = r."qty"
  FROM (SELECT g."tenant_id", g."po_id", gl."medicine_id", sum(gl."qty")::int AS "qty" FROM "hms"."goods_receipts" g JOIN "hms"."goods_receipt_lines" gl ON gl."tenant_id" = g."tenant_id" AND gl."grn_id" = g."id" WHERE g."po_id" IS NOT NULL GROUP BY 1, 2, 3) r
 WHERE l."tenant_id" = r."tenant_id" AND l."po_id" = r."po_id" AND l."medicine_id" = r."medicine_id"
   AND l."id" = (SELECT x."id" FROM "hms"."purchase_order_lines" x WHERE x."tenant_id" = l."tenant_id" AND x."po_id" = l."po_id" AND x."medicine_id" = l."medicine_id" ORDER BY x."id" LIMIT 1);
ALTER TABLE "hms"."purchase_order_lines" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."goods_receipts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."goods_receipt_lines" FORCE ROW LEVEL SECURITY;

-- ═════════ Patients ═════════
-- Many people know their age, not their birthday. The date is then worked out from the age and marked as an estimate wherever it is shown.
ALTER TABLE "hms"."patients" ADD COLUMN "dob_estimated" BOOLEAN NOT NULL DEFAULT false;
-- A record found to be a second one for the same person. It stays, so its number can still be looked up, and points at the record in use.
ALTER TABLE "hms"."patients" ADD COLUMN "merged_into_id" UUID;
ALTER TABLE "hms"."patients" ADD COLUMN "merged_at" TIMESTAMPTZ(3);
ALTER TABLE "hms"."patients" ADD CONSTRAINT "patients_tenant_id_merged_into_id_fkey" FOREIGN KEY ("tenant_id", "merged_into_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."patients" ADD CONSTRAINT "patients_merged_chk" CHECK (("merged_into_id" IS NULL) = ("merged_at" IS NULL) AND "merged_into_id" IS DISTINCT FROM "id");
CREATE INDEX "patients_tenant_id_merged_into_id_idx" ON "hms"."patients"("tenant_id", "merged_into_id");

CREATE TABLE "hms"."patient_merges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kept_patient_id" UUID NOT NULL,
    "retired_patient_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    -- How many rows moved, per table, and both records as they were before.
    "moved" JSONB NOT NULL,
    "before" JSONB NOT NULL,
    "merged_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_merges_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "patient_merges_tenant_id_id_key" ON "hms"."patient_merges"("tenant_id", "id");
CREATE UNIQUE INDEX "patient_merges_tenant_id_retired_patient_id_key" ON "hms"."patient_merges"("tenant_id", "retired_patient_id");
CREATE INDEX "patient_merges_tenant_id_kept_patient_id_idx" ON "hms"."patient_merges"("tenant_id", "kept_patient_id");
ALTER TABLE "hms"."patient_merges" ADD CONSTRAINT "patient_merges_tenant_id_kept_patient_id_fkey" FOREIGN KEY ("tenant_id", "kept_patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."patient_merges" ADD CONSTRAINT "patient_merges_tenant_id_retired_patient_id_fkey" FOREIGN KEY ("tenant_id", "retired_patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Why an appointment was entered for a time that had already passed.
ALTER TABLE "hms"."appointments" ADD COLUMN "backdate_reason" TEXT;

-- ═════════ Price list ═════════
ALTER TYPE "hms"."InvoiceSource" ADD VALUE IF NOT EXISTS 'ER';
ALTER TYPE "hms"."InvoiceSource" ADD VALUE IF NOT EXISTS 'OT';
ALTER TABLE "hms"."fee_items" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'OTHER';
ALTER TABLE "hms"."fee_items" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."fee_items" SET "category" = 'CONSULTATION' WHERE "kind" = 'CONSULTATION';
-- The usual emergency, theatre and ward charges, listed without a price. Nothing is charged for them until the hospital sets one.
-- Emergency care and a doctor's visit are treatment, exempt like a consultation (serial 74 of Notification 12/2017-Central Tax (Rate)). A theatre is also
-- used for cosmetic surgery, which is not, so the hospital says how it is taxed.
INSERT INTO "hms"."fee_items" ("id", "tenant_id", "code", "name", "kind", "category", "price_paise", "tax_category", "sac_code", "updated_at")
SELECT gen_random_uuid(), t."id", d.code, d.name, 'SERVICE', d.category, 0, CASE d.category WHEN 'THEATRE' THEN 'UNSPECIFIED' ELSE 'EXEMPT' END, CASE d.category WHEN 'THEATRE' THEN NULL ELSE '999312' END, now()
  FROM "platform"."tenants" t CROSS JOIN (VALUES
    ('ER_REGISTRATION', 'Emergency registration', 'EMERGENCY'), ('ER_CONSULT', 'Emergency doctor consultation', 'EMERGENCY'),
    ('OT_THEATRE', 'Theatre charges', 'THEATRE'), ('OT_SURGEON', 'Surgeon fee', 'THEATRE'), ('OT_ANAESTHESIA', 'Anaesthesia charges', 'THEATRE'),
    ('IPD_VISIT', 'Doctor visit in the ward', 'WARD')) AS d(code, name, category)
 WHERE t."kind" <> 'PHARMACY'
ON CONFLICT ("tenant_id", "code") DO NOTHING;
ALTER TABLE "hms"."fee_items" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."fee_items" ADD CONSTRAINT "fee_items_category_chk" CHECK ("category" IN ('CONSULTATION', 'EMERGENCY', 'THEATRE', 'WARD', 'PROCEDURE', 'CONSUMABLE', 'OTHER'));

-- ═════════ Charges for care ═════════
-- What was done for an emergency patient or in the theatre, noted as it happens. It ends on a bill, on the patient's running inpatient charges, or is waived with a reason.
CREATE TABLE "hms"."care_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "er_visit_id" UUID,
    "surgery_id" UUID,
    "fee_item_id" UUID,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_paise" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "invoice_id" UUID,
    "reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_charges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "care_charges_source_chk" CHECK (("er_visit_id" IS NULL) <> ("surgery_id" IS NULL)),
    CONSTRAINT "care_charges_status_chk" CHECK ("status" IN ('PENDING', 'BILLED', 'WAIVED', 'MOVED') AND ("status" = 'BILLED') = ("invoice_id" IS NOT NULL) AND ("status" <> 'WAIVED' OR "reason" IS NOT NULL)),
    CONSTRAINT "care_charges_amount_chk" CHECK ("quantity" > 0 AND "unit_paise" >= 0)
);
CREATE UNIQUE INDEX "care_charges_tenant_id_id_key" ON "hms"."care_charges"("tenant_id", "id");
CREATE INDEX "care_charges_tenant_id_er_visit_id_idx" ON "hms"."care_charges"("tenant_id", "er_visit_id");
CREATE INDEX "care_charges_tenant_id_surgery_id_idx" ON "hms"."care_charges"("tenant_id", "surgery_id");
CREATE INDEX "care_charges_tenant_id_status_created_at_idx" ON "hms"."care_charges"("tenant_id", "status", "created_at");
-- The same item is noted once per visit or operation; more of it is a larger quantity. Two people pressing Save together cannot charge it twice.
CREATE UNIQUE INDEX "care_charges_once_per_er_visit" ON "hms"."care_charges"("tenant_id", "er_visit_id", "fee_item_id") WHERE "er_visit_id" IS NOT NULL AND "fee_item_id" IS NOT NULL AND "status" = 'PENDING';
CREATE UNIQUE INDEX "care_charges_once_per_surgery" ON "hms"."care_charges"("tenant_id", "surgery_id", "fee_item_id") WHERE "surgery_id" IS NOT NULL AND "fee_item_id" IS NOT NULL AND "status" = 'PENDING';
ALTER TABLE "hms"."care_charges" ADD CONSTRAINT "care_charges_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."care_charges" ADD CONSTRAINT "care_charges_tenant_id_er_visit_id_fkey" FOREIGN KEY ("tenant_id", "er_visit_id") REFERENCES "hms"."er_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."care_charges" ADD CONSTRAINT "care_charges_tenant_id_surgery_id_fkey" FOREIGN KEY ("tenant_id", "surgery_id") REFERENCES "hms"."surgeries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."care_charges" ADD CONSTRAINT "care_charges_tenant_id_fee_item_id_fkey" FOREIGN KEY ("tenant_id", "fee_item_id") REFERENCES "hms"."fee_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."care_charges" ADD CONSTRAINT "care_charges_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Everything an inpatient will be billed for besides the bed, as it builds up. The final bill takes the pending rows.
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
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "invoice_id" UUID,
    "reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_charges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admission_charges_status_chk" CHECK ("status" IN ('PENDING', 'BILLED', 'WAIVED') AND ("status" <> 'WAIVED' OR "reason" IS NOT NULL)),
    CONSTRAINT "admission_charges_amount_chk" CHECK ("quantity" > 0 AND "unit_paise" >= 0)
);
CREATE UNIQUE INDEX "admission_charges_tenant_id_id_key" ON "hms"."admission_charges"("tenant_id", "id");
CREATE UNIQUE INDEX "admission_charges_tenant_id_source_type_source_id_key" ON "hms"."admission_charges"("tenant_id", "source_type", "source_id");
CREATE INDEX "admission_charges_tenant_id_admission_id_status_idx" ON "hms"."admission_charges"("tenant_id", "admission_id", "status");
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_fee_item_id_fkey" FOREIGN KEY ("tenant_id", "fee_item_id") REFERENCES "hms"."fee_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."admission_charges" ADD CONSTRAINT "admission_charges_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Care somebody decided not to charge for, with the reason. Written once.
CREATE TABLE "hms"."charge_decisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "decided_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charge_decisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "charge_decisions_chk" CHECK ("source_type" IN ('CONSULTATION', 'ER', 'OT', 'LAB', 'PHARMACY') AND length(btrim("reason")) >= 3)
);
CREATE UNIQUE INDEX "charge_decisions_tenant_id_id_key" ON "hms"."charge_decisions"("tenant_id", "id");
CREATE UNIQUE INDEX "charge_decisions_tenant_id_source_type_source_id_key" ON "hms"."charge_decisions"("tenant_id", "source_type", "source_id");

-- ═════════ Row level security and what the application may do ═════════
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_merges', 'care_charges', 'admission_charges', 'charge_decisions'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- A charge is billed, moved or waived; its price and what it was for are never rewritten.
GRANT UPDATE ("quantity", "status", "invoice_id", "reason", "decided_by", "decided_at") ON "hms"."care_charges" TO "hms_app";
GRANT UPDATE ("status", "invoice_id", "reason", "decided_by", "decided_at") ON "hms"."admission_charges" TO "hms_app";

-- ═════════ Joining two records of one person ═════════
-- Moves every row that belongs to one patient to another: whatever table refers to patients, including ones added later. Some of those tables are
-- closed to updates by the application, so this runs with the owner's rights, bound by the same tenant rule. The API decides whether a merge is allowed.
CREATE FUNCTION "hms"."move_patient_rows"(kept uuid, retired uuid, actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, hms AS $$
DECLARE
  tid uuid := hms.current_tenant_id();
  r record;
  n bigint;
  moved jsonb := '{}'::jsonb;
BEGIN
  IF tid IS NULL OR kept = retired THEN RAISE EXCEPTION 'nothing to merge' USING ERRCODE = 'check_violation'; END IF;
  -- Always in the same order, so two merges at once wait for each other instead of deadlocking.
  PERFORM 1 FROM hms.patients WHERE tenant_id = tid AND id IN (kept, retired) ORDER BY id FOR UPDATE;
  SELECT count(*) INTO n FROM hms.patients WHERE tenant_id = tid AND id IN (kept, retired) AND merged_into_id IS NULL;
  IF n <> 2 THEN RAISE EXCEPTION 'both records must exist and be in use' USING ERRCODE = 'check_violation'; END IF;

  -- The same allergy open on both: the retired copy is closed. The same card or policy on both: one row is enough.
  UPDATE hms.patient_allergies a SET ended_by = actor, ended_at = now() WHERE a.tenant_id = tid AND a.patient_id = retired AND a.ended_at IS NULL
    AND EXISTS (SELECT 1 FROM hms.patient_allergies k WHERE k.tenant_id = tid AND k.patient_id = kept AND k.ended_at IS NULL AND lower(k.text) = lower(a.text));
  DELETE FROM hms.health_card_members m WHERE m.tenant_id = tid AND m.patient_id = retired
    AND EXISTS (SELECT 1 FROM hms.health_card_members k WHERE k.tenant_id = tid AND k.patient_id = kept AND k.card_id = m.card_id);
  FOR r IN SELECT p.id AS old_id, k.id AS new_id FROM hms.patient_policies p JOIN hms.patient_policies k ON k.tenant_id = tid AND k.patient_id = kept AND k.payer_id = p.payer_id AND k.policy_no = p.policy_no WHERE p.tenant_id = tid AND p.patient_id = retired LOOP
    UPDATE hms.claims SET policy_id = r.new_id WHERE tenant_id = tid AND policy_id = r.old_id;
    DELETE FROM hms.patient_policies WHERE tenant_id = tid AND id = r.old_id;
  END LOOP;

  FOR r IN
    SELECT c.relname AS tbl, a.attname AS col
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace ns ON ns.oid = c.relnamespace AND ns.nspname = 'hms'
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname <> 'tenant_id'
     WHERE k.contype = 'f' AND k.confrelid = 'hms.patients'::regclass AND c.relname <> 'patient_merges' ORDER BY 1, 2
  LOOP
    EXECUTE format('UPDATE hms.%I SET %I = $1 WHERE tenant_id = $2 AND %I = $3', r.tbl, r.col, r.col) USING kept, tid, retired;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN moved := moved || jsonb_build_object(CASE WHEN r.tbl = 'patients' THEN 'earlier_merges' ELSE r.tbl END, n); END IF;
  END LOOP;
  -- The patient's own sign-in follows the record in use.
  UPDATE platform.patient_links SET patient_id = kept WHERE tenant_id = tid AND patient_id = retired;
  RETURN moved;
END $$;
REVOKE ALL ON FUNCTION "hms"."move_patient_rows"(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "hms"."move_patient_rows"(uuid, uuid, uuid) TO "hms_app";

-- A screen left open on a retired record cannot add anything to it. The row lock makes someone saving during a merge wait for its outcome.
CREATE FUNCTION "hms"."refuse_merged_patient"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
DECLARE pid uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid; target uuid;
BEGIN
  IF pid IS NULL THEN RETURN NEW; END IF;
  SELECT merged_into_id INTO target FROM hms.patients WHERE tenant_id = NEW.tenant_id AND id = pid FOR KEY SHARE;
  IF target IS NOT NULL THEN RAISE EXCEPTION 'patient_was_merged' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl, a.attname AS col
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace ns ON ns.oid = c.relnamespace AND ns.nspname = 'hms'
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname <> 'tenant_id'
     WHERE k.contype = 'f' AND k.confrelid = 'hms.patients'::regclass AND c.relname NOT IN ('patient_merges', 'patients')
  LOOP
    EXECUTE format('CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON hms.%I FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient(%L)', r.tbl, r.col);
  END LOOP;
END $$;

-- ═════════ Permissions that were split ═════════
-- Roles nobody has edited pick up the new defaults when the API starts. A role a hospital shaped itself keeps what it could do, where that is safe:
-- registering an emergency arrival and treating one are now separate, and treating goes only to roles that already work with clinical records.
UPDATE "platform"."tenant_roles" SET "permissions" = "permissions" || ARRAY['er:treat']
 WHERE ("customized" OR NOT "is_system") AND 'er:write' = ANY ("permissions") AND NOT "permissions" && ARRAY['*', 'er:*', 'er:treat']
   AND "permissions" && ARRAY['clinical:read', 'clinical:write', 'clinical:*', 'vitals:write', 'vitals:*'];
-- Changing test prices and limits is now separate from entering results. It stays with roles that also verify reports or set prices.
UPDATE "platform"."tenant_roles" SET "permissions" = "permissions" || ARRAY['lab:catalogue']
 WHERE ("customized" OR NOT "is_system") AND 'lab:write' = ANY ("permissions") AND NOT "permissions" && ARRAY['*', 'lab:*', 'lab:catalogue']
   AND "permissions" && ARRAY['lab:verify', 'billing:close', 'billing:*'];

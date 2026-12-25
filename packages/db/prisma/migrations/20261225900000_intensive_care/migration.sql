-- Intensive care, an optional module: which beds it is, the hourly chart, infusions, lines, ventilation, limits, goals, checklists, the SOFA score and what
-- bedside devices send. It stands on the ward's own observations, fluids, medicine orders and alerts; those get only what they were missing.

-- ═════════ Which beds are intensive care ═════════
-- Every bed of an ICU or NICU ward is one. A bed of another ward can be marked by itself. A stay keeps what the bed was when the patient came into it.
ALTER TABLE "hms"."beds" ADD COLUMN "intensive" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "hms"."bed_stays" ADD COLUMN "intensive" BOOLEAN NOT NULL DEFAULT false;
UPDATE "hms"."bed_stays" SET "intensive" = true WHERE "ward_kind" IN ('ICU', 'NICU');

-- ═════════ What the ward tables were missing ═════════
-- "Nothing passed in this hour" is a finding of its own. A plain zero stays what it was: an entry taken out of the totals.
ALTER TABLE "hms"."fluid_entries" ADD COLUMN "measured_zero" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "hms"."fluid_entries" DROP CONSTRAINT "fluid_entries_chk";
ALTER TABLE "hms"."fluid_entries" ADD CONSTRAINT "fluid_entries_chk" CHECK (
  (("direction" = 'IN' AND "kind" IN ('ORAL', 'IV', 'BLOOD', 'TUBE_FEED', 'OTHER')) OR ("direction" = 'OUT' AND "kind" IN ('URINE', 'VOMIT', 'DRAIN', 'STOOL', 'ASPIRATE', 'OTHER')))
  AND "ml" BETWEEN 0 AND 10000 AND ("ml" > 0 OR "corrects_id" IS NOT NULL OR "measured_zero")
  AND (NOT "measured_zero" OR ("ml" = 0 AND "direction" = 'OUT'))
  AND ("corrects_id" IS NULL OR length(btrim(COALESCE("correction_reason", ''))) >= 3));

-- A continuous infusion is ordered like any medicine, with the same allergy check. It has no doses: its rates are in icu_infusion_rates.
ALTER TABLE "hms"."medicine_orders" DROP CONSTRAINT "medicine_orders_kind_chk";
ALTER TABLE "hms"."medicine_orders" ADD CONSTRAINT "medicine_orders_kind_chk" CHECK (
  ("kind" = 'REGULAR' AND cardinality("times") BETWEEN 1 AND 24 AND "every_days" BETWEEN 1 AND 90)
  OR ("kind" = 'PRN' AND cardinality("times") = 0 AND length(btrim(COALESCE("prn_reason", ''))) >= 3 AND "prn_max_per_day" BETWEEN 1 AND 48)
  OR ("kind" IN ('ONCE', 'INFUSION') AND cardinality("times") = 0));

-- The same alert, raised by a reading outside a limit somebody set. "detail" says which. One of each kind can be open for a stay.
-- For these, level 3 calls the patient's doctor and level 4 everyone on the ward at once; "score" is not used.
ALTER TABLE "hms"."deterioration_alerts" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'SCORE', ADD COLUMN "detail" JSONB, ALTER COLUMN "note_id" DROP NOT NULL;
ALTER TABLE "hms"."deterioration_alerts" ADD CONSTRAINT "deterioration_alerts_kind_chk" CHECK (("kind" = 'SCORE' AND "note_id" IS NOT NULL) OR ("kind" = 'LIMIT' AND "detail" IS NOT NULL AND "level" >= 3));
DROP INDEX "hms"."deterioration_alerts_one_open_key";
CREATE UNIQUE INDEX "deterioration_alerts_one_open_key" ON "hms"."deterioration_alerts"("tenant_id", "admission_id", "kind") WHERE "status" = 'OPEN';

-- ═════════ The hourly chart ═════════
-- One value each. Pulse, cuff pressure, breathing rate, SpO2 and temperature stay in admission_notes and fluids in fluid_entries, so nothing is kept twice.
CREATE TABLE "hms"."icu_readings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "value" DECIMAL(10,3),
    -- For what is chosen from a list, and NT for a part of the coma scale that could not be tested.
    "choice" TEXT,
    -- When it was true at the bedside. "created_at" is when it was written down.
    "at" TIMESTAMPTZ(3) NOT NULL,
    "recorded_by" UUID NOT NULL,
    "corrects_id" UUID,
    "reason" TEXT,
    "withdrawn" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_readings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_readings_chk" CHECK (
      ("withdrawn" AND "corrects_id" IS NOT NULL AND "value" IS NULL AND "choice" IS NULL) OR (NOT "withdrawn" AND num_nonnulls("value", "choice") = 1)),
    CONSTRAINT "icu_readings_reason_chk" CHECK ("corrects_id" IS NULL OR length(btrim(COALESCE("reason", ''))) >= 3)
);
-- One reading of a kind at one time, however many people press Save. Another value for that time is a correction.
CREATE UNIQUE INDEX "icu_readings_one_per_time_key" ON "hms"."icu_readings"("tenant_id", "admission_id", "field", "at") WHERE "corrects_id" IS NULL;
CREATE UNIQUE INDEX "icu_readings_tenant_id_corrects_id_key" ON "hms"."icu_readings"("tenant_id", "corrects_id");
CREATE INDEX "icu_readings_tenant_id_admission_id_at_idx" ON "hms"."icu_readings"("tenant_id", "admission_id", "at");

-- The limits for one patient. The newest row counts; a limit here takes the place of the hospital's own for that reading.
CREATE TABLE "hms"."icu_limits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "limits" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "set_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_limits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_limits_chk" CHECK (jsonb_typeof("limits") = 'array' AND length(btrim("reason")) >= 3)
);
CREATE INDEX "icu_limits_tenant_id_admission_id_created_at_idx" ON "hms"."icu_limits"("tenant_id", "admission_id", "created_at");

-- ═════════ Infusions ═════════
-- What is in the syringe or bag never changes after it was started: a new strength is a new infusion.
CREATE TABLE "hms"."icu_infusions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "amount" DECIMAL(12,4),
    "amount_unit" TEXT,
    "volume_ml" DECIMAL(8,2) NOT NULL,
    "dose_unit" TEXT NOT NULL,
    "weight_kg" DECIMAL(6,2),
    -- Only the four medicines the SOFA score names.
    "agent" TEXT,
    "started_by" UUID NOT NULL,
    "second_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_infusions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_infusions_chk" CHECK ("volume_ml" > 0 AND ("amount" IS NULL) = ("amount_unit" IS NULL) AND ("amount" IS NULL OR "amount" > 0) AND ("amount" IS NOT NULL OR "dose_unit" = 'ML_H')
      AND ("weight_kg" IS NULL OR "weight_kg" > 0) AND ("agent" IS NULL OR "agent" IN ('NORADRENALINE', 'ADRENALINE', 'DOPAMINE', 'DOBUTAMINE')) AND ("second_by" IS NULL OR "second_by" <> "started_by"))
);
CREATE INDEX "icu_infusions_tenant_id_admission_id_idx" ON "hms"."icu_infusions"("tenant_id", "admission_id");

-- Every rate since the start. Zero is a pause; "ended" is the end. "dose" is plain arithmetic, kept as it was shown.
CREATE TABLE "hms"."icu_infusion_rates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "infusion_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "rate_ml_h" DECIMAL(8,2) NOT NULL,
    "dose" DECIMAL(14,4),
    "ended" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "recorded_by" UUID NOT NULL,
    "corrects_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_infusion_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_infusion_rates_chk" CHECK ("rate_ml_h" BETWEEN 0 AND 2000 AND (NOT "ended" OR "rate_ml_h" = 0) AND ("corrects_id" IS NULL OR length(btrim(COALESCE("reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "icu_infusion_rates_tenant_id_corrects_id_key" ON "hms"."icu_infusion_rates"("tenant_id", "corrects_id");
CREATE INDEX "icu_infusion_rates_tenant_id_infusion_id_at_idx" ON "hms"."icu_infusion_rates"("tenant_id", "infusion_id", "at");

-- ═════════ Ventilation, lines and tubes ═════════
CREATE TABLE "hms"."icu_ventilation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "started_by" UUID NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,
    "end_note" TEXT,
    "withdrawn_by" UUID,
    "withdrawn_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_ventilation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_ventilation_chk" CHECK ("kind" IN ('INVASIVE', 'NIV', 'HFNC') AND ("ended_at" IS NULL) = ("ended_by" IS NULL) AND ("ended_at" IS NULL OR "ended_at" >= "started_at")
      AND ("withdrawn_by" IS NULL OR length(btrim(COALESCE("withdrawn_reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "icu_ventilation_one_running_key" ON "hms"."icu_ventilation"("tenant_id", "admission_id") WHERE "ended_at" IS NULL AND "withdrawn_by" IS NULL;
CREATE INDEX "icu_ventilation_tenant_id_admission_id_idx" ON "hms"."icu_ventilation"("tenant_id", "admission_id");

CREATE TABLE "hms"."icu_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "site" TEXT NOT NULL,
    "detail" TEXT,
    "inserted_at" TIMESTAMPTZ(3) NOT NULL,
    -- Already there when the patient came to this hospital.
    "elsewhere" BOOLEAN NOT NULL DEFAULT false,
    "recorded_by" UUID NOT NULL,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,
    "removed_why" TEXT,
    "withdrawn_by" UUID,
    "withdrawn_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_lines_chk" CHECK (length(btrim("site")) >= 2 AND ("removed_at" IS NULL) = ("removed_by" IS NULL) AND ("removed_at" IS NULL OR "removed_at" >= "inserted_at")
      AND ("withdrawn_by" IS NULL OR length(btrim(COALESCE("withdrawn_reason", ''))) >= 3))
);
CREATE INDEX "icu_lines_tenant_id_admission_id_idx" ON "hms"."icu_lines"("tenant_id", "admission_id");

-- ═════════ Care checklists the hospital writes itself, daily goals, and the score ═════════
CREATE TABLE "hms"."icu_bundles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "items" TEXT[] NOT NULL,
    -- Only for patients who have one of these lines or tubes, or are ventilated. Empty: everyone.
    "only_with" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_bundles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_bundles_chk" CHECK (length(btrim("name")) >= 2 AND cardinality("items") BETWEEN 1 AND 30)
);
CREATE UNIQUE INDEX "icu_bundles_tenant_id_name_key" ON "hms"."icu_bundles"("tenant_id", "name");

-- The words of each item are kept with its answer, so that changing the checklist never changes what was signed.
CREATE TABLE "hms"."icu_bundle_checks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "bundle_id" UUID NOT NULL,
    "bundle_name" TEXT NOT NULL,
    "shift" TEXT NOT NULL,
    "shift_date" DATE NOT NULL,
    "answers" JSONB NOT NULL,
    "recorded_by" UUID NOT NULL,
    "corrects_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_bundle_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_bundle_checks_chk" CHECK ("shift" IN ('MORNING', 'EVENING', 'NIGHT') AND jsonb_typeof("answers") = 'array' AND ("corrects_id" IS NULL OR length(btrim(COALESCE("reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "icu_bundle_checks_once_a_shift_key" ON "hms"."icu_bundle_checks"("tenant_id", "admission_id", "bundle_id", "shift_date", "shift") WHERE "corrects_id" IS NULL;
CREATE UNIQUE INDEX "icu_bundle_checks_tenant_id_corrects_id_key" ON "hms"."icu_bundle_checks"("tenant_id", "corrects_id");
CREATE INDEX "icu_bundle_checks_tenant_id_admission_id_idx" ON "hms"."icu_bundle_checks"("tenant_id", "admission_id");

CREATE TABLE "hms"."icu_goals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "text" TEXT NOT NULL,
    "set_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT,
    "outcome_note" TEXT,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "icu_goals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_goals_chk" CHECK (length(btrim("text")) >= 3 AND ("outcome" IS NULL OR "outcome" IN ('MET', 'NOT_MET', 'DROPPED')) AND ("outcome" IS NULL) = ("closed_by" IS NULL) AND ("outcome" IS NULL) = ("closed_at" IS NULL)
      AND ("outcome" IS NULL OR "outcome" = 'MET' OR length(btrim(COALESCE("outcome_note", ''))) >= 3))
);
CREATE INDEX "icu_goals_tenant_id_admission_id_day_idx" ON "hms"."icu_goals"("tenant_id", "admission_id", "day");

-- A score somebody looked at and kept, with every reading it was made from. Later corrections never change it.
CREATE TABLE "hms"."icu_scores" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "from_at" TIMESTAMPTZ(3) NOT NULL,
    "to_at" TIMESTAMPTZ(3) NOT NULL,
    "total" INTEGER,
    "at_least" INTEGER NOT NULL,
    "detail" JSONB NOT NULL,
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "icu_scores_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_scores_chk" CHECK ("at_least" BETWEEN 0 AND 24 AND ("total" IS NULL OR "total" = "at_least") AND "to_at" > "from_at")
);
CREATE INDEX "icu_scores_tenant_id_admission_id_to_at_idx" ON "hms"."icu_scores"("tenant_id", "admission_id", "to_at");

-- ═════════ Monitors and ventilators ═════════
-- Only a hash of a device's key is kept. "mapping" says which of its codes is which reading, in which unit.
CREATE TABLE "hms"."icu_devices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "mapping" JSONB NOT NULL DEFAULT '{}',
    -- One reading of each kind is kept for this many minutes.
    "keep_minutes" INTEGER NOT NULL DEFAULT 15,
    "last_seen_at" TIMESTAMPTZ(3),
    "problem" TEXT,
    "problem_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,

    CONSTRAINT "icu_devices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_devices_chk" CHECK (length(btrim("name")) >= 2 AND "kind" IN ('MONITOR', 'VENTILATOR', 'OTHER') AND "keep_minutes" IN (1, 5, 15, 30, 60) AND ("ended_at" IS NULL) = ("ended_by" IS NULL))
);
CREATE UNIQUE INDEX "icu_devices_tenant_id_key_hash_key" ON "hms"."icu_devices"("tenant_id", "key_hash");

-- Which bed a device stood at, and when. A reading belongs to the bed at the time it was measured, not at the time it arrived.
CREATE TABLE "hms"."icu_device_beds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "bed_id" UUID NOT NULL,
    "from_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "to_at" TIMESTAMPTZ(3),
    "set_by" UUID NOT NULL,

    CONSTRAINT "icu_device_beds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_device_beds_chk" CHECK ("to_at" IS NULL OR "to_at" >= "from_at")
);
CREATE UNIQUE INDEX "icu_device_beds_one_now_key" ON "hms"."icu_device_beds"("tenant_id", "device_id") WHERE "to_at" IS NULL;
CREATE INDEX "icu_device_beds_tenant_id_bed_id_idx" ON "hms"."icu_device_beds"("tenant_id", "bed_id");

-- What a device sent. It is no part of the chart until a nurse has accepted it.
CREATE TABLE "hms"."icu_device_readings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "bed_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "value" DECIMAL(10,3) NOT NULL,
    "observed_at" TIMESTAMPTZ(3) NOT NULL,
    -- "observed_at" rounded down to what the device keeps: the same message sent again adds nothing.
    "slot_at" TIMESTAMPTZ(3) NOT NULL,
    "message_id" TEXT,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "reason" TEXT,
    -- What it became: an entry of the hourly chart or a set of ward observations.
    "reading_id" UUID,
    "note_id" UUID,

    CONSTRAINT "icu_device_readings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "icu_device_readings_chk" CHECK ("status" IN ('WAITING', 'ACCEPTED', 'REFUSED') AND ("status" = 'WAITING') = ("decided_by" IS NULL) AND ("status" <> 'REFUSED' OR length(btrim(COALESCE("reason", ''))) >= 3)
      AND ("status" = 'ACCEPTED') = (num_nonnulls("reading_id", "note_id") = 1))
);
CREATE UNIQUE INDEX "icu_device_readings_tenant_id_device_id_field_slot_at_key" ON "hms"."icu_device_readings"("tenant_id", "device_id", "field", "slot_at");
CREATE INDEX "icu_device_readings_tenant_id_admission_id_observed_at_idx" ON "hms"."icu_device_readings"("tenant_id", "admission_id", "observed_at");

-- ═════════ Links, tenant isolation, and what may still change ═════════
DO $$
DECLARE r record; t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['icu_readings', 'icu_limits', 'icu_infusions', 'icu_infusion_rates', 'icu_ventilation', 'icu_lines', 'icu_bundles', 'icu_bundle_checks', 'icu_goals', 'icu_scores', 'icu_devices', 'icu_device_beds', 'icu_device_readings'] LOOP
    EXECUTE format('CREATE UNIQUE INDEX %I ON hms.%I(tenant_id, id)', t || '_tenant_id_id_key', t);
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('icu_readings', 'admission_id', 'admissions'), ('icu_readings', 'corrects_id', 'icu_readings'), ('icu_limits', 'admission_id', 'admissions'),
    ('icu_infusions', 'admission_id', 'admissions'), ('icu_infusions', 'order_id', 'medicine_orders'), ('icu_infusion_rates', 'infusion_id', 'icu_infusions'), ('icu_infusion_rates', 'corrects_id', 'icu_infusion_rates'),
    ('icu_ventilation', 'admission_id', 'admissions'), ('icu_lines', 'admission_id', 'admissions'), ('icu_bundle_checks', 'admission_id', 'admissions'), ('icu_bundle_checks', 'bundle_id', 'icu_bundles'), ('icu_bundle_checks', 'corrects_id', 'icu_bundle_checks'),
    ('icu_goals', 'admission_id', 'admissions'), ('icu_scores', 'admission_id', 'admissions'), ('icu_devices', 'branch_id', 'branches'), ('icu_device_beds', 'device_id', 'icu_devices'), ('icu_device_beds', 'bed_id', 'beds'),
    ('icu_device_readings', 'device_id', 'icu_devices'), ('icu_device_readings', 'bed_id', 'beds'), ('icu_device_readings', 'admission_id', 'admissions'), ('icu_device_readings', 'reading_id', 'icu_readings'), ('icu_device_readings', 'note_id', 'admission_notes')) AS v(tbl, col, target)
  LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, %I) REFERENCES hms.%I(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.target);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['icu_readings', 'icu_limits', 'icu_infusions', 'icu_infusion_rates', 'icu_ventilation', 'icu_lines', 'icu_bundles', 'icu_bundle_checks', 'icu_goals', 'icu_scores', 'icu_devices', 'icu_device_beds', 'icu_device_readings'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
GRANT UPDATE ("ended_at", "ended_by", "end_note", "withdrawn_by", "withdrawn_reason") ON "hms"."icu_ventilation" TO "hms_app";
GRANT UPDATE ("removed_at", "removed_by", "removed_why", "withdrawn_by", "withdrawn_reason") ON "hms"."icu_lines" TO "hms_app";
GRANT UPDATE ("name", "items", "only_with", "active") ON "hms"."icu_bundles" TO "hms_app";
GRANT UPDATE ("outcome", "outcome_note", "closed_by", "closed_at") ON "hms"."icu_goals" TO "hms_app";
GRANT UPDATE ("name", "kind", "key_hash", "mapping", "keep_minutes", "last_seen_at", "problem", "problem_at", "ended_at", "ended_by") ON "hms"."icu_devices" TO "hms_app";
GRANT UPDATE ("to_at") ON "hms"."icu_device_beds" TO "hms_app";
GRANT UPDATE ("status", "decided_by", "decided_at", "reason", "reading_id", "note_id") ON "hms"."icu_device_readings" TO "hms_app";

-- A ventilator is one line on the stay's charges that grows while it runs. No other charge can change its quantity, and none once it is billed or waived.
CREATE FUNCTION "hms"."admission_charge_quantity_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'PENDING' OR OLD."source_type" NOT IN ('VENT_DAY', 'VENT_HOUR') THEN RAISE EXCEPTION 'the quantity of this charge cannot change'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "admission_charges_quantity" BEFORE UPDATE OF "quantity" ON "hms"."admission_charges" FOR EACH ROW WHEN (OLD."quantity" IS DISTINCT FROM NEW."quantity") EXECUTE FUNCTION "hms"."admission_charge_quantity_guard"();
GRANT UPDATE ("quantity") ON "hms"."admission_charges" TO "hms_app";

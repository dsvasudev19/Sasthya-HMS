-- Inpatient care: observations that can be corrected but never rewritten, the early-warning score and who answered it, medicine orders and the record of
-- every dose, fluids, handover, the discharge being prepared, the emergency treatment log and the theatre checklist.

-- ═════════ Observations and notes ═════════
-- A mistake is corrected by a second entry that points at the first and says why. Both stay. "score" is the early-warning score as it was worked out when
-- the readings were saved, with the scale in force then, so a later change of scale never changes what people saw.
ALTER TABLE "hms"."admission_notes"
  ADD COLUMN "score" JSONB,
  ADD COLUMN "corrects_id" UUID,
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "withdrawn" BOOLEAN NOT NULL DEFAULT false;
-- A withdrawal has nothing to say but its reason.
ALTER TABLE "hms"."admission_notes" DROP CONSTRAINT "admission_notes_chk";
ALTER TABLE "hms"."admission_notes" ADD CONSTRAINT "admission_notes_chk" CHECK (kind IN ('NOTE', 'VITALS', 'ROUND', 'ORDER') AND ("withdrawn" OR text IS NOT NULL OR vitals IS NOT NULL));
CREATE UNIQUE INDEX "admission_notes_tenant_id_id_key" ON "hms"."admission_notes"("tenant_id", "id");
CREATE UNIQUE INDEX "admission_notes_tenant_id_corrects_id_key" ON "hms"."admission_notes"("tenant_id", "corrects_id");
CREATE INDEX "admission_notes_admission_id_kind_created_at_idx" ON "hms"."admission_notes"("admission_id", "kind", "created_at");
ALTER TABLE "hms"."admission_notes" ADD CONSTRAINT "admission_notes_tenant_id_corrects_id_fkey" FOREIGN KEY ("tenant_id", "corrects_id") REFERENCES "hms"."admission_notes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."admission_notes" ADD CONSTRAINT "admission_notes_correction_chk" CHECK (("corrects_id" IS NULL AND NOT "withdrawn") OR ("corrects_id" IS NOT NULL AND length(btrim(COALESCE("reason", ''))) >= 3));

-- How this patient is watched: which SpO2 scale, whether the score applies in pregnancy, and an interval a doctor chose. The newest row counts.
CREATE TABLE "hms"."observation_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "spo2_scale" INTEGER NOT NULL DEFAULT 1,
    "pregnant" BOOLEAN,
    "interval_minutes" INTEGER,
    -- The response level when the interval was chosen. The interval stops counting as soon as the patient is above it.
    "interval_level" INTEGER,
    "reason" TEXT,
    "set_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "observation_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "observation_plans_chk" CHECK ("spo2_scale" IN (1, 2) AND ("interval_minutes" IS NULL OR ("interval_minutes" BETWEEN 5 AND 720 AND "interval_level" BETWEEN 0 AND 4)))
);
CREATE UNIQUE INDEX "observation_plans_tenant_id_id_key" ON "hms"."observation_plans"("tenant_id", "id");
CREATE INDEX "observation_plans_tenant_id_admission_id_created_at_idx" ON "hms"."observation_plans"("tenant_id", "admission_id", "created_at");

-- Raised when a score reaches a level that needs someone to come. Open until a named person says what they did; it never closes by itself because a later
-- score looks better. "since" keeps the time of the first unanswered one when a newer reading takes its place.
CREATE TABLE "hms"."deterioration_alerts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "note_id" UUID NOT NULL,
    -- 2 one reading scores 3, 3 total 5 or 6, 4 total 7 or more
    "level" INTEGER NOT NULL,
    "score" INTEGER NOT NULL,
    -- False when readings were missing: the score is then the least it can be.
    "complete" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "since" TIMESTAMPTZ(3) NOT NULL,
    "raised_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- How many times it has been sent again to the phones because nobody answered.
    "reminders" INTEGER NOT NULL DEFAULT 0,
    "acknowledged_by" UUID,
    "acknowledged_at" TIMESTAMPTZ(3),
    "action_taken" TEXT,

    CONSTRAINT "deterioration_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "deterioration_alerts_chk" CHECK (
      "level" BETWEEN 2 AND 4 AND "status" IN ('OPEN', 'ACKNOWLEDGED', 'SUPERSEDED', 'CLOSED')
      AND (("status" = 'ACKNOWLEDGED') = ("acknowledged_by" IS NOT NULL))
      AND ("status" <> 'ACKNOWLEDGED' OR ("acknowledged_at" IS NOT NULL AND length(btrim(COALESCE("action_taken", ''))) >= 3)))
);
CREATE UNIQUE INDEX "deterioration_alerts_tenant_id_id_key" ON "hms"."deterioration_alerts"("tenant_id", "id");
CREATE UNIQUE INDEX "deterioration_alerts_one_open_key" ON "hms"."deterioration_alerts"("tenant_id", "admission_id") WHERE "status" = 'OPEN';
CREATE INDEX "deterioration_alerts_tenant_id_status_branch_id_idx" ON "hms"."deterioration_alerts"("tenant_id", "status", "branch_id");
CREATE INDEX "deterioration_alerts_tenant_id_admission_id_idx" ON "hms"."deterioration_alerts"("tenant_id", "admission_id");

-- ═════════ Medicines on the ward and in the emergency room ═════════
-- An order is never edited: a change stops it and writes a new one that points back.
CREATE TABLE "hms"."medicine_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID,
    "er_visit_id" UUID,
    "medicine_id" UUID,
    "name" TEXT NOT NULL,
    "dose" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    -- Regular: the times of day (IST), and every how many days, counted from the first day.
    "times" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "every_days" INTEGER NOT NULL DEFAULT 1,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "stop_at" TIMESTAMPTZ(3),
    -- When needed: for what, how many in 24 hours, and how far apart.
    "prn_reason" TEXT,
    "prn_max_per_day" INTEGER,
    "prn_gap_minutes" INTEGER,
    "instructions" TEXT,
    "second_check" BOOLEAN NOT NULL DEFAULT false,
    "safety_check" JSONB,
    "replaces_id" UUID,
    -- The doctor whose order it is; "written_by" differs when a nurse wrote down a spoken order in an emergency.
    "ordered_by" UUID NOT NULL,
    "written_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ(3),
    "stopped_by" UUID,
    "stop_reason" TEXT,

    CONSTRAINT "medicine_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "medicine_orders_place_chk" CHECK (("admission_id" IS NULL) <> ("er_visit_id" IS NULL)),
    CONSTRAINT "medicine_orders_kind_chk" CHECK (
      ("kind" = 'REGULAR' AND cardinality("times") BETWEEN 1 AND 24 AND "every_days" BETWEEN 1 AND 90)
      OR ("kind" = 'PRN' AND cardinality("times") = 0 AND length(btrim(COALESCE("prn_reason", ''))) >= 3 AND "prn_max_per_day" BETWEEN 1 AND 48)
      OR ("kind" = 'ONCE' AND cardinality("times") = 0)),
    CONSTRAINT "medicine_orders_words_chk" CHECK (length(btrim("name")) >= 2 AND length(btrim("dose")) >= 1 AND length(btrim("route")) >= 2 AND ("stop_at" IS NULL OR "stop_at" > "start_at")),
    CONSTRAINT "medicine_orders_stopped_chk" CHECK ((("stopped_at" IS NULL) = ("stopped_by" IS NULL)) AND ("stopped_at" IS NULL OR length(btrim(COALESCE("stop_reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "medicine_orders_tenant_id_id_key" ON "hms"."medicine_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "medicine_orders_tenant_id_replaces_id_key" ON "hms"."medicine_orders"("tenant_id", "replaces_id");
CREATE INDEX "medicine_orders_tenant_id_admission_id_idx" ON "hms"."medicine_orders"("tenant_id", "admission_id");
CREATE INDEX "medicine_orders_tenant_id_er_visit_id_idx" ON "hms"."medicine_orders"("tenant_id", "er_visit_id");

-- What happened to each dose. "due_at" is the slot a regular dose belongs to, so one slot can be answered once, however many people press at the same time.
CREATE TABLE "hms"."medicine_doses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "due_at" TIMESTAMPTZ(3),
    "outcome" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "dose" TEXT,
    "reason" TEXT,
    "recorded_by" UUID NOT NULL,
    "second_by" UUID,
    "corrects_id" UUID,
    "correction_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medicine_doses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "medicine_doses_chk" CHECK (
      "outcome" IN ('GIVEN', 'WITHHELD', 'REFUSED', 'NOT_DONE')
      AND ("outcome" = 'GIVEN' OR "outcome" = 'NOT_DONE' OR length(btrim(COALESCE("reason", ''))) >= 3)
      AND ("outcome" <> 'NOT_DONE' OR "corrects_id" IS NOT NULL)
      AND ("corrects_id" IS NULL OR length(btrim(COALESCE("correction_reason", ''))) >= 3)
      AND ("second_by" IS NULL OR "second_by" <> "recorded_by"))
);
CREATE UNIQUE INDEX "medicine_doses_tenant_id_id_key" ON "hms"."medicine_doses"("tenant_id", "id");
CREATE UNIQUE INDEX "medicine_doses_tenant_id_corrects_id_key" ON "hms"."medicine_doses"("tenant_id", "corrects_id");
CREATE UNIQUE INDEX "medicine_doses_one_per_slot_key" ON "hms"."medicine_doses"("tenant_id", "order_id", "due_at") WHERE "corrects_id" IS NULL AND "due_at" IS NOT NULL;
CREATE INDEX "medicine_doses_tenant_id_order_id_at_idx" ON "hms"."medicine_doses"("tenant_id", "order_id", "at");

-- Answers to safety alerts on a ward or emergency order are kept like those on a prescription. "reason_code" groups them for review.
ALTER TABLE "hms"."safety_overrides" ADD COLUMN "medicine_order_id" UUID, ADD COLUMN "admission_id" UUID, ADD COLUMN IF NOT EXISTS "reason_code" TEXT;
CREATE INDEX "safety_overrides_tenant_id_medicine_order_id_idx" ON "hms"."safety_overrides"("tenant_id", "medicine_order_id");
ALTER TABLE "hms"."safety_overrides" DROP CONSTRAINT "safety_overrides_chk";
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_chk" CHECK (
  (("stage" = 'PRESCRIBE' AND num_nonnulls("consultation_id", "medicine_order_id", "admission_id") = 1 AND "dispense_id" IS NULL) OR ("stage" = 'DISPENSE' AND "dispense_id" IS NOT NULL))
  AND "level" IN ('STOP', 'CHECK')
  AND ("level" = 'CHECK' OR length(btrim(coalesce("reason", ''))) >= 10));
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_tenant_id_medicine_order_id_fkey" FOREIGN KEY ("tenant_id", "medicine_order_id") REFERENCES "hms"."medicine_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Nursing ═════════
CREATE TABLE "hms"."fluid_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ml" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "recorded_by" UUID NOT NULL,
    "corrects_id" UUID,
    "correction_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fluid_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fluid_entries_chk" CHECK (
      (("direction" = 'IN' AND "kind" IN ('ORAL', 'IV', 'BLOOD', 'TUBE_FEED', 'OTHER')) OR ("direction" = 'OUT' AND "kind" IN ('URINE', 'VOMIT', 'DRAIN', 'STOOL', 'ASPIRATE', 'OTHER')))
      -- Zero only as a correction: it takes the entry out of the totals.
      AND "ml" BETWEEN 0 AND 10000 AND ("ml" > 0 OR "corrects_id" IS NOT NULL)
      AND ("corrects_id" IS NULL OR length(btrim(COALESCE("correction_reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "fluid_entries_tenant_id_id_key" ON "hms"."fluid_entries"("tenant_id", "id");
CREATE UNIQUE INDEX "fluid_entries_tenant_id_corrects_id_key" ON "hms"."fluid_entries"("tenant_id", "corrects_id");
CREATE INDEX "fluid_entries_tenant_id_admission_id_at_idx" ON "hms"."fluid_entries"("tenant_id", "admission_id", "at");

CREATE TABLE "hms"."shift_handovers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "shift" TEXT NOT NULL,
    "shift_date" DATE NOT NULL,
    "situation" TEXT NOT NULL,
    "watch_for" TEXT,
    "to_do" TEXT,
    "given_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "taken_by" UUID,
    "taken_at" TIMESTAMPTZ(3),

    CONSTRAINT "shift_handovers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shift_handovers_chk" CHECK ("shift" IN ('MORNING', 'EVENING', 'NIGHT') AND length(btrim("situation")) >= 3 AND (("taken_by" IS NULL) = ("taken_at" IS NULL)) AND ("taken_by" IS NULL OR "taken_by" <> "given_by"))
);
CREATE UNIQUE INDEX "shift_handovers_tenant_id_id_key" ON "hms"."shift_handovers"("tenant_id", "id");
CREATE INDEX "shift_handovers_tenant_id_admission_id_created_at_idx" ON "hms"."shift_handovers"("tenant_id", "admission_id", "created_at");

-- The discharge while it is being prepared: the doctor's draft of the summary, and what the ward has to finish first. One per stay.
CREATE TABLE "hms"."discharge_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "draft" JSONB,
    -- Goes up with every save, so a draft open on two screens cannot silently replace the other.
    "version" INTEGER NOT NULL DEFAULT 0,
    "draft_by" UUID,
    "draft_at" TIMESTAMPTZ(3),
    "ward_checks" JSONB,
    "ward_by" UUID,
    "ward_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discharge_plans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "discharge_plans_tenant_id_id_key" ON "hms"."discharge_plans"("tenant_id", "id");
CREATE UNIQUE INDEX "discharge_plans_tenant_id_admission_id_key" ON "hms"."discharge_plans"("tenant_id", "admission_id");

-- ═════════ Emergency ═════════
-- Empty until someone who may triage has done it. An arrival entered in a hurry is treated as level 1 until then.
ALTER TABLE "hms"."er_visits" ADD COLUMN "triaged_at" TIMESTAMPTZ(3), ADD COLUMN "triaged_by" UUID;
UPDATE "hms"."er_visits" SET "triaged_at" = "arrived_at";
-- What was seen and done, in order. Nothing here is overwritten.
CREATE TABLE "hms"."er_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "er_visit_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT,
    "vitals" JSONB,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "by" UUID NOT NULL,
    "corrects_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "er_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "er_entries_chk" CHECK ("kind" IN ('NOTE', 'READINGS', 'TRIAGE', 'IDENTITY', 'WITHDRAWN') AND ("text" IS NOT NULL OR "vitals" IS NOT NULL) AND ("corrects_id" IS NULL OR length(btrim(COALESCE("reason", ''))) >= 3) AND ("kind" <> 'WITHDRAWN' OR "corrects_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "er_entries_tenant_id_id_key" ON "hms"."er_entries"("tenant_id", "id");
CREATE UNIQUE INDEX "er_entries_tenant_id_corrects_id_key" ON "hms"."er_entries"("tenant_id", "corrects_id");
CREATE INDEX "er_entries_tenant_id_er_visit_id_at_idx" ON "hms"."er_entries"("tenant_id", "er_visit_id", "at");

-- ═════════ Operation theatre ═════════
ALTER TABLE "hms"."surgeries" ADD COLUMN "arrived_at" TIMESTAMPTZ(3), ADD COLUMN "left_at" TIMESTAMPTZ(3);
-- The three stops of the surgical safety checklist. Each is answered once; a correction is a new row that points back.
CREATE TABLE "hms"."surgery_checks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "surgery_id" UUID NOT NULL,
    "phase" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "note" TEXT,
    "by" UUID NOT NULL,
    "corrects_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surgery_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "surgery_checks_chk" CHECK ("phase" IN ('SIGN_IN', 'TIME_OUT', 'SIGN_OUT') AND ("corrects_id" IS NULL OR length(btrim(COALESCE("reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "surgery_checks_tenant_id_id_key" ON "hms"."surgery_checks"("tenant_id", "id");
CREATE UNIQUE INDEX "surgery_checks_tenant_id_corrects_id_key" ON "hms"."surgery_checks"("tenant_id", "corrects_id");
CREATE UNIQUE INDEX "surgery_checks_one_per_phase_key" ON "hms"."surgery_checks"("tenant_id", "surgery_id", "phase") WHERE "corrects_id" IS NULL;

-- ═════════ Links ═════════
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('observation_plans', 'admission_id', 'admissions'), ('deterioration_alerts', 'admission_id', 'admissions'), ('deterioration_alerts', 'branch_id', 'branches'), ('deterioration_alerts', 'note_id', 'admission_notes'),
    ('medicine_orders', 'admission_id', 'admissions'), ('medicine_orders', 'er_visit_id', 'er_visits'), ('medicine_orders', 'medicine_id', 'medicines'), ('medicine_orders', 'replaces_id', 'medicine_orders'),
    ('medicine_doses', 'order_id', 'medicine_orders'), ('medicine_doses', 'corrects_id', 'medicine_doses'),
    ('fluid_entries', 'admission_id', 'admissions'), ('fluid_entries', 'corrects_id', 'fluid_entries'), ('shift_handovers', 'admission_id', 'admissions'), ('discharge_plans', 'admission_id', 'admissions'),
    ('er_entries', 'er_visit_id', 'er_visits'), ('er_entries', 'corrects_id', 'er_entries'), ('surgery_checks', 'surgery_id', 'surgeries'), ('surgery_checks', 'corrects_id', 'surgery_checks')) AS v(tbl, col, target)
  LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, %I) REFERENCES hms.%I(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.target);
  END LOOP;
END $$;

-- ═════════ Tenant isolation, and what may still change after it was written ═════════
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['observation_plans', 'deterioration_alerts', 'medicine_orders', 'medicine_doses', 'fluid_entries', 'shift_handovers', 'discharge_plans', 'er_entries', 'surgery_checks'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
GRANT UPDATE ("status", "reminders", "acknowledged_by", "acknowledged_at", "action_taken") ON "hms"."deterioration_alerts" TO "hms_app";
GRANT UPDATE ("stopped_at", "stopped_by", "stop_reason") ON "hms"."medicine_orders" TO "hms_app";
GRANT UPDATE ("taken_by", "taken_at") ON "hms"."shift_handovers" TO "hms_app";
GRANT UPDATE ON "hms"."discharge_plans" TO "hms_app";

-- ═════════ Giving medicines is its own permission ═════════
-- Built-in roles pick it up when the API starts. A role a hospital shaped itself keeps what it could do: whoever recorded nursing care with access to the clinical record.
UPDATE "platform"."tenant_roles" SET "permissions" = "permissions" || ARRAY['ipd:medicines']
 WHERE ("customized" OR NOT "is_system") AND "permissions" && ARRAY['vitals:write', 'vitals:*'] AND "permissions" && ARRAY['clinical:read', 'clinical:*'] AND NOT "permissions" && ARRAY['*', 'ipd:*', 'ipd:medicines'];

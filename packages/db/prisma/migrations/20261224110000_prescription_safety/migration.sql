-- Prescription safety: a patient's allergy status, who recorded what, the reasons given for going ahead despite an alert, and the
-- interaction rules a hospital enters for itself.

-- ═════════ Allergy status ═════════
-- "Nobody has asked" and "asked, none known" are different facts. patients.allergies stays the list every screen reads.
ALTER TABLE "hms"."patients" ADD COLUMN "allergy_status" TEXT NOT NULL DEFAULT 'NOT_RECORDED';
ALTER TABLE "hms"."patients" ADD COLUMN "allergy_confirmed_by" UUID;
ALTER TABLE "hms"."patients" ADD COLUMN "allergy_confirmed_at" TIMESTAMPTZ(3);

-- What the check found when a prescription was signed or a sale went through. Null on records from before the check existed.
ALTER TABLE "hms"."consultations" ADD COLUMN "safety_check" JSONB;
ALTER TABLE "hms"."dispenses" ADD COLUMN "safety_check" JSONB;

-- One row per recorded allergy, with its reaction and severity. Removing an allergy closes the row; the history stays.
CREATE TABLE "hms"."patient_allergies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "reaction" TEXT,
    "severity" TEXT,
    "recorded_by" UUID,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by" UUID,
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "patient_allergies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "patient_allergies_chk" CHECK (length(btrim("text")) > 0 AND ("severity" IS NULL OR "severity" IN ('MILD', 'MODERATE', 'SEVERE')))
);
CREATE UNIQUE INDEX "patient_allergies_tenant_id_id_key" ON "hms"."patient_allergies"("tenant_id", "id");
CREATE INDEX "patient_allergies_tenant_id_patient_id_idx" ON "hms"."patient_allergies"("tenant_id", "patient_id");
CREATE UNIQUE INDEX "patient_allergies_one_open" ON "hms"."patient_allergies"("tenant_id", "patient_id", lower("text")) WHERE "ended_at" IS NULL;
ALTER TABLE "hms"."patient_allergies" ADD CONSTRAINT "patient_allergies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."patient_allergies" ADD CONSTRAINT "patient_allergies_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing lists: a patient with allergies on file has them recorded; everyone else has simply never been asked. Row security applies to
-- the table owner too, so it is lifted for the owner only (the application role stays bound by it) and put back at once.
ALTER TABLE "hms"."patients" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."patients" SET "allergy_status" = 'RECORDED'
  WHERE EXISTS (SELECT 1 FROM unnest("allergies") a WHERE length(btrim(a)) > 0);
INSERT INTO "hms"."patient_allergies" ("id", "tenant_id", "patient_id", "text")
  SELECT gen_random_uuid(), x."tenant_id", x."id", x."text"
  FROM (SELECT DISTINCT ON (p."id", lower(btrim(a))) p."tenant_id", p."id", btrim(a) AS "text" FROM "hms"."patients" p, unnest(p."allergies") a WHERE length(btrim(a)) > 0 ORDER BY p."id", lower(btrim(a))) x;
ALTER TABLE "hms"."patients" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."patients" ADD CONSTRAINT "patients_allergy_status_chk" CHECK (
  "allergy_status" IN ('NOT_RECORDED', 'NONE_KNOWN', 'RECORDED')
  -- "None known" and a listed allergy can never stand side by side.
  AND ("allergy_status" <> 'NONE_KNOWN' OR coalesce(cardinality("allergies"), 0) = 0));

-- ═════════ Reasons for going ahead ═════════
CREATE TABLE "hms"."safety_overrides" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID,
    "stage" TEXT NOT NULL,
    "consultation_id" UUID,
    "dispense_id" UUID,
    "alert_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "medicine" TEXT,
    "allergy" TEXT,
    "source" TEXT,
    "reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "safety_overrides_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "safety_overrides_chk" CHECK (
      (("stage" = 'PRESCRIBE' AND "consultation_id" IS NOT NULL AND "dispense_id" IS NULL) OR ("stage" = 'DISPENSE' AND "dispense_id" IS NOT NULL))
      AND "level" IN ('STOP', 'CHECK')
      AND ("level" = 'CHECK' OR length(btrim(coalesce("reason", ''))) >= 10))
);
CREATE UNIQUE INDEX "safety_overrides_tenant_id_id_key" ON "hms"."safety_overrides"("tenant_id", "id");
CREATE INDEX "safety_overrides_tenant_id_consultation_id_idx" ON "hms"."safety_overrides"("tenant_id", "consultation_id");
CREATE INDEX "safety_overrides_tenant_id_dispense_id_idx" ON "hms"."safety_overrides"("tenant_id", "dispense_id");
CREATE INDEX "safety_overrides_tenant_id_patient_id_idx" ON "hms"."safety_overrides"("tenant_id", "patient_id");
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_tenant_id_consultation_id_fkey" FOREIGN KEY ("tenant_id", "consultation_id") REFERENCES "hms"."consultations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."safety_overrides" ADD CONSTRAINT "safety_overrides_tenant_id_dispense_id_fkey" FOREIGN KEY ("tenant_id", "dispense_id") REFERENCES "hms"."dispenses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ The hospital's own interaction rules ═════════
-- Empty until the hospital enters some. "a" and "b" are "ingredient:warfarin" or "atc:M01A"; the labels are for people.
CREATE TABLE "hms"."interaction_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "a" TEXT NOT NULL,
    "b" TEXT NOT NULL,
    "a_label" TEXT NOT NULL,
    "b_label" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "advice" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "entered_by" UUID NOT NULL,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "interaction_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "interaction_rules_chk" CHECK ("severity" IN ('CONTRAINDICATED', 'SERIOUS', 'CAUTION') AND length(btrim("advice")) > 0 AND length(btrim("source")) > 0)
);
CREATE UNIQUE INDEX "interaction_rules_tenant_id_id_key" ON "hms"."interaction_rules"("tenant_id", "id");
CREATE INDEX "interaction_rules_tenant_id_active_idx" ON "hms"."interaction_rules"("tenant_id", "active");
ALTER TABLE "hms"."interaction_rules" ADD CONSTRAINT "interaction_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Tenant isolation (RLS) ═════════
ALTER TABLE "hms"."patient_allergies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."patient_allergies" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."patient_allergies"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."safety_overrides" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."safety_overrides" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."safety_overrides"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."interaction_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."interaction_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."interaction_rules"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());

-- ═════════ Integrity ═════════
-- A reason is written once. An allergy can be closed but not rewritten or erased. A rule is switched off, not deleted.
REVOKE UPDATE, DELETE ON "hms"."safety_overrides" FROM "hms_app";
REVOKE UPDATE, DELETE ON "hms"."patient_allergies" FROM "hms_app";
GRANT UPDATE ("ended_by", "ended_at") ON "hms"."patient_allergies" TO "hms_app";
REVOKE DELETE ON "hms"."interaction_rules" FROM "hms_app";

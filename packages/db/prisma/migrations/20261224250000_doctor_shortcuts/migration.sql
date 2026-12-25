-- The doctor's screen: notes that save themselves without two people overwriting each other, corrections after signing that keep both versions,
-- a fixed list of reasons for going ahead despite an alert, and each doctor's own favourites, medicine sets and note templates.

-- ═════════ The note ═════════
ALTER TABLE "hms"."consultations"
  -- What the doctor found on examination, apart from what the patient said.
  ADD COLUMN "findings" TEXT,
  -- Goes up with every save of the draft. A save says which one it started from, so nobody writes over words they have not seen.
  ADD COLUMN "draft_rev" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "saved_at" TIMESTAMPTZ(3),
  ADD COLUMN "saved_by" UUID,
  -- 1 when signed; one more for each correction after that.
  ADD COLUMN "note_version" INTEGER NOT NULL DEFAULT 1,
  -- The note version in which the medicines last changed. The safety answers that count are the ones given for it.
  ADD COLUMN "rx_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "hms"."consultations" ADD CONSTRAINT "consultations_versions_chk" CHECK ("draft_rev" >= 0 AND "note_version" >= 1 AND "rx_version" BETWEEN 1 AND "note_version");

-- The order the doctor wrote the medicines in. Safety alerts name a line by its place.
ALTER TABLE "hms"."prescription_items" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

-- ═════════ Corrections after signing ═════════
-- One row per correction, holding the whole note as it stood before it. Written once.
CREATE TABLE "hms"."consultation_amendments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "consultation_id" UUID NOT NULL,
    -- The version this correction made; "before" is the version one lower.
    "version" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "changed" TEXT[] NOT NULL,
    "before" JSONB NOT NULL,
    "amended_by" UUID NOT NULL,
    "amended_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultation_amendments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "consultation_amendments_chk" CHECK ("version" >= 2 AND length(btrim("reason")) >= 3 AND cardinality("changed") > 0)
);
CREATE UNIQUE INDEX "consultation_amendments_tenant_id_id_key" ON "hms"."consultation_amendments"("tenant_id", "id");
CREATE UNIQUE INDEX "consultation_amendments_tenant_id_consultation_id_version_key" ON "hms"."consultation_amendments"("tenant_id", "consultation_id", "version");
ALTER TABLE "hms"."consultation_amendments" ADD CONSTRAINT "consultation_amendments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."consultation_amendments" ADD CONSTRAINT "consultation_amendments_tenant_id_consultation_id_fkey" FOREIGN KEY ("tenant_id", "consultation_id") REFERENCES "hms"."consultations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Reasons for going ahead ═════════
-- The reason chosen from the list, beside the words. Empty on answers given before the list existed.
ALTER TABLE "hms"."safety_overrides" ADD COLUMN "reason_code" TEXT, ADD COLUMN "rx_version" INTEGER NOT NULL DEFAULT 1;

-- ═════════ A doctor's own shortcuts ═════════
-- A favourite medicine with its usual dose, a set of medicines, or a note template. Each belongs to the person who made it.
CREATE TABLE "hms"."doctor_shortcuts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "doctor_shortcuts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "doctor_shortcuts_chk" CHECK ("kind" IN ('MEDICINE', 'SET', 'NOTE') AND length(btrim("name")) > 0)
);
CREATE UNIQUE INDEX "doctor_shortcuts_tenant_id_id_key" ON "hms"."doctor_shortcuts"("tenant_id", "id");
CREATE UNIQUE INDEX "doctor_shortcuts_tenant_id_owner_id_kind_name_key" ON "hms"."doctor_shortcuts"("tenant_id", "owner_id", "kind", "name");
ALTER TABLE "hms"."doctor_shortcuts" ADD CONSTRAINT "doctor_shortcuts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."doctor_shortcuts" ADD CONSTRAINT "doctor_shortcuts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "platform"."identities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- "What you often prescribe" reads one doctor's recent visits.
CREATE INDEX "consultations_tenant_id_doctor_id_completed_at_idx" ON "hms"."consultations"("tenant_id", "doctor_id", "completed_at");

-- ═════════ Video visits ═════════
-- A visit booked as video that the doctor does over the phone instead, because the patient cannot connect or the hospital has no video service.
ALTER TABLE "hms"."tele_sessions" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'VIDEO';
ALTER TABLE "hms"."tele_sessions" ADD CONSTRAINT "tele_sessions_mode_chk" CHECK ("mode" IN ('VIDEO', 'PHONE'));

-- ═════════ Documents ═════════
-- Why a file was taken out of a record, next to who did it and when.
ALTER TABLE "hms"."documents" ADD COLUMN "removed_reason" TEXT;

-- ═════════ Tenant isolation (RLS) ═════════
ALTER TABLE "hms"."consultation_amendments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."consultation_amendments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."consultation_amendments"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
ALTER TABLE "hms"."doctor_shortcuts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."doctor_shortcuts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."doctor_shortcuts"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());

-- ═════════ Integrity ═════════
REVOKE UPDATE, DELETE ON "hms"."consultation_amendments" FROM "hms_app";

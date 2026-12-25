-- Brings the migrated database level with schema.prisma. These objects were declared in the schema but no migration created
-- them, so a database built from the migrations could not sign anyone in.
-- Every step is written to be safe on a database that already has the object (for example one synced with `prisma db push`).

ALTER TYPE "hms"."PaymentMethod" ADD VALUE IF NOT EXISTS 'CHEQUE';
ALTER TYPE "hms"."PaymentMethod" ADD VALUE IF NOT EXISTS 'BANK_TRANSFER';

-- ═════════ Sign-in by email ═════════
ALTER TABLE "platform"."identities" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "platform"."identities" ALTER COLUMN "phone" DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "identities_email_key" ON "platform"."identities"("email");
-- An account that can be found by neither could never sign in.
ALTER TABLE "platform"."identities" DROP CONSTRAINT IF EXISTS "identities_contact_chk";
ALTER TABLE "platform"."identities" ADD CONSTRAINT "identities_contact_chk" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL) NOT VALID;

-- ═════════ Laboratory and doctors ═════════
ALTER TABLE "hms"."lab_tests" ADD COLUMN IF NOT EXISTS "department" TEXT;
ALTER TABLE "hms"."lab_tests" ADD COLUMN IF NOT EXISTS "method" TEXT;
ALTER TABLE "hms"."lab_tests" ADD COLUMN IF NOT EXISTS "turnaround_hours" INTEGER DEFAULT 4;
ALTER TABLE "hms"."lab_orders" ADD COLUMN IF NOT EXISTS "sample_barcode" TEXT;
ALTER TABLE "hms"."lab_orders" ADD COLUMN IF NOT EXISTS "clinical_notes" TEXT;
ALTER TABLE "hms"."lab_orders" ADD COLUMN IF NOT EXISTS "rejection_reason" TEXT;
ALTER TABLE "hms"."lab_order_items" ADD COLUMN IF NOT EXISTS "sample_barcode" TEXT;
ALTER TABLE "hms"."lab_order_items" ADD COLUMN IF NOT EXISTS "method" TEXT;
ALTER TABLE "hms"."doctor_profiles" ADD COLUMN IF NOT EXISTS "hpr_id" TEXT;

-- ═════════ Patient advances and ABDM records ═════════
CREATE TABLE IF NOT EXISTS "hms"."patient_advances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_no" TEXT NOT NULL,
    "patient_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "balance_paise" INTEGER NOT NULL,
    "method" "hms"."PaymentMethod" NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "received_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_advances_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "patient_advances_tenant_id_id_key" ON "hms"."patient_advances"("tenant_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "patient_advances_tenant_id_receipt_no_key" ON "hms"."patient_advances"("tenant_id", "receipt_no");
CREATE INDEX IF NOT EXISTS "patient_advances_tenant_id_patient_id_idx" ON "hms"."patient_advances"("tenant_id", "patient_id");
CREATE INDEX IF NOT EXISTS "patient_advances_tenant_id_created_at_idx" ON "hms"."patient_advances"("tenant_id", "created_at");

CREATE TABLE IF NOT EXISTS "hms"."abdm_facility_configs" (
    "tenant_id" UUID NOT NULL,
    "hfr_facility_id" TEXT,
    "facility_name" TEXT,
    "hip_id" TEXT,
    "client_id" TEXT,
    "client_secret" TEXT,
    "sandbox" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_facility_configs_pkey" PRIMARY KEY ("tenant_id")
);

CREATE TABLE IF NOT EXISTS "hms"."abdm_care_contexts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "care_context_ref" TEXT NOT NULL,
    "care_context_type" TEXT NOT NULL,
    "display" TEXT NOT NULL,
    "linked_abha_address" TEXT,
    "linked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_care_contexts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "abdm_care_contexts_tenant_id_id_key" ON "hms"."abdm_care_contexts"("tenant_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "abdm_care_contexts_tenant_id_patient_id_care_context_ref_key" ON "hms"."abdm_care_contexts"("tenant_id", "patient_id", "care_context_ref");
CREATE INDEX IF NOT EXISTS "abdm_care_contexts_tenant_id_patient_id_idx" ON "hms"."abdm_care_contexts"("tenant_id", "patient_id");

CREATE TABLE IF NOT EXISTS "hms"."abdm_consent_artifacts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "consent_id" TEXT NOT NULL,
    "patient_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'GRANTED',
    "purpose" TEXT NOT NULL DEFAULT 'CAETR',
    "hi_types" TEXT[] DEFAULT ARRAY['OPConsultation', 'Prescription', 'DischargeSummary']::TEXT[],
    "date_from" TIMESTAMPTZ(3) NOT NULL,
    "date_to" TIMESTAMPTZ(3) NOT NULL,
    "expiry" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_consent_artifacts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "abdm_consent_artifacts_tenant_id_id_key" ON "hms"."abdm_consent_artifacts"("tenant_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "abdm_consent_artifacts_tenant_id_consent_id_key" ON "hms"."abdm_consent_artifacts"("tenant_id", "consent_id");
CREATE INDEX IF NOT EXISTS "abdm_consent_artifacts_tenant_id_patient_id_idx" ON "hms"."abdm_consent_artifacts"("tenant_id", "patient_id");

-- ═════════ Foreign keys, integrity and row level security ═════════
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_advances', 'abdm_facility_configs', 'abdm_care_contexts', 'abdm_consent_artifacts'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('hms.%I', t)::regclass AND conname = t || '_tenant_id_fkey') THEN
      EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    END IF;
    IF t <> 'abdm_facility_configs' AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('hms.%I', t)::regclass AND conname = t || '_tenant_id_patient_id_fkey') THEN
      EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, patient_id) REFERENCES hms.patients(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_patient_id_fkey');
    END IF;
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON hms.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON hms.%I TO hms_app', t);
    EXECUTE format('REVOKE DELETE ON hms.%I FROM hms_app', t);
  END LOOP;
END $$;

-- An advance can never be spent below zero or grow past what was paid in.
ALTER TABLE "hms"."patient_advances" DROP CONSTRAINT IF EXISTS "patient_advances_chk";
ALTER TABLE "hms"."patient_advances" ADD CONSTRAINT "patient_advances_chk" CHECK ("amount_paise" > 0 AND "balance_paise" >= 0 AND "balance_paise" <= "amount_paise");

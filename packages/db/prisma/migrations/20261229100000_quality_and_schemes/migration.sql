-- Incident reports, the document register and committee notes (optional module "quality"); extra fields a hospital adds to the visit note; and the
-- packages, limits and papers of government schemes in the insurance desk.

-- ═════════ Incidents ═════════
-- What was reported never changes. Without "reported_by" the report is anonymous: nothing here, nor the audit trail, says who made it.
CREATE TABLE "hms"."incidents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "incident_no" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "near_miss" BOOLEAN NOT NULL DEFAULT false,
    "happened_at" TIMESTAMPTZ(3) NOT NULL,
    "area" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "action_taken" TEXT,
    "reported_harm" TEXT NOT NULL,
    "harm" TEXT NOT NULL,
    "patient_id" UUID,
    "reported_by" UUID,
    -- The record another module already keeps of the same event; its details stay there.
    "source_kind" TEXT,
    "source_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'REPORTED',
    "owner_id" UUID,
    "triaged_by" UUID,
    "triaged_at" TIMESTAMPTZ(3),
    "cause" TEXT,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "incidents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "incidents_kind_chk" CHECK ("kind" IN ('MEDICINE', 'FALL', 'SHARPS', 'PROCEDURE', 'IDENTITY', 'TEST', 'INFECTION', 'SKIN', 'BLOOD', 'DEVICE', 'WASTE', 'BEHAVIOUR', 'FACILITY', 'OTHER')),
    CONSTRAINT "incidents_harm_chk" CHECK ("harm" IN ('NONE', 'LOW', 'MODERATE', 'SEVERE', 'DEATH') AND "reported_harm" IN ('NONE', 'LOW', 'MODERATE', 'SEVERE', 'DEATH')),
    CONSTRAINT "incidents_source_chk" CHECK (num_nonnulls("source_kind", "source_id") <> 1 AND ("source_kind" IS NULL OR "source_kind" IN ('BLOOD_REACTION', 'DEVICE_EVENT', 'WASTE_ACCIDENT'))),
    -- Of an injury to staff only the fact is kept here, never who was hurt.
    CONSTRAINT "incidents_sharps_chk" CHECK ("kind" <> 'SHARPS' OR "patient_id" IS NULL),
    CONSTRAINT "incidents_status_chk" CHECK ("status" IN ('REPORTED', 'OPEN', 'CLOSED') AND ("status" = 'REPORTED' OR ("triaged_by" IS NOT NULL AND "owner_id" IS NOT NULL)) AND ("status" = 'CLOSED') = ("closed_by" IS NOT NULL)),
    CONSTRAINT "incidents_closer_chk" CHECK ("closed_by" IS NULL OR ("closed_by" IS DISTINCT FROM "reported_by" AND "closed_by" IS DISTINCT FROM "owner_id"))
);
CREATE UNIQUE INDEX "incidents_tenant_id_incident_no_key" ON "hms"."incidents"("tenant_id", "incident_no");
CREATE UNIQUE INDEX "incidents_tenant_id_source_kind_source_id_key" ON "hms"."incidents"("tenant_id", "source_kind", "source_id");
CREATE INDEX "incidents_tenant_id_branch_id_status_idx" ON "hms"."incidents"("tenant_id", "branch_id", "status");
CREATE INDEX "incidents_tenant_id_happened_at_idx" ON "hms"."incidents"("tenant_id", "happened_at");
CREATE INDEX "incidents_tenant_id_patient_id_idx" ON "hms"."incidents"("tenant_id", "patient_id");

CREATE TABLE "hms"."incident_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "by_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "incident_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "incident_notes_kind_chk" CHECK ("kind" IN ('TRIAGE', 'NOTE', 'CAUSE', 'ACTION', 'CLOSED', 'REOPENED'))
);
CREATE INDEX "incident_notes_tenant_id_incident_id_at_idx" ON "hms"."incident_notes"("tenant_id", "incident_id", "at");

-- ═════════ Audits and committee meetings ═════════
CREATE TABLE "hms"."quality_meetings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "held_on" DATE NOT NULL,
    "present" TEXT,
    "notes" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_meetings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "quality_meetings_kind_chk" CHECK ("kind" IN ('AUDIT', 'COMMITTEE'))
);
CREATE INDEX "quality_meetings_tenant_id_held_on_idx" ON "hms"."quality_meetings"("tenant_id", "held_on");

-- What has to be done about an incident, an audit or a meeting. The task itself, with its owner and due date, is in "tasks".
CREATE TABLE "hms"."quality_actions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID,
    "meeting_id" UUID,
    "task_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "quality_actions_of_chk" CHECK (num_nonnulls("incident_id", "meeting_id") = 1)
);
CREATE INDEX "quality_actions_tenant_id_incident_id_idx" ON "hms"."quality_actions"("tenant_id", "incident_id");
CREATE INDEX "quality_actions_tenant_id_meeting_id_idx" ON "hms"."quality_actions"("tenant_id", "meeting_id");
CREATE INDEX "quality_actions_tenant_id_task_id_idx" ON "hms"."quality_actions"("tenant_id", "task_id");

-- ═════════ Policies and procedures ═════════
CREATE TABLE "hms"."quality_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "department" TEXT,
    "review_on" DATE,
    "must_read" BOOLEAN NOT NULL DEFAULT false,
    "retired_at" TIMESTAMPTZ(3),
    "retired_by" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "quality_documents_chk" CHECK ("kind" IN ('POLICY', 'SOP', 'FORM', 'OTHER') AND ("retired_at" IS NULL) = ("retired_by" IS NULL))
);
CREATE UNIQUE INDEX "quality_documents_tenant_id_code_key" ON "hms"."quality_documents"("tenant_id", "code");

CREATE TABLE "hms"."quality_document_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "changes" TEXT,
    "approved_by_name" TEXT,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_document_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "quality_document_versions_tenant_id_document_id_version_key" ON "hms"."quality_document_versions"("tenant_id", "document_id", "version");

CREATE TABLE "hms"."quality_document_reads" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "read_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_document_reads_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "quality_document_reads_tenant_id_version_id_identity_id_key" ON "hms"."quality_document_reads"("tenant_id", "version_id", "identity_id");

-- ═════════ Fields a hospital adds to the visit note, by speciality ═════════
CREATE TABLE "hms"."visit_fields" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "specialty" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "unit" TEXT,
    "options" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "min" DECIMAL(12,3),
    "max" DECIMAL(12,3),
    "position" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_fields_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "visit_fields_chk" CHECK ("kind" IN ('NUMBER', 'CHOICE', 'TEXT', 'DATE') AND ("kind" <> 'CHOICE' OR cardinality("options") >= 2) AND ("kind" = 'NUMBER' OR num_nonnulls("unit", "min", "max") = 0) AND ("min" IS NULL OR "max" IS NULL OR "min" < "max"))
);
CREATE UNIQUE INDEX "visit_fields_tenant_id_specialty_label_key" ON "hms"."visit_fields"("tenant_id", "specialty", "label");
-- [{ id, label, kind, unit, value }]: the name and unit as they were when it was written, so that a note reads the same for ever.
ALTER TABLE "hms"."consultations" ADD COLUMN "extra" JSONB;

-- ═════════ Government schemes ═════════
-- How long the scheme gives, as the hospital entered it: hours from admission to ask for pre-authorisation, days from discharge to send the claim.
ALTER TABLE "hms"."payers" ADD COLUMN "preauth_hours" INTEGER, ADD COLUMN "submit_days" INTEGER;
ALTER TABLE "hms"."payers" ADD CONSTRAINT "payers_limits_chk" CHECK (("preauth_hours" IS NULL OR "preauth_hours" BETWEEN 0 AND 720) AND ("submit_days" IS NULL OR "submit_days" BETWEEN 0 AND 365));
-- The beneficiary's number in full, sealed. "member_id" then holds only its last four characters.
ALTER TABLE "hms"."patient_policies" ADD COLUMN "beneficiary_sealed" TEXT;

-- The hospital's own copy of the scheme's list. Nothing is delivered with the product.
CREATE TABLE "hms"."scheme_packages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "specialty" TEXT,
    "rate_paise" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scheme_packages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scheme_packages_chk" CHECK ("rate_paise" > 0 AND length(btrim("code")) > 0)
);
CREATE UNIQUE INDEX "scheme_packages_tenant_id_payer_id_code_key" ON "hms"."scheme_packages"("tenant_id", "payer_id", "code");

-- The packages of one claim, with the code and rate as they were on the day.
CREATE TABLE "hms"."claim_packages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rate_paise" INTEGER NOT NULL,
    "added_by" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by" UUID,
    "removed_at" TIMESTAMPTZ(3),

    CONSTRAINT "claim_packages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_packages_chk" CHECK (("removed_by" IS NULL) = ("removed_at" IS NULL))
);
CREATE INDEX "claim_packages_tenant_id_claim_id_idx" ON "hms"."claim_packages"("tenant_id", "claim_id");

-- What a patient under a scheme may be asked to pay after all, and why. Without one the counter takes nothing for a covered stay.
CREATE TABLE "hms"."claim_patient_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "allowed_by" UUID NOT NULL,
    "allowed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_patient_charges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_patient_charges_chk" CHECK ("amount_paise" > 0 AND length(btrim("reason")) >= 5)
);
CREATE INDEX "claim_patient_charges_tenant_id_claim_id_idx" ON "hms"."claim_patient_charges"("tenant_id", "claim_id");

-- ═════════ Links, tenant isolation, and what may still change ═════════
DO $$
DECLARE r record; t TEXT; tables TEXT[] := ARRAY['incidents', 'incident_notes', 'quality_meetings', 'quality_actions', 'quality_documents', 'quality_document_versions', 'quality_document_reads', 'visit_fields', 'scheme_packages', 'claim_packages', 'claim_patient_charges'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('CREATE UNIQUE INDEX %I ON hms.%I(tenant_id, id)', t || '_tenant_id_id_key', t);
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('incidents', 'branch_id', 'branches'), ('incidents', 'patient_id', 'patients'), ('incident_notes', 'incident_id', 'incidents'), ('quality_meetings', 'branch_id', 'branches'),
    ('quality_actions', 'incident_id', 'incidents'), ('quality_actions', 'meeting_id', 'quality_meetings'), ('quality_actions', 'task_id', 'tasks'),
    ('quality_document_versions', 'document_id', 'quality_documents'), ('quality_document_reads', 'version_id', 'quality_document_versions'),
    ('scheme_packages', 'payer_id', 'payers'), ('claim_packages', 'claim_id', 'claims'), ('claim_packages', 'package_id', 'scheme_packages'), ('claim_patient_charges', 'claim_id', 'claims')) AS v(tbl, col, target)
  LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, %I) REFERENCES hms.%I(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.target);
  END LOOP;
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
GRANT UPDATE ("harm", "status", "patient_id", "source_kind", "source_id", "owner_id", "triaged_by", "triaged_at", "cause", "closed_by", "closed_at") ON "hms"."incidents" TO "hms_app";
GRANT UPDATE ("title", "department", "review_on", "must_read", "retired_at", "retired_by") ON "hms"."quality_documents" TO "hms_app";
GRANT UPDATE ("specialty", "label", "unit", "options", "min", "max", "position", "active") ON "hms"."visit_fields" TO "hms_app";
GRANT UPDATE ("name", "specialty", "rate_paise", "active", "updated_by", "updated_at") ON "hms"."scheme_packages" TO "hms_app";
GRANT UPDATE ("removed_by", "removed_at") ON "hms"."claim_packages" TO "hms_app";

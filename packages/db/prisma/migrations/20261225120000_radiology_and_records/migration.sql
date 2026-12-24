-- Radiology, coded diagnoses and the medical records department.
-- Reports, declarations and file movements are append-only; an image belongs to one examination; every finished stay has a case file.

ALTER TYPE "hms"."InvoiceSource" ADD VALUE IF NOT EXISTS 'RADIOLOGY';

-- ═════════ Tables ═════════
CREATE TABLE "hms"."imaging_studies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "body_part" TEXT,
    "price_paise" INTEGER NOT NULL DEFAULT 0,
    "preparation" TEXT,
    "contrast" BOOLEAN NOT NULL DEFAULT false,
    "obstetric" BOOLEAN NOT NULL DEFAULT false,
    "duration_minutes" INTEGER NOT NULL DEFAULT 15,
    "turnaround_hours" INTEGER NOT NULL DEFAULT 24,
    "template" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "imaging_studies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_studies_tenant_id_id_key" ON "hms"."imaging_studies"("tenant_id", "id");
CREATE UNIQUE INDEX "imaging_studies_tenant_id_code_key" ON "hms"."imaging_studies"("tenant_id", "code");

CREATE TABLE "hms"."imaging_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "ae_title" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imaging_rooms_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_rooms_tenant_id_id_key" ON "hms"."imaging_rooms"("tenant_id", "id");
CREATE UNIQUE INDEX "imaging_rooms_tenant_id_branch_id_name_key" ON "hms"."imaging_rooms"("tenant_id", "branch_id", "name");

CREATE TABLE "hms"."imaging_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "accession_no" TEXT NOT NULL,
    "patient_id" UUID NOT NULL,
    "study_id" UUID NOT NULL,
    "study_name" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "body_part" TEXT,
    "laterality" TEXT,
    "contrast" BOOLEAN NOT NULL DEFAULT false,
    "obstetric" BOOLEAN NOT NULL DEFAULT false,
    "price_paise" INTEGER NOT NULL,
    "consultation_id" UUID,
    "admission_id" UUID,
    "er_visit_id" UUID,
    "ordered_by" UUID NOT NULL,
    "referred_by" TEXT,
    "clinical_question" TEXT NOT NULL,
    "urgency" TEXT NOT NULL DEFAULT 'ROUTINE',
    "pregnancy" TEXT NOT NULL DEFAULT 'NOT_ASKED',
    "screening" JSONB,
    "status" TEXT NOT NULL DEFAULT 'ORDERED',
    "room_id" UUID,
    "slot_start" TIMESTAMPTZ(3),
    "slot_end" TIMESTAMPTZ(3),
    "arrived_at" TIMESTAMPTZ(3),
    "performed_at" TIMESTAMPTZ(3),
    "performed_by" UUID,
    "dose" JSONB,
    "contrast_given" TEXT,
    "perform_note" TEXT,
    "study_uid" TEXT NOT NULL,
    "invoice_id" UUID,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "report_version" INTEGER NOT NULL DEFAULT 0,
    "verification" TEXT,
    "released_at" TIMESTAMPTZ(3),
    "released_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imaging_orders_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_orders_tenant_id_id_key" ON "hms"."imaging_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "imaging_orders_tenant_id_accession_no_key" ON "hms"."imaging_orders"("tenant_id", "accession_no");
CREATE UNIQUE INDEX "imaging_orders_tenant_id_invoice_id_key" ON "hms"."imaging_orders"("tenant_id", "invoice_id");
CREATE INDEX "imaging_orders_tenant_id_branch_id_status_created_at_idx" ON "hms"."imaging_orders"("tenant_id", "branch_id", "status", "created_at");
CREATE INDEX "imaging_orders_tenant_id_patient_id_idx" ON "hms"."imaging_orders"("tenant_id", "patient_id");
CREATE INDEX "imaging_orders_tenant_id_room_id_slot_start_idx" ON "hms"."imaging_orders"("tenant_id", "room_id", "slot_start");

CREATE TABLE "hms"."imaging_form_f" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "centre_reg_no" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "declared_at" TIMESTAMPTZ(3),
    "doctor_declared_at" TIMESTAMPTZ(3),
    "doctor_declared_by" UUID,
    "reason" TEXT,
    "saved_by" UUID NOT NULL,
    "saved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imaging_form_f_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_form_f_tenant_id_id_key" ON "hms"."imaging_form_f"("tenant_id", "id");
CREATE UNIQUE INDEX "imaging_form_f_tenant_id_order_id_revision_key" ON "hms"."imaging_form_f"("tenant_id", "order_id", "revision");

CREATE TABLE "hms"."imaging_reports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "report_version" INTEGER,
    "technique" TEXT,
    "findings" TEXT NOT NULL,
    "impression" TEXT NOT NULL,
    "critical" BOOLEAN NOT NULL DEFAULT false,
    "critical_text" TEXT,
    "reason" TEXT,
    "verification" TEXT,
    "written_by" UUID NOT NULL,
    "issued_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imaging_reports_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_reports_tenant_id_id_key" ON "hms"."imaging_reports"("tenant_id", "id");
CREATE UNIQUE INDEX "imaging_reports_tenant_id_order_id_revision_key" ON "hms"."imaging_reports"("tenant_id", "order_id", "revision");

CREATE TABLE "hms"."imaging_alerts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'CRITICAL',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "doctor_id" UUID,
    "admission_doctor_id" UUID,
    "raised_by" UUID NOT NULL,
    "raised_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "escalated_at" TIMESTAMPTZ(3),
    "acknowledged_by" UUID,
    "acknowledged_at" TIMESTAMPTZ(3),
    "ack_via" TEXT,
    "action_taken" TEXT,
    "informed_name" TEXT,
    "informed_at" TIMESTAMPTZ(3),
    "superseded_at" TIMESTAMPTZ(3),

    CONSTRAINT "imaging_alerts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_alerts_tenant_id_id_key" ON "hms"."imaging_alerts"("tenant_id", "id");
CREATE UNIQUE INDEX "imaging_alerts_tenant_id_order_id_revision_key" ON "hms"."imaging_alerts"("tenant_id", "order_id", "revision");
CREATE INDEX "imaging_alerts_tenant_id_status_raised_at_idx" ON "hms"."imaging_alerts"("tenant_id", "status", "raised_at");
CREATE INDEX "imaging_alerts_tenant_id_patient_id_idx" ON "hms"."imaging_alerts"("tenant_id", "patient_id");

CREATE TABLE "hms"."imaging_files" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'UPLOAD',
    "study_uid" TEXT,
    "series_uid" TEXT,
    "sop_uid" TEXT,
    "sop_class" TEXT,
    "transfer_syntax" TEXT,
    "modality" TEXT,
    "series_no" INTEGER,
    "instance_no" INTEGER,
    "series_text" TEXT,
    "rows" INTEGER,
    "columns" INTEGER,
    "frames" INTEGER,
    "header" JSONB,
    "mismatch" JSONB,
    "mismatch_reason" TEXT,
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,
    "remove_reason" TEXT,

    CONSTRAINT "imaging_files_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "imaging_files_tenant_id_id_key" ON "hms"."imaging_files"("tenant_id", "id");
CREATE INDEX "imaging_files_tenant_id_order_id_series_no_instance_no_idx" ON "hms"."imaging_files"("tenant_id", "order_id", "series_no", "instance_no");
CREATE INDEX "imaging_files_tenant_id_patient_id_idx" ON "hms"."imaging_files"("tenant_id", "patient_id");

CREATE TABLE "hms"."code_sets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "system" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "file_name" TEXT,
    "sha256" TEXT NOT NULL,
    "code_count" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "imported_by" UUID NOT NULL,
    "imported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(3),

    CONSTRAINT "code_sets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "code_sets_tenant_id_id_key" ON "hms"."code_sets"("tenant_id", "id");

CREATE TABLE "hms"."diagnosis_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code_set_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "billable" BOOLEAN NOT NULL DEFAULT true,
    "search" TEXT NOT NULL,

    CONSTRAINT "diagnosis_codes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "diagnosis_codes_tenant_id_id_key" ON "hms"."diagnosis_codes"("tenant_id", "id");
CREATE UNIQUE INDEX "diagnosis_codes_tenant_id_code_set_id_code_key" ON "hms"."diagnosis_codes"("tenant_id", "code_set_id", "code");

CREATE TABLE "hms"."code_favourites" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "system" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_favourites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "code_favourites_tenant_id_id_key" ON "hms"."code_favourites"("tenant_id", "id");
CREATE UNIQUE INDEX "code_favourites_tenant_id_identity_id_system_code_key" ON "hms"."code_favourites"("tenant_id", "identity_id", "system", "code");

CREATE TABLE "hms"."diagnoses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "consultation_id" UUID,
    "admission_id" UUID,
    "er_visit_id" UUID,
    "stage" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "certainty" TEXT NOT NULL,
    "system" TEXT,
    "version" TEXT,
    "code" TEXT,
    "text" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "from_note" BOOLEAN NOT NULL DEFAULT false,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by" UUID,
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "diagnoses_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "diagnoses_tenant_id_id_key" ON "hms"."diagnoses"("tenant_id", "id");
CREATE INDEX "diagnoses_tenant_id_patient_id_idx" ON "hms"."diagnoses"("tenant_id", "patient_id");
CREATE INDEX "diagnoses_tenant_id_consultation_id_idx" ON "hms"."diagnoses"("tenant_id", "consultation_id");
CREATE INDEX "diagnoses_tenant_id_admission_id_idx" ON "hms"."diagnoses"("tenant_id", "admission_id");
CREATE INDEX "diagnoses_tenant_id_er_visit_id_idx" ON "hms"."diagnoses"("tenant_id", "er_visit_id");
CREATE INDEX "diagnoses_tenant_id_system_code_recorded_at_idx" ON "hms"."diagnoses"("tenant_id", "system", "code", "recorded_at");

CREATE TABLE "hms"."procedures_done" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "surgery_id" UUID,
    "text" TEXT NOT NULL,
    "system" TEXT,
    "version" TEXT,
    "code" TEXT,
    "done_on" DATE NOT NULL,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by" UUID,
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "procedures_done_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "procedures_done_tenant_id_id_key" ON "hms"."procedures_done"("tenant_id", "id");
CREATE INDEX "procedures_done_tenant_id_admission_id_idx" ON "hms"."procedures_done"("tenant_id", "admission_id");

CREATE TABLE "hms"."record_files" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3),
    "received_by" UUID,
    "location" TEXT,
    "held_by" TEXT,
    "due_back" DATE,
    "locked_at" TIMESTAMPTZ(3),
    "locked_by" UUID,
    "hold_reason" TEXT,
    "hold_at" TIMESTAMPTZ(3),
    "hold_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_files_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "record_files_tenant_id_id_key" ON "hms"."record_files"("tenant_id", "id");
CREATE UNIQUE INDEX "record_files_tenant_id_admission_id_key" ON "hms"."record_files"("tenant_id", "admission_id");
CREATE INDEX "record_files_tenant_id_branch_id_locked_at_idx" ON "hms"."record_files"("tenant_id", "branch_id", "locked_at");
CREATE INDEX "record_files_tenant_id_patient_id_idx" ON "hms"."record_files"("tenant_id", "patient_id");

CREATE TABLE "hms"."record_file_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "item_key" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "note" TEXT,
    "marked_by" UUID NOT NULL,
    "marked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_file_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "record_file_items_tenant_id_id_key" ON "hms"."record_file_items"("tenant_id", "id");
CREATE UNIQUE INDEX "record_file_items_tenant_id_file_id_item_key_key" ON "hms"."record_file_items"("tenant_id", "file_id", "item_key");

CREATE TABLE "hms"."record_deficiencies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "item_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "doctor_id" UUID NOT NULL,
    "task_id" UUID,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "reminders" INTEGER NOT NULL DEFAULT 0,
    "reminded_at" TIMESTAMPTZ(3),
    "raised_by" UUID NOT NULL,
    "raised_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "record_deficiencies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "record_deficiencies_tenant_id_id_key" ON "hms"."record_deficiencies"("tenant_id", "id");
CREATE INDEX "record_deficiencies_tenant_id_resolved_at_doctor_id_idx" ON "hms"."record_deficiencies"("tenant_id", "resolved_at", "doctor_id");
CREATE INDEX "record_deficiencies_tenant_id_file_id_idx" ON "hms"."record_deficiencies"("tenant_id", "file_id");

CREATE TABLE "hms"."record_movements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "to_whom" TEXT,
    "purpose" TEXT,
    "location" TEXT,
    "due_back" DATE,
    "moved_by" UUID NOT NULL,
    "moved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_movements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "record_movements_tenant_id_id_key" ON "hms"."record_movements"("tenant_id", "id");
CREATE INDEX "record_movements_tenant_id_file_id_idx" ON "hms"."record_movements"("tenant_id", "file_id");

CREATE TABLE "hms"."record_amendments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "written_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_amendments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "record_amendments_tenant_id_id_key" ON "hms"."record_amendments"("tenant_id", "id");
CREATE INDEX "record_amendments_tenant_id_file_id_idx" ON "hms"."record_amendments"("tenant_id", "file_id");

CREATE TABLE "hms"."record_releases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "request_no" TEXT NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID,
    "requested_by" TEXT NOT NULL,
    "relation" TEXT,
    "authority" TEXT NOT NULL,
    "authority_ref" TEXT,
    "id_proof" TEXT,
    "asked" TEXT NOT NULL,
    "medico_legal" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "taken_by" UUID NOT NULL,
    "given" TEXT,
    "given_to" TEXT,
    "copies" INTEGER,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "refusal" TEXT,

    CONSTRAINT "record_releases_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "record_releases_tenant_id_id_key" ON "hms"."record_releases"("tenant_id", "id");
CREATE UNIQUE INDEX "record_releases_tenant_id_request_no_key" ON "hms"."record_releases"("tenant_id", "request_no");
CREATE INDEX "record_releases_tenant_id_branch_id_status_requested_at_idx" ON "hms"."record_releases"("tenant_id", "branch_id", "status", "requested_at");
CREATE INDEX "record_releases_tenant_id_patient_id_idx" ON "hms"."record_releases"("tenant_id", "patient_id");

CREATE TABLE "hms"."mlc_cases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "mlc_no" TEXT NOT NULL,
    "patient_id" UUID,
    "patient_label" TEXT NOT NULL,
    "admission_id" UUID,
    "er_visit_id" UUID,
    "nature" TEXT NOT NULL,
    "history" TEXT NOT NULL,
    "brought_by" TEXT,
    "marks" TEXT,
    "injuries" TEXT,
    "examined_at" TIMESTAMPTZ(3) NOT NULL,
    "examined_by" UUID NOT NULL,
    "police_station" TEXT,
    "intimated_at" TIMESTAMPTZ(3),
    "intimation_mode" TEXT,
    "police_officer" TEXT,
    "police_ref" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mlc_cases_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "mlc_cases_tenant_id_id_key" ON "hms"."mlc_cases"("tenant_id", "id");
CREATE UNIQUE INDEX "mlc_cases_tenant_id_mlc_no_key" ON "hms"."mlc_cases"("tenant_id", "mlc_no");
CREATE INDEX "mlc_cases_tenant_id_branch_id_created_at_idx" ON "hms"."mlc_cases"("tenant_id", "branch_id", "created_at");
CREATE INDEX "mlc_cases_tenant_id_patient_id_idx" ON "hms"."mlc_cases"("tenant_id", "patient_id");

CREATE TABLE "hms"."birth_register" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "register_no" TEXT NOT NULL,
    "mother_id" UUID NOT NULL,
    "admission_id" UUID,
    "baby_id" UUID,
    "born_at" TIMESTAMPTZ(3) NOT NULL,
    "sex" TEXT NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'LIVE',
    "weight_grams" INTEGER,
    "gestation_weeks" INTEGER,
    "delivery_mode" TEXT NOT NULL,
    "birth_order" INTEGER NOT NULL DEFAULT 1,
    "father_name" TEXT,
    "attended_by" TEXT NOT NULL,
    "reported_on" DATE,
    "registrar_ref" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "birth_register_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "birth_register_tenant_id_id_key" ON "hms"."birth_register"("tenant_id", "id");
CREATE UNIQUE INDEX "birth_register_tenant_id_register_no_key" ON "hms"."birth_register"("tenant_id", "register_no");
CREATE INDEX "birth_register_tenant_id_branch_id_born_at_idx" ON "hms"."birth_register"("tenant_id", "branch_id", "born_at");

CREATE TABLE "hms"."death_register" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "register_no" TEXT NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID,
    "er_visit_id" UUID,
    "died_at" TIMESTAMPTZ(3) NOT NULL,
    "immediate_cause" TEXT NOT NULL,
    "antecedent_cause" TEXT,
    "underlying_cause" TEXT,
    "other_conditions" TEXT,
    "manner" TEXT NOT NULL,
    "certified_by" UUID NOT NULL,
    "body_given_to" TEXT,
    "body_given_at" TIMESTAMPTZ(3),
    "reported_on" DATE,
    "registrar_ref" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "death_register_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "death_register_tenant_id_id_key" ON "hms"."death_register"("tenant_id", "id");
CREATE UNIQUE INDEX "death_register_tenant_id_register_no_key" ON "hms"."death_register"("tenant_id", "register_no");
CREATE INDEX "death_register_tenant_id_branch_id_died_at_idx" ON "hms"."death_register"("tenant_id", "branch_id", "died_at");
CREATE INDEX "death_register_tenant_id_patient_id_idx" ON "hms"."death_register"("tenant_id", "patient_id");

-- What a register entry said before it was corrected.
CREATE TABLE "hms"."register_changes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "mlc_id" UUID,
    "birth_id" UUID,
    "death_id" UUID,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "changed_by" UUID NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "register_changes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "register_changes_chk" CHECK (num_nonnulls("mlc_id", "birth_id", "death_id") = 1 AND length(btrim("reason")) >= 3)
);
CREATE UNIQUE INDEX "register_changes_tenant_id_id_key" ON "hms"."register_changes"("tenant_id", "id");
CREATE INDEX "register_changes_tenant_id_mlc_id_idx" ON "hms"."register_changes"("tenant_id", "mlc_id");
CREATE INDEX "register_changes_tenant_id_birth_id_idx" ON "hms"."register_changes"("tenant_id", "birth_id");
CREATE INDEX "register_changes_tenant_id_death_id_idx" ON "hms"."register_changes"("tenant_id", "death_id");

-- ═════════ Foreign keys through the tenant ═════════
ALTER TABLE "hms"."register_changes" ADD CONSTRAINT "register_changes_tenant_id_mlc_id_fkey" FOREIGN KEY ("tenant_id", "mlc_id") REFERENCES "hms"."mlc_cases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."register_changes" ADD CONSTRAINT "register_changes_tenant_id_birth_id_fkey" FOREIGN KEY ("tenant_id", "birth_id") REFERENCES "hms"."birth_register"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."register_changes" ADD CONSTRAINT "register_changes_tenant_id_death_id_fkey" FOREIGN KEY ("tenant_id", "death_id") REFERENCES "hms"."death_register"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_studies" ADD CONSTRAINT "imaging_studies_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_rooms" ADD CONSTRAINT "imaging_rooms_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_study_id_fkey" FOREIGN KEY ("tenant_id", "study_id") REFERENCES "hms"."imaging_studies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_room_id_fkey" FOREIGN KEY ("tenant_id", "room_id") REFERENCES "hms"."imaging_rooms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_consultation_id_fkey" FOREIGN KEY ("tenant_id", "consultation_id") REFERENCES "hms"."consultations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_er_visit_id_fkey" FOREIGN KEY ("tenant_id", "er_visit_id") REFERENCES "hms"."er_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_form_f" ADD CONSTRAINT "imaging_form_f_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."imaging_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_form_f" ADD CONSTRAINT "imaging_form_f_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_reports" ADD CONSTRAINT "imaging_reports_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."imaging_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_alerts" ADD CONSTRAINT "imaging_alerts_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_alerts" ADD CONSTRAINT "imaging_alerts_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_alerts" ADD CONSTRAINT "imaging_alerts_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."imaging_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_alerts" ADD CONSTRAINT "imaging_alerts_tenant_id_order_id_revision_fkey" FOREIGN KEY ("tenant_id", "order_id", "revision") REFERENCES "hms"."imaging_reports"("tenant_id", "order_id", "revision") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_files" ADD CONSTRAINT "imaging_files_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."imaging_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."imaging_files" ADD CONSTRAINT "imaging_files_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."diagnosis_codes" ADD CONSTRAINT "diagnosis_codes_tenant_id_code_set_id_fkey" FOREIGN KEY ("tenant_id", "code_set_id") REFERENCES "hms"."code_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."diagnoses" ADD CONSTRAINT "diagnoses_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."diagnoses" ADD CONSTRAINT "diagnoses_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."diagnoses" ADD CONSTRAINT "diagnoses_tenant_id_consultation_id_fkey" FOREIGN KEY ("tenant_id", "consultation_id") REFERENCES "hms"."consultations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."diagnoses" ADD CONSTRAINT "diagnoses_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."diagnoses" ADD CONSTRAINT "diagnoses_tenant_id_er_visit_id_fkey" FOREIGN KEY ("tenant_id", "er_visit_id") REFERENCES "hms"."er_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."procedures_done" ADD CONSTRAINT "procedures_done_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."procedures_done" ADD CONSTRAINT "procedures_done_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."procedures_done" ADD CONSTRAINT "procedures_done_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."procedures_done" ADD CONSTRAINT "procedures_done_tenant_id_surgery_id_fkey" FOREIGN KEY ("tenant_id", "surgery_id") REFERENCES "hms"."surgeries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_files" ADD CONSTRAINT "record_files_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_files" ADD CONSTRAINT "record_files_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_files" ADD CONSTRAINT "record_files_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_file_items" ADD CONSTRAINT "record_file_items_tenant_id_file_id_fkey" FOREIGN KEY ("tenant_id", "file_id") REFERENCES "hms"."record_files"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_deficiencies" ADD CONSTRAINT "record_deficiencies_tenant_id_file_id_fkey" FOREIGN KEY ("tenant_id", "file_id") REFERENCES "hms"."record_files"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_deficiencies" ADD CONSTRAINT "record_deficiencies_tenant_id_task_id_fkey" FOREIGN KEY ("tenant_id", "task_id") REFERENCES "hms"."tasks"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_movements" ADD CONSTRAINT "record_movements_tenant_id_file_id_fkey" FOREIGN KEY ("tenant_id", "file_id") REFERENCES "hms"."record_files"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_amendments" ADD CONSTRAINT "record_amendments_tenant_id_file_id_fkey" FOREIGN KEY ("tenant_id", "file_id") REFERENCES "hms"."record_files"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_releases" ADD CONSTRAINT "record_releases_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_releases" ADD CONSTRAINT "record_releases_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."record_releases" ADD CONSTRAINT "record_releases_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."mlc_cases" ADD CONSTRAINT "mlc_cases_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."mlc_cases" ADD CONSTRAINT "mlc_cases_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."mlc_cases" ADD CONSTRAINT "mlc_cases_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."mlc_cases" ADD CONSTRAINT "mlc_cases_tenant_id_er_visit_id_fkey" FOREIGN KEY ("tenant_id", "er_visit_id") REFERENCES "hms"."er_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."birth_register" ADD CONSTRAINT "birth_register_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."birth_register" ADD CONSTRAINT "birth_register_tenant_id_mother_id_fkey" FOREIGN KEY ("tenant_id", "mother_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."birth_register" ADD CONSTRAINT "birth_register_tenant_id_baby_id_fkey" FOREIGN KEY ("tenant_id", "baby_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."birth_register" ADD CONSTRAINT "birth_register_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."death_register" ADD CONSTRAINT "death_register_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."death_register" ADD CONSTRAINT "death_register_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."death_register" ADD CONSTRAINT "death_register_tenant_id_admission_id_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "hms"."admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."death_register" ADD CONSTRAINT "death_register_tenant_id_er_visit_id_fkey" FOREIGN KEY ("tenant_id", "er_visit_id") REFERENCES "hms"."er_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ What a row may hold ═════════
ALTER TABLE "hms"."imaging_studies" ADD CONSTRAINT "imaging_studies_chk" CHECK ("modality" IN ('CR', 'DX', 'US', 'CT', 'MR', 'MG', 'XA', 'RF', 'PT', 'NM', 'BMD', 'OT') AND "price_paise" >= 0 AND "duration_minutes" BETWEEN 5 AND 480 AND "turnaround_hours" > 0 AND (NOT "obstetric" OR "modality" = 'US'));
ALTER TABLE "hms"."imaging_rooms" ADD CONSTRAINT "imaging_rooms_chk" CHECK ("modality" IN ('CR', 'DX', 'US', 'CT', 'MR', 'MG', 'XA', 'RF', 'PT', 'NM', 'BMD', 'OT'));
ALTER TABLE "hms"."imaging_orders" ADD CONSTRAINT "imaging_orders_chk" CHECK (
  "status" IN ('ORDERED', 'SCHEDULED', 'ARRIVED', 'PERFORMED', 'REPORTED', 'RELEASED', 'CANCELLED')
  AND "urgency" IN ('ROUTINE', 'URGENT', 'STAT')
  AND "pregnancy" IN ('NOT_ASKED', 'NOT_APPLICABLE', 'NO', 'UNSURE', 'YES')
  AND ("laterality" IS NULL OR "laterality" IN ('LEFT', 'RIGHT', 'BOTH'))
  AND ("verification" IS NULL OR "verification" IN ('SECOND_PERSON', 'SAME_PERSON', 'AMENDER'))
  AND ("room_id" IS NULL) = ("slot_start" IS NULL) AND ("slot_start" IS NULL) = ("slot_end" IS NULL) AND ("slot_end" IS NULL OR "slot_end" > "slot_start")
  AND ("status" NOT IN ('PERFORMED', 'REPORTED', 'RELEASED') OR ("performed_at" IS NOT NULL AND "performed_by" IS NOT NULL))
  AND ("status" <> 'RELEASED' OR ("report_version" > 0 AND "released_by" IS NOT NULL))
  AND ("status" <> 'CANCELLED' OR "cancel_reason" IS NOT NULL));
ALTER TABLE "hms"."imaging_reports" ADD CONSTRAINT "imaging_reports_chk" CHECK (
  "revision" > 0 AND "kind" IN ('DRAFT', 'PRELIMINARY', 'FINAL', 'AMENDMENT')
  AND ("kind" IN ('FINAL', 'AMENDMENT')) = ("report_version" IS NOT NULL) AND ("report_version" IS NULL) = ("issued_by" IS NULL)
  AND ("kind" <> 'AMENDMENT' OR length(btrim(COALESCE("reason", ''))) >= 3)
  AND (NOT "critical" OR length(btrim(COALESCE("critical_text", ''))) >= 3));
CREATE UNIQUE INDEX "imaging_reports_one_per_version" ON "hms"."imaging_reports"("tenant_id", "order_id", "report_version") WHERE "report_version" IS NOT NULL;
ALTER TABLE "hms"."imaging_alerts" ADD CONSTRAINT "imaging_alerts_chk" CHECK (
  "kind" IN ('CRITICAL', 'CHANGED') AND "status" IN ('OPEN', 'ACKNOWLEDGED', 'SUPERSEDED')
  AND ("status" <> 'ACKNOWLEDGED' OR ("acknowledged_by" IS NOT NULL AND "acknowledged_at" IS NOT NULL AND "ack_via" IN ('SCREEN', 'PHONE') AND "action_taken" IS NOT NULL))
  AND ("ack_via" IS DISTINCT FROM 'PHONE' OR ("informed_name" IS NOT NULL AND "informed_at" IS NOT NULL))
  AND ("status" <> 'SUPERSEDED' OR "superseded_at" IS NOT NULL));
ALTER TABLE "hms"."imaging_files" ADD CONSTRAINT "imaging_files_chk" CHECK (
  "kind" IN ('DICOM', 'IMAGE', 'PDF') AND "source" IN ('UPLOAD', 'PACS') AND "size_bytes" > 0
  AND ("mismatch" IS NULL) = ("mismatch_reason" IS NULL)
  AND ("removed_at" IS NULL) = ("removed_by" IS NULL) AND ("removed_at" IS NULL) = ("remove_reason" IS NULL));
-- One image belongs to one examination, whoever sends it and however often.
CREATE UNIQUE INDEX "imaging_files_one_image" ON "hms"."imaging_files"("tenant_id", "sop_uid") WHERE "removed_at" IS NULL AND "sop_uid" IS NOT NULL;
CREATE UNIQUE INDEX "imaging_files_one_copy" ON "hms"."imaging_files"("tenant_id", "order_id", "sha256") WHERE "removed_at" IS NULL;

ALTER TABLE "hms"."code_sets" ADD CONSTRAINT "code_sets_chk" CHECK ("system" IN ('ICD10CM', 'ICD10', 'ICD11', 'SNOMED', 'LOCAL') AND "active" = ("retired_at" IS NULL));
CREATE UNIQUE INDEX "code_sets_one_active" ON "hms"."code_sets"("tenant_id", "system") WHERE "active";
ALTER TABLE "hms"."diagnoses" ADD CONSTRAINT "diagnoses_chk" CHECK (
  num_nonnulls("consultation_id", "admission_id", "er_visit_id") = 1
  AND "stage" IN ('PROVISIONAL', 'FINAL') AND "role" IN ('PRINCIPAL', 'SECONDARY') AND "certainty" IN ('SUSPECTED', 'CONFIRMED', 'RULED_OUT')
  AND ("code" IS NULL) = ("system" IS NULL) AND ("code" IS NULL) = ("version" IS NULL) AND ("ended_at" IS NULL) = ("ended_by" IS NULL));
CREATE UNIQUE INDEX "diagnoses_one_principal_visit" ON "hms"."diagnoses"("tenant_id", "consultation_id", "stage") WHERE "ended_at" IS NULL AND "role" = 'PRINCIPAL' AND "consultation_id" IS NOT NULL;
CREATE UNIQUE INDEX "diagnoses_one_principal_stay" ON "hms"."diagnoses"("tenant_id", "admission_id", "stage") WHERE "ended_at" IS NULL AND "role" = 'PRINCIPAL' AND "admission_id" IS NOT NULL;
CREATE UNIQUE INDEX "diagnoses_one_principal_er" ON "hms"."diagnoses"("tenant_id", "er_visit_id", "stage") WHERE "ended_at" IS NULL AND "role" = 'PRINCIPAL' AND "er_visit_id" IS NOT NULL;
ALTER TABLE "hms"."procedures_done" ADD CONSTRAINT "procedures_done_chk" CHECK (("code" IS NULL) = ("system" IS NULL) AND ("code" IS NULL) = ("version" IS NULL) AND ("ended_at" IS NULL) = ("ended_by" IS NULL));

ALTER TABLE "hms"."record_files" ADD CONSTRAINT "record_files_chk" CHECK (("locked_at" IS NULL) = ("locked_by" IS NULL) AND ("hold_at" IS NULL) = ("hold_reason" IS NULL) AND ("held_by" IS NOT NULL OR "due_back" IS NULL));
ALTER TABLE "hms"."record_file_items" ADD CONSTRAINT "record_file_items_chk" CHECK ("state" IN ('PRESENT', 'MISSING', 'NOT_NEEDED') AND ("state" <> 'NOT_NEEDED' OR length(btrim(COALESCE("note", ''))) >= 3));
ALTER TABLE "hms"."record_deficiencies" ADD CONSTRAINT "record_deficiencies_chk" CHECK (("resolved_at" IS NULL) = ("resolved_by" IS NULL) AND "reminders" >= 0);
CREATE UNIQUE INDEX "record_deficiencies_one_open" ON "hms"."record_deficiencies"("tenant_id", "file_id", "item_key") WHERE "resolved_at" IS NULL;
ALTER TABLE "hms"."record_movements" ADD CONSTRAINT "record_movements_chk" CHECK ("kind" IN ('RECEIVED', 'SHELVED', 'ISSUED', 'RETURNED') AND ("kind" <> 'ISSUED' OR ("to_whom" IS NOT NULL AND "purpose" IS NOT NULL)));
ALTER TABLE "hms"."record_amendments" ADD CONSTRAINT "record_amendments_chk" CHECK (length(btrim("text")) >= 3 AND length(btrim("reason")) >= 3);
ALTER TABLE "hms"."record_releases" ADD CONSTRAINT "record_releases_chk" CHECK (
  "authority" IN ('PATIENT', 'AUTHORISED_PERSON', 'COURT', 'POLICE', 'INSURER', 'OTHER') AND "status" IN ('REQUESTED', 'RELEASED', 'REFUSED')
  AND ("authority" = 'PATIENT' OR length(btrim(COALESCE("authority_ref", ''))) >= 3)
  AND ("status" <> 'RELEASED' OR ("given" IS NOT NULL AND "given_to" IS NOT NULL AND "copies" > 0 AND "decided_by" IS NOT NULL))
  AND ("status" <> 'REFUSED' OR ("refusal" IS NOT NULL AND "decided_by" IS NOT NULL)));
ALTER TABLE "hms"."mlc_cases" ADD CONSTRAINT "mlc_cases_chk" CHECK (
  "nature" IN ('ROAD_ACCIDENT', 'ASSAULT', 'BURNS', 'POISONING', 'FALL', 'SEXUAL_OFFENCE', 'BROUGHT_DEAD', 'OTHER')
  AND ("intimated_at" IS NULL OR "police_station" IS NOT NULL) AND ("patient_id" IS NOT NULL OR "er_visit_id" IS NOT NULL));
CREATE UNIQUE INDEX "mlc_cases_one_per_er_visit" ON "hms"."mlc_cases"("tenant_id", "er_visit_id") WHERE "er_visit_id" IS NOT NULL;
CREATE UNIQUE INDEX "mlc_cases_one_per_stay" ON "hms"."mlc_cases"("tenant_id", "admission_id") WHERE "admission_id" IS NOT NULL;
ALTER TABLE "hms"."birth_register" ADD CONSTRAINT "birth_register_chk" CHECK ("sex" IN ('FEMALE', 'MALE', 'OTHER', 'UNDETERMINED') AND "outcome" IN ('LIVE', 'STILL') AND "delivery_mode" IN ('NORMAL', 'ASSISTED', 'CAESAREAN') AND "birth_order" BETWEEN 1 AND 9 AND ("weight_grams" IS NULL OR "weight_grams" BETWEEN 200 AND 8000) AND ("gestation_weeks" IS NULL OR "gestation_weeks" BETWEEN 16 AND 46));
ALTER TABLE "hms"."death_register" ADD CONSTRAINT "death_register_chk" CHECK ("manner" IN ('NATURAL', 'ACCIDENT', 'SUICIDE', 'HOMICIDE', 'PENDING'));
CREATE UNIQUE INDEX "death_register_one_per_patient" ON "hms"."death_register"("tenant_id", "patient_id");

-- Radiology joins the things that can be left without a charge, with a reason.
ALTER TABLE "hms"."charge_decisions" DROP CONSTRAINT "charge_decisions_chk";
ALTER TABLE "hms"."charge_decisions" ADD CONSTRAINT "charge_decisions_chk" CHECK ("source_type" IN ('CONSULTATION', 'ER', 'OT', 'LAB', 'IMAGING', 'PHARMACY') AND length(btrim("reason")) >= 3);

-- ═════════ Row level security and what the application may do ═════════
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['imaging_studies', 'imaging_rooms', 'imaging_orders', 'imaging_form_f', 'imaging_reports', 'imaging_alerts', 'imaging_files', 'code_sets', 'diagnosis_codes', 'code_favourites', 'diagnoses', 'procedures_done', 'record_files', 'record_file_items', 'record_deficiencies', 'record_movements', 'record_amendments', 'record_releases', 'mlc_cases', 'birth_register', 'death_register', 'register_changes'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- Reports, Form F, movements, amendments, corrections of a register and codes are only ever added. The rest can change where the work needs it, and nothing is deleted
-- except a favourite.
GRANT UPDATE ON "hms"."imaging_studies", "hms"."imaging_rooms", "hms"."record_files", "hms"."record_file_items", "hms"."mlc_cases", "hms"."birth_register", "hms"."death_register" TO "hms_app";
GRANT UPDATE ("status", "room_id", "slot_start", "slot_end", "arrived_at", "performed_at", "performed_by", "dose", "contrast_given", "perform_note", "invoice_id", "revision", "report_version", "verification", "released_at", "released_by", "cancelled_at", "cancelled_by", "cancel_reason", "screening", "pregnancy")
  ON "hms"."imaging_orders" TO "hms_app";
GRANT UPDATE ("status", "escalated_at", "acknowledged_by", "acknowledged_at", "ack_via", "action_taken", "informed_name", "informed_at", "superseded_at") ON "hms"."imaging_alerts" TO "hms_app";
GRANT UPDATE ("removed_at", "removed_by", "remove_reason") ON "hms"."imaging_files" TO "hms_app";
GRANT UPDATE ("active", "retired_at") ON "hms"."code_sets" TO "hms_app";
GRANT DELETE ON "hms"."code_favourites" TO "hms_app";
GRANT UPDATE ("ended_by", "ended_at") ON "hms"."diagnoses", "hms"."procedures_done" TO "hms_app";
GRANT UPDATE ("reminders", "reminded_at", "resolved_by", "resolved_at", "due_at") ON "hms"."record_deficiencies" TO "hms_app";
GRANT UPDATE ("status", "given", "given_to", "copies", "decided_by", "decided_at", "refusal") ON "hms"."record_releases" TO "hms_app";

-- A report cannot change on an examination without its row in the history, whatever code asks for it.
CREATE FUNCTION "hms"."imaging_report_needs_history"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
BEGIN
  IF NEW.revision = OLD.revision AND NEW.report_version = OLD.report_version THEN RETURN NEW; END IF;
  IF NEW.revision <> OLD.revision + 1 OR NEW.report_version NOT IN (OLD.report_version, OLD.report_version + 1) THEN
    RAISE EXCEPTION 'an imaging report changes one revision at a time' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM hms.imaging_reports r WHERE r.tenant_id = NEW.tenant_id AND r.order_id = NEW.id AND r.revision = NEW.revision
                    AND (NEW.report_version = OLD.report_version OR r.report_version = NEW.report_version)) THEN
    RAISE EXCEPTION 'an imaging report cannot change without a matching history entry' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "imaging_report_needs_history" BEFORE UPDATE ON "hms"."imaging_orders" FOR EACH ROW EXECUTE FUNCTION "hms"."imaging_report_needs_history"();

-- Nothing can be added to a patient record that was joined with another one.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('imaging_orders', 'patient_id'), ('imaging_form_f', 'patient_id'), ('imaging_alerts', 'patient_id'), ('imaging_files', 'patient_id'), ('diagnoses', 'patient_id'), ('procedures_done', 'patient_id'), ('record_files', 'patient_id'), ('record_releases', 'patient_id'), ('mlc_cases', 'patient_id'), ('birth_register', 'mother_id'), ('birth_register', 'baby_id'), ('death_register', 'patient_id')) AS x(tbl, col) LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON hms.%I FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient(%L)', CASE WHEN r.col = 'baby_id' THEN 'refuse_merged_baby' ELSE 'refuse_merged_patient' END, r.tbl, r.col);
  END LOOP;
END $$;

-- ═════════ Every finished stay has a file ═════════
CREATE FUNCTION "hms"."open_record_file"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
BEGIN
  INSERT INTO hms.record_files (id, tenant_id, branch_id, patient_id, admission_id) VALUES (gen_random_uuid(), NEW.tenant_id, NEW.branch_id, NEW.patient_id, NEW.id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER "open_record_file" AFTER UPDATE OF "status" ON "hms"."admissions" FOR EACH ROW WHEN (NEW."status" = 'DISCHARGED' AND OLD."status" IS DISTINCT FROM 'DISCHARGED') EXECUTE FUNCTION "hms"."open_record_file"();
-- Stays that ended before this existed. The rule that keeps hospitals apart binds the owner too, so it is lifted for these lines only.
ALTER TABLE "hms"."admissions" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."record_files" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "hms"."record_files" ("id", "tenant_id", "branch_id", "patient_id", "admission_id")
SELECT gen_random_uuid(), "tenant_id", "branch_id", "patient_id", "id" FROM "hms"."admissions" WHERE "status" = 'DISCHARGED';
ALTER TABLE "hms"."admissions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."record_files" FORCE ROW LEVEL SECURITY;

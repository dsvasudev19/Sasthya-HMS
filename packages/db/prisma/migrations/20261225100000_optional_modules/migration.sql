-- Four modules a hospital can have switched on: blood bank, diet, ambulance and payroll. Every table is new, so a hospital that uses none of them
-- keeps working exactly as before. Rules that must hold whatever the application does are written here as checks: ABO, two people, frozen payrolls.


-- ═════════ Blood bank ═════════

-- What one branch is allowed to do: keep and issue blood it receives (a storage centre), or also collect and process it (a licensed blood centre).
CREATE TABLE "hms"."blood_centres" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "kind" TEXT NOT NULL, -- STORAGE, LICENSED
    "name" TEXT NOT NULL,
    "licence_no" TEXT, -- the licence, or a storage centre's approval number
    "licence_valid_until" DATE,
    "mother_centre" TEXT, -- who supplies a storage centre
    "sample_hours" INTEGER NOT NULL DEFAULT 72, -- how long a patient's sample may be used for cross-matching
    "fees" JSONB NOT NULL DEFAULT '{}', -- component -> price list item charged on issue
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_centres_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_centres_kind_chk" CHECK ("kind" IN ('STORAGE', 'LICENSED') AND "sample_hours" BETWEEN 1 AND 72 AND ("kind" <> 'LICENSED' OR length(btrim("licence_no")) >= 3) AND jsonb_typeof("fees") = 'object')
);
CREATE UNIQUE INDEX "blood_centres_tenant_id_id_key" ON "hms"."blood_centres"("tenant_id", "id");
CREATE UNIQUE INDEX "blood_centres_tenant_id_branch_id_key" ON "hms"."blood_centres"("tenant_id", "branch_id");

CREATE TABLE "hms"."blood_donors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donor_no" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "gender" TEXT NOT NULL, -- FEMALE, MALE, OTHER
    "date_of_birth" DATE NOT NULL,
    "phone" TEXT,
    "address" TEXT,
    "abo" TEXT,
    "rh" TEXT,
    "permanently_deferred" BOOLEAN NOT NULL DEFAULT false,
    "deferred_until" DATE, -- first day they may donate again
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_donors_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_donors_group_chk" CHECK (("abo" IS NULL OR "abo" IN ('A', 'B', 'AB', 'O')) AND ("rh" IS NULL OR "rh" IN ('POS', 'NEG')) AND "gender" IN ('FEMALE', 'MALE', 'OTHER'))
);
CREATE UNIQUE INDEX "blood_donors_tenant_id_id_key" ON "hms"."blood_donors"("tenant_id", "id");
CREATE UNIQUE INDEX "blood_donors_tenant_id_donor_no_key" ON "hms"."blood_donors"("tenant_id", "donor_no");
CREATE INDEX "blood_donors_tenant_id_phone_idx" ON "hms"."blood_donors"("tenant_id", "phone");

-- Why somebody could not donate, and until when. `restricted` hides the reason from people who may not see infection results.
CREATE TABLE "hms"."blood_deferrals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donor_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT,
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE, -- empty means for good
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_deferrals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_deferrals_dates_chk" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on")
);
CREATE UNIQUE INDEX "blood_deferrals_tenant_id_id_key" ON "hms"."blood_deferrals"("tenant_id", "id");
CREATE INDEX "blood_deferrals_tenant_id_donor_id_idx" ON "hms"."blood_deferrals"("tenant_id", "donor_id");

CREATE TABLE "hms"."blood_donations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "donor_id" UUID NOT NULL,
    "donation_no" TEXT NOT NULL, -- the number on the bag, which ties every component to this donation
    "donor_kind" TEXT NOT NULL, -- VOLUNTARY, REPLACEMENT
    "replacement_for" TEXT,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "volume_ml" INTEGER NOT NULL,
    "bag_type" TEXT NOT NULL, -- SINGLE, DOUBLE, TRIPLE, QUADRUPLE
    "anticoagulant" TEXT NOT NULL,
    "bag_lot" TEXT NOT NULL,
    "bag_maker" TEXT,
    "weight_kg" INTEGER NOT NULL,
    "hb_tenths" INTEGER NOT NULL, -- g/dL x 10
    "systolic" INTEGER NOT NULL,
    "diastolic" INTEGER NOT NULL,
    "pulse" INTEGER NOT NULL,
    "temperature_tenths" INTEGER, -- degrees C x 10
    "questionnaire" JSONB NOT NULL,
    "consent_at" TIMESTAMPTZ(3) NOT NULL,
    "examined_by" UUID NOT NULL, -- the medical officer who passed the donor
    "collected_by" UUID NOT NULL,
    "reaction" TEXT,
    "status" TEXT NOT NULL DEFAULT 'COLLECTED', -- COLLECTED, CLEARED (all tests non-reactive), REACTIVE
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_donations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_donations_facts_chk" CHECK ("donor_kind" IN ('VOLUNTARY', 'REPLACEMENT') AND "volume_ml" IN (350, 450) AND "bag_type" IN ('SINGLE', 'DOUBLE', 'TRIPLE', 'QUADRUPLE') AND "status" IN ('COLLECTED', 'CLEARED', 'REACTIVE'))
);
CREATE UNIQUE INDEX "blood_donations_tenant_id_id_key" ON "hms"."blood_donations"("tenant_id", "id");
CREATE UNIQUE INDEX "blood_donations_tenant_id_donation_no_key" ON "hms"."blood_donations"("tenant_id", "donation_no");
CREATE INDEX "blood_donations_tenant_id_donor_id_collected_at_idx" ON "hms"."blood_donations"("tenant_id", "donor_id", "collected_at");
CREATE INDEX "blood_donations_tenant_id_branch_id_collected_at_idx" ON "hms"."blood_donations"("tenant_id", "branch_id", "collected_at");

-- One entry per test, never changed: a repeat is another row, and a reactive result is not undone by a later one.
CREATE TABLE "hms"."blood_tests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donation_id" UUID NOT NULL,
    "test" TEXT NOT NULL, -- HIV, HBSAG, HCV, SYPHILIS, MALARIA
    "result" TEXT NOT NULL, -- NON_REACTIVE, REACTIVE, INDETERMINATE
    "method" TEXT,
    "kit_lot" TEXT,
    "entered_by" UUID NOT NULL,
    "entered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_tests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_tests_result_chk" CHECK ("test" IN ('HIV', 'HBSAG', 'HCV', 'SYPHILIS', 'MALARIA') AND "result" IN ('NON_REACTIVE', 'REACTIVE', 'INDETERMINATE'))
);
CREATE UNIQUE INDEX "blood_tests_tenant_id_id_key" ON "hms"."blood_tests"("tenant_id", "id");
CREATE INDEX "blood_tests_tenant_id_donation_id_idx" ON "hms"."blood_tests"("tenant_id", "donation_id");

CREATE TABLE "hms"."blood_units" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "unit_no" TEXT NOT NULL,
    "donation_id" UUID, -- ours; empty for a unit received from another centre
    "source_centre" TEXT,
    "source_certificate" TEXT, -- the supplier's reference for its infection tests
    "component" TEXT NOT NULL, -- WHOLE_BLOOD, RED_CELLS, PLATELETS, PLASMA, CRYO
    "abo" TEXT NOT NULL,
    "rh" TEXT NOT NULL,
    "volume_ml" INTEGER NOT NULL,
    "collected_on" DATE NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUARANTINE', -- QUARANTINE, AVAILABLE, RESERVED, ISSUED, TRANSFUSED, DISCARDED
    "location" TEXT,
    "received_by" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "regrouped_by" UUID,
    "regrouped_at" TIMESTAMPTZ(3),
    "regroup_abo" TEXT,
    "regroup_rh" TEXT,
    "released_by" UUID,
    "released_at" TIMESTAMPTZ(3),
    "discarded_by" UUID,
    "discarded_at" TIMESTAMPTZ(3),
    "discard_reason" TEXT,

    CONSTRAINT "blood_units_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_units_facts_chk" CHECK ("component" IN ('WHOLE_BLOOD', 'RED_CELLS', 'PLATELETS', 'PLASMA', 'CRYO') AND "abo" IN ('A', 'B', 'AB', 'O') AND "rh" IN ('POS', 'NEG') AND "volume_ml" BETWEEN 1 AND 1000 AND ("donation_id" IS NOT NULL OR length(btrim("source_centre")) >= 2)),
    CONSTRAINT "blood_units_status_chk" CHECK ("status" IN ('QUARANTINE', 'AVAILABLE', 'RESERVED', 'ISSUED', 'TRANSFUSED', 'DISCARDED') AND ("status" IN ('QUARANTINE', 'DISCARDED') OR ("released_by" IS NOT NULL AND "regroup_abo" = "abo" AND "regroup_rh" = "rh")) AND ("status" = 'DISCARDED') = ("discarded_at" IS NOT NULL)),
    CONSTRAINT "blood_units_second_person_chk" CHECK ("released_by" IS NULL OR "released_by" <> "received_by")
);
CREATE UNIQUE INDEX "blood_units_tenant_id_id_key" ON "hms"."blood_units"("tenant_id", "id");
CREATE UNIQUE INDEX "blood_units_tenant_id_unit_no_component_key" ON "hms"."blood_units"("tenant_id", "unit_no", "component");
CREATE INDEX "blood_units_tenant_id_branch_id_status_component_idx" ON "hms"."blood_units"("tenant_id", "branch_id", "status", "component");
CREATE INDEX "blood_units_tenant_id_donation_id_idx" ON "hms"."blood_units"("tenant_id", "donation_id");
CREATE INDEX "blood_units_tenant_id_expires_at_idx" ON "hms"."blood_units"("tenant_id", "expires_at");

CREATE TABLE "hms"."blood_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "request_no" TEXT NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID,
    "er_visit_id" UUID,
    "surgery_id" UUID,
    "component" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "urgency" TEXT NOT NULL, -- ROUTINE, URGENT, EMERGENCY
    "indication" TEXT NOT NULL,
    "needed_by" TIMESTAMPTZ(3),
    "consent" BOOLEAN NOT NULL, -- the patient or family agreed to the transfusion
    "requested_by" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, DONE, CANCELLED
    "cancel_reason" TEXT,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_requests_facts_chk" CHECK ("component" IN ('WHOLE_BLOOD', 'RED_CELLS', 'PLATELETS', 'PLASMA', 'CRYO') AND "quantity" BETWEEN 1 AND 20 AND "urgency" IN ('ROUTINE', 'URGENT', 'EMERGENCY') AND "status" IN ('OPEN', 'DONE', 'CANCELLED'))
);
CREATE UNIQUE INDEX "blood_requests_tenant_id_id_key" ON "hms"."blood_requests"("tenant_id", "id");
CREATE UNIQUE INDEX "blood_requests_tenant_id_request_no_key" ON "hms"."blood_requests"("tenant_id", "request_no");
CREATE INDEX "blood_requests_tenant_id_branch_id_status_created_at_idx" ON "hms"."blood_requests"("tenant_id", "branch_id", "status", "created_at");
CREATE INDEX "blood_requests_tenant_id_patient_id_idx" ON "hms"."blood_requests"("tenant_id", "patient_id");

-- A doctor's own signed reason for going past a rule that can be gone past. ABO for red cells is not one of them.
CREATE TABLE "hms"."blood_overrides" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "kind" TEXT NOT NULL, -- UNCROSSMATCHED, RH_POSITIVE, PLATELET_GROUP
    "reason" TEXT NOT NULL,
    "doctor_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_overrides_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_overrides_facts_chk" CHECK ("kind" IN ('UNCROSSMATCHED', 'RH_POSITIVE', 'PLATELET_GROUP') AND length(btrim("reason")) >= 10)
);
CREATE UNIQUE INDEX "blood_overrides_tenant_id_id_key" ON "hms"."blood_overrides"("tenant_id", "id");
CREATE UNIQUE INDEX "blood_overrides_tenant_id_request_id_kind_key" ON "hms"."blood_overrides"("tenant_id", "request_id", "kind");

CREATE TABLE "hms"."blood_groupings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "sample_no" TEXT NOT NULL,
    "sample_taken_at" TIMESTAMPTZ(3) NOT NULL,
    "sample_taken_by" UUID NOT NULL,
    "abo" TEXT NOT NULL,
    "rh" TEXT NOT NULL,
    "antibody_screen" TEXT NOT NULL, -- NEGATIVE, POSITIVE, NOT_DONE
    "tested_by" UUID NOT NULL,
    "tested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "conflict_note" TEXT, -- how a difference from an earlier group was settled

    CONSTRAINT "blood_groupings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_groupings_facts_chk" CHECK ("abo" IN ('A', 'B', 'AB', 'O') AND "rh" IN ('POS', 'NEG') AND "antibody_screen" IN ('NEGATIVE', 'POSITIVE', 'NOT_DONE'))
);
CREATE UNIQUE INDEX "blood_groupings_tenant_id_id_key" ON "hms"."blood_groupings"("tenant_id", "id");
CREATE INDEX "blood_groupings_tenant_id_patient_id_tested_at_idx" ON "hms"."blood_groupings"("tenant_id", "patient_id", "tested_at");
CREATE INDEX "blood_groupings_tenant_id_request_id_idx" ON "hms"."blood_groupings"("tenant_id", "request_id");

CREATE TABLE "hms"."blood_crossmatches" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "grouping_id" UUID NOT NULL,
    "method" TEXT NOT NULL, -- IMMEDIATE_SPIN, AHG
    "result" TEXT NOT NULL, -- COMPATIBLE, INCOMPATIBLE
    "tested_by" UUID NOT NULL,
    "tested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3), -- the bag is no longer kept for this patient

    CONSTRAINT "blood_crossmatches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_crossmatches_facts_chk" CHECK ("method" IN ('IMMEDIATE_SPIN', 'AHG') AND "result" IN ('COMPATIBLE', 'INCOMPATIBLE'))
);
CREATE UNIQUE INDEX "blood_crossmatches_tenant_id_id_key" ON "hms"."blood_crossmatches"("tenant_id", "id");
CREATE INDEX "blood_crossmatches_tenant_id_request_id_idx" ON "hms"."blood_crossmatches"("tenant_id", "request_id");
CREATE INDEX "blood_crossmatches_tenant_id_unit_id_idx" ON "hms"."blood_crossmatches"("tenant_id", "unit_id");
CREATE UNIQUE INDEX "blood_crossmatches_one_reservation" ON "hms"."blood_crossmatches"("tenant_id", "unit_id") WHERE "result" = 'COMPATIBLE' AND "ended_at" IS NULL;

-- A bag that left for a patient. The groups are copied here so that the ABO rule can be a check on the row itself:
-- red cells must carry no antigen the patient lacks, plasma no antibody against the patient's cells, whole blood only the patient's own group.
CREATE TABLE "hms"."blood_issues" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "crossmatch_id" UUID,
    "override_id" UUID,
    "component" TEXT NOT NULL,
    "unit_abo" TEXT NOT NULL,
    "unit_rh" TEXT NOT NULL,
    "recipient_abo" TEXT, -- empty only when the group is not known
    "recipient_rh" TEXT,
    "issued_by" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "taken_by" TEXT NOT NULL, -- who carried it to the patient
    "status" TEXT NOT NULL DEFAULT 'ISSUED', -- ISSUED, RUNNING, DONE, STOPPED, RETURNED
    "first_check_by" UUID,
    "first_check_at" TIMESTAMPTZ(3),
    "second_check_by" UUID,
    "second_check_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "volume_ml" INTEGER,
    "end_note" TEXT,
    "returned_by" UUID,
    "returned_at" TIMESTAMPTZ(3),
    "return_note" TEXT,
    "cold_chain_ok" BOOLEAN,
    "invoice_id" UUID,

    CONSTRAINT "blood_issues_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "blood_issues_abo_chk" CHECK (("component" = 'WHOLE_BLOOD' AND "recipient_abo" IS NOT NULL AND "unit_abo" = "recipient_abo") OR ("component" = 'RED_CELLS' AND ("unit_abo" = 'O' OR ("recipient_abo" IS NOT NULL AND ("recipient_abo" = 'AB' OR "unit_abo" = "recipient_abo")))) OR ("component" = 'PLASMA' AND ("unit_abo" = 'AB' OR ("recipient_abo" IS NOT NULL AND ("recipient_abo" = 'O' OR "unit_abo" = "recipient_abo")))) OR "component" IN ('PLATELETS', 'CRYO')),
    CONSTRAINT "blood_issues_uncrossmatched_chk" CHECK ("component" NOT IN ('WHOLE_BLOOD', 'RED_CELLS') OR "crossmatch_id" IS NOT NULL OR "override_id" IS NOT NULL),
    CONSTRAINT "blood_issues_bedside_chk" CHECK (("second_check_by" IS NULL OR ("first_check_by" IS NOT NULL AND "second_check_by" <> "first_check_by")) AND ("status" IN ('ISSUED', 'RETURNED') OR ("second_check_by" IS NOT NULL AND "started_at" IS NOT NULL))),
    CONSTRAINT "blood_issues_status_chk" CHECK ("status" IN ('ISSUED', 'RUNNING', 'DONE', 'STOPPED', 'RETURNED'))
);
CREATE UNIQUE INDEX "blood_issues_tenant_id_id_key" ON "hms"."blood_issues"("tenant_id", "id");
CREATE INDEX "blood_issues_tenant_id_patient_id_issued_at_idx" ON "hms"."blood_issues"("tenant_id", "patient_id", "issued_at");
CREATE INDEX "blood_issues_tenant_id_request_id_idx" ON "hms"."blood_issues"("tenant_id", "request_id");
CREATE INDEX "blood_issues_tenant_id_branch_id_issued_at_idx" ON "hms"."blood_issues"("tenant_id", "branch_id", "issued_at");
CREATE UNIQUE INDEX "blood_issues_one_patient" ON "hms"."blood_issues"("tenant_id", "unit_id") WHERE "status" <> 'RETURNED';

-- The fields of the Transfusion Reaction Reporting Form, version 2, of the Haemovigilance Programme of India (National Institute of Biologicals).
CREATE TABLE "hms"."blood_reactions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "onset_at" TIMESTAMPTZ(3) NOT NULL,
    "symptoms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "other_symptom" TEXT,
    "vitals_before" JSONB NOT NULL DEFAULT '{}',
    "vitals_after" JSONB NOT NULL DEFAULT '{}',
    "anaesthesia" TEXT, -- GA, SPINAL, LA
    "action_taken" TEXT NOT NULL,
    "nature" TEXT,
    "outcome" TEXT, -- RECOVERED, SEQUELAE, DEATH, UNKNOWN
    "imputability" TEXT,
    "clerical_check" TEXT,
    "investigations" JSONB NOT NULL DEFAULT '{}',
    "noted_by" UUID NOT NULL,
    "noted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" TEXT,
    "reported_on" DATE, -- the day the form was sent to the programme
    "programme_ref" TEXT,

    CONSTRAINT "blood_reactions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "blood_reactions_tenant_id_id_key" ON "hms"."blood_reactions"("tenant_id", "id");
CREATE INDEX "blood_reactions_tenant_id_branch_id_noted_at_idx" ON "hms"."blood_reactions"("tenant_id", "branch_id", "noted_at");
CREATE INDEX "blood_reactions_tenant_id_issue_id_idx" ON "hms"."blood_reactions"("tenant_id", "issue_id");
CREATE INDEX "blood_reactions_tenant_id_patient_id_idx" ON "hms"."blood_reactions"("tenant_id", "patient_id");


-- ═════════ Diet ═════════

CREATE TABLE "hms"."diet_types" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diet_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "diet_types_tenant_id_id_key" ON "hms"."diet_types"("tenant_id", "id");
CREATE UNIQUE INDEX "diet_types_tenant_id_code_key" ON "hms"."diet_types"("tenant_id", "code");

-- What an inpatient eats from one moment to the next. A new order ends the one before it, so there is never more than one open.
CREATE TABLE "hms"."diet_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "kind" TEXT NOT NULL, -- DIET, NBM (nil by mouth)
    "diet_type_id" UUID,
    "restrictions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "instructions" TEXT,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "expected_end" TIMESTAMPTZ(3),
    "stopped_at" TIMESTAMPTZ(3),
    "stopped_by" UUID,
    "stop_reason" TEXT,
    "ordered_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diet_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "diet_orders_kind_chk" CHECK (("kind" = 'DIET' AND "diet_type_id" IS NOT NULL) OR ("kind" = 'NBM' AND "diet_type_id" IS NULL AND length(btrim("instructions")) >= 3)),
    CONSTRAINT "diet_orders_ends_chk" CHECK ("stopped_at" IS NULL OR "stopped_at" >= "starts_at")
);
CREATE UNIQUE INDEX "diet_orders_tenant_id_id_key" ON "hms"."diet_orders"("tenant_id", "id");
CREATE INDEX "diet_orders_tenant_id_admission_id_starts_at_idx" ON "hms"."diet_orders"("tenant_id", "admission_id", "starts_at");
CREATE INDEX "diet_orders_tenant_id_patient_id_idx" ON "hms"."diet_orders"("tenant_id", "patient_id");
CREATE UNIQUE INDEX "diet_orders_one_open" ON "hms"."diet_orders"("tenant_id", "admission_id") WHERE "stopped_at" IS NULL;

CREATE TABLE "hms"."diet_servings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "served_on" DATE NOT NULL,
    "meal" TEXT NOT NULL,
    "diet_name" TEXT NOT NULL, -- as it was on the tray, whatever the order says later
    "status" TEXT NOT NULL, -- DELIVERED, REFUSED, HELD
    "note" TEXT,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diet_servings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "diet_servings_status_chk" CHECK ("status" IN ('DELIVERED', 'REFUSED', 'HELD') AND ("status" = 'DELIVERED' OR length(btrim("note")) >= 3))
);
CREATE UNIQUE INDEX "diet_servings_tenant_id_id_key" ON "hms"."diet_servings"("tenant_id", "id");
CREATE UNIQUE INDEX "diet_servings_tenant_id_admission_id_served_on_meal_key" ON "hms"."diet_servings"("tenant_id", "admission_id", "served_on", "meal");
CREATE INDEX "diet_servings_tenant_id_branch_id_served_on_idx" ON "hms"."diet_servings"("tenant_id", "branch_id", "served_on");
CREATE INDEX "diet_servings_tenant_id_patient_id_idx" ON "hms"."diet_servings"("tenant_id", "patient_id");

CREATE TABLE "hms"."diet_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "author_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diet_notes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "diet_notes_tenant_id_id_key" ON "hms"."diet_notes"("tenant_id", "id");
CREATE INDEX "diet_notes_tenant_id_admission_id_created_at_idx" ON "hms"."diet_notes"("tenant_id", "admission_id", "created_at");
CREATE INDEX "diet_notes_tenant_id_patient_id_idx" ON "hms"."diet_notes"("tenant_id", "patient_id");


-- ═════════ Ambulance ═════════

CREATE TABLE "hms"."ambulance_vehicles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "reg_no" TEXT NOT NULL,
    "name" TEXT,
    "kind" TEXT NOT NULL, -- BASIC, ADVANCED, TRANSPORT, MORTUARY
    "ownership" TEXT NOT NULL DEFAULT 'OWN', -- OWN, PARTNER
    "active" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulance_vehicles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ambulance_vehicles_kind_chk" CHECK ("kind" IN ('BASIC', 'ADVANCED', 'TRANSPORT', 'MORTUARY') AND "ownership" IN ('OWN', 'PARTNER'))
);
CREATE UNIQUE INDEX "ambulance_vehicles_tenant_id_id_key" ON "hms"."ambulance_vehicles"("tenant_id", "id");
CREATE UNIQUE INDEX "ambulance_vehicles_tenant_id_reg_no_key" ON "hms"."ambulance_vehicles"("tenant_id", "reg_no");
CREATE INDEX "ambulance_vehicles_tenant_id_branch_id_active_idx" ON "hms"."ambulance_vehicles"("tenant_id", "branch_id", "active");

-- A renewed paper is a new row; the one that runs longest is the one in force.
CREATE TABLE "hms"."ambulance_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "kind" TEXT NOT NULL, -- REGISTRATION, INSURANCE, FITNESS, PERMIT, POLLUTION, OTHER
    "number" TEXT,
    "expires_on" DATE NOT NULL,
    "note" TEXT,
    "added_by" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulance_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ambulance_documents_kind_chk" CHECK ("kind" IN ('REGISTRATION', 'INSURANCE', 'FITNESS', 'PERMIT', 'POLLUTION', 'OTHER'))
);
CREATE UNIQUE INDEX "ambulance_documents_tenant_id_id_key" ON "hms"."ambulance_documents"("tenant_id", "id");
CREATE INDEX "ambulance_documents_tenant_id_vehicle_id_kind_expires_on_idx" ON "hms"."ambulance_documents"("tenant_id", "vehicle_id", "kind", "expires_on");

CREATE TABLE "hms"."ambulance_drivers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "licence_no" TEXT,
    "licence_expires_on" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulance_drivers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ambulance_drivers_tenant_id_id_key" ON "hms"."ambulance_drivers"("tenant_id", "id");
CREATE INDEX "ambulance_drivers_tenant_id_branch_id_active_idx" ON "hms"."ambulance_drivers"("tenant_id", "branch_id", "active");

CREATE TABLE "hms"."ambulance_trips" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "trip_no" TEXT NOT NULL,
    "purpose" TEXT NOT NULL, -- EMERGENCY, TRANSFER, DISCHARGE, OTHER
    "caller_name" TEXT,
    "caller_phone" TEXT,
    "patient_id" UUID,
    "patient_label" TEXT NOT NULL,
    "condition" TEXT,
    "pickup" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "to_us" BOOLEAN NOT NULL DEFAULT true, -- the patient is being brought to this hospital
    "vehicle_id" UUID,
    "driver_id" UUID,
    "attendant" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED', -- REQUESTED, ASSIGNED, STARTED, REACHED, LEFT, ARRIVED, CLOSED, CANCELLED
    "called_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "reached_at" TIMESTAMPTZ(3),
    "left_at" TIMESTAMPTZ(3),
    "arrived_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "start_km" INTEGER,
    "end_km" INTEGER,
    "distance_km" INTEGER,
    "expected_at" TIMESTAMPTZ(3),
    "alert_triage" INTEGER, -- what the emergency department should expect, 1 to 5
    "alert_note" TEXT,
    "er_visit_id" UUID,
    "invoice_id" UUID,
    "bill_status" TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, BILLED, ON_CARE (with the stay or the emergency visit), NO_CHARGE
    "bill_reason" TEXT,
    "cancel_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulance_trips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ambulance_trips_status_chk" CHECK ("status" IN ('REQUESTED', 'ASSIGNED', 'STARTED', 'REACHED', 'LEFT', 'ARRIVED', 'CLOSED', 'CANCELLED') AND "purpose" IN ('EMERGENCY', 'TRANSFER', 'DISCHARGE', 'OTHER') AND "bill_status" IN ('OPEN', 'BILLED', 'ON_CARE', 'NO_CHARGE')),
    CONSTRAINT "ambulance_trips_facts_chk" CHECK (("end_km" IS NULL OR ("start_km" IS NOT NULL AND "end_km" >= "start_km")) AND ("distance_km" IS NULL OR "distance_km" >= 0) AND ("alert_triage" IS NULL OR "alert_triage" BETWEEN 1 AND 5) AND ("status" IN ('REQUESTED', 'CANCELLED') OR ("vehicle_id" IS NOT NULL AND "driver_id" IS NOT NULL)))
);
CREATE UNIQUE INDEX "ambulance_trips_tenant_id_id_key" ON "hms"."ambulance_trips"("tenant_id", "id");
CREATE UNIQUE INDEX "ambulance_trips_tenant_id_trip_no_key" ON "hms"."ambulance_trips"("tenant_id", "trip_no");
CREATE INDEX "ambulance_trips_tenant_id_branch_id_status_called_at_idx" ON "hms"."ambulance_trips"("tenant_id", "branch_id", "status", "called_at");
CREATE INDEX "ambulance_trips_tenant_id_patient_id_idx" ON "hms"."ambulance_trips"("tenant_id", "patient_id");
CREATE UNIQUE INDEX "ambulance_trips_one_vehicle" ON "hms"."ambulance_trips"("tenant_id", "vehicle_id") WHERE "status" IN ('ASSIGNED', 'STARTED', 'REACHED', 'LEFT', 'ARRIVED');
CREATE UNIQUE INDEX "ambulance_trips_one_driver" ON "hms"."ambulance_trips"("tenant_id", "driver_id") WHERE "status" IN ('ASSIGNED', 'STARTED', 'REACHED', 'LEFT', 'ARRIVED');


-- ═════════ Payroll ═════════

-- The rates, ceilings and pay components a payroll is worked out with, as the hospital's accountant confirmed them. A change is a new row from a date,
-- so an old payslip can always be explained by the rules it was made with.
CREATE TABLE "hms"."payroll_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "rules" JSONB NOT NULL,
    "note" TEXT NOT NULL,
    "confirmed_by" UUID NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_rules_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "payroll_rules_tenant_id_id_key" ON "hms"."payroll_rules"("tenant_id", "id");
CREATE INDEX "payroll_rules_tenant_id_effective_from_idx" ON "hms"."payroll_rules"("tenant_id", "effective_from");

CREATE TABLE "hms"."pay_profiles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "employee_no" TEXT NOT NULL,
    "designation" TEXT,
    "gender" TEXT, -- only where a State's profession tax differs by it
    "joined_on" DATE NOT NULL,
    "left_on" DATE, -- last working day
    "pf_member" BOOLEAN NOT NULL DEFAULT false,
    "pf_on_full" BOOLEAN NOT NULL DEFAULT false, -- contributes on the whole wage, above the ceiling
    "eps_member" BOOLEAN NOT NULL DEFAULT false,
    "esi_member" BOOLEAN NOT NULL DEFAULT false,
    "pt_state" TEXT, -- empty: no profession tax
    "tds_mode" TEXT NOT NULL DEFAULT 'NONE', -- NONE, ESTIMATE (new regime, worked out here), FIXED (the accountant's figure)
    "tds_monthly_paise" INTEGER NOT NULL DEFAULT 0,
    "earlier_tax_year" INTEGER, -- the year the two figures below belong to
    "earlier_taxable_paise" INTEGER NOT NULL DEFAULT 0,
    "earlier_tds_paise" INTEGER NOT NULL DEFAULT 0,
    "uan" TEXT,
    "esi_no" TEXT,
    "pay_mode" TEXT NOT NULL DEFAULT 'BANK', -- BANK, CHEQUE, CASH
    "bank_name" TEXT,
    "ifsc" TEXT,
    "account_sealed" TEXT,
    "account_last4" TEXT,
    "pan_sealed" TEXT,
    "pan_last4" TEXT,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pay_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pay_profiles_facts_chk" CHECK ("tds_mode" IN ('NONE', 'ESTIMATE', 'FIXED') AND "pay_mode" IN ('BANK', 'CHEQUE', 'CASH') AND "tds_monthly_paise" >= 0 AND "earlier_taxable_paise" >= 0 AND "earlier_tds_paise" >= 0 AND ("left_on" IS NULL OR "left_on" >= "joined_on"))
);
CREATE UNIQUE INDEX "pay_profiles_tenant_id_id_key" ON "hms"."pay_profiles"("tenant_id", "id");
CREATE UNIQUE INDEX "pay_profiles_tenant_id_identity_id_key" ON "hms"."pay_profiles"("tenant_id", "identity_id");
CREATE UNIQUE INDEX "pay_profiles_tenant_id_employee_no_key" ON "hms"."pay_profiles"("tenant_id", "employee_no");

-- A person's monthly pay from a date. A correction is another row: the newest one for a date counts.
CREATE TABLE "hms"."salary_structures" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "components" JSONB NOT NULL, -- [{key, paise}], the full amount for a whole month
    "reason" TEXT NOT NULL,
    "set_by" UUID NOT NULL,
    "set_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salary_structures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "salary_structures_components_chk" CHECK (jsonb_typeof("components") = 'array')
);
CREATE UNIQUE INDEX "salary_structures_tenant_id_id_key" ON "hms"."salary_structures"("tenant_id", "id");
CREATE INDEX "salary_structures_tenant_id_identity_id_effective_from_idx" ON "hms"."salary_structures"("tenant_id", "identity_id", "effective_from");

CREATE TABLE "hms"."payroll_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period" TEXT NOT NULL, -- YYYY-MM
    "kind" TEXT NOT NULL DEFAULT 'MONTHLY', -- MONTHLY, FINAL (one person who is leaving)
    "status" TEXT NOT NULL DEFAULT 'DRAFT', -- DRAFT, CHECKED, APPROVED, LOCKED, CANCELLED
    "rule_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changed_by" UUID, -- the last person who changed a figure by hand
    "checked_by" UUID,
    "checked_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "locked_by" UUID,
    "locked_at" TIMESTAMPTZ(3),
    "paid_on" DATE,
    "payment_ref" TEXT,
    "sent_back_reason" TEXT,
    "cancel_reason" TEXT,

    CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_runs_status_chk" CHECK ("status" IN ('DRAFT', 'CHECKED', 'APPROVED', 'LOCKED', 'CANCELLED') AND "kind" IN ('MONTHLY', 'FINAL') AND "period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND ("status" NOT IN ('APPROVED', 'LOCKED') OR ("checked_by" IS NOT NULL AND "approved_by" IS NOT NULL)) AND ("status" <> 'LOCKED' OR "paid_on" IS NOT NULL)),
    CONSTRAINT "payroll_runs_second_person_chk" CHECK ("approved_by" IS NULL OR ("approved_by" <> "created_by" AND "approved_by" <> "checked_by" AND ("changed_by" IS NULL OR "approved_by" <> "changed_by")))
);
CREATE UNIQUE INDEX "payroll_runs_tenant_id_id_key" ON "hms"."payroll_runs"("tenant_id", "id");
CREATE INDEX "payroll_runs_tenant_id_period_idx" ON "hms"."payroll_runs"("tenant_id", "period");
CREATE UNIQUE INDEX "payroll_runs_one_a_month" ON "hms"."payroll_runs"("tenant_id", "period") WHERE "kind" = 'MONTHLY' AND "status" <> 'CANCELLED';

CREATE TABLE "hms"."payslips" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "employee_no" TEXT NOT NULL,
    "designation" TEXT,
    "days_in_month" INTEGER NOT NULL,
    "employed_half_days" INTEGER NOT NULL,
    "counted_half_days" INTEGER NOT NULL, -- from attendance and leave
    "paid_half_days" INTEGER NOT NULL,
    "days_note" TEXT, -- why the paid days were corrected
    "days_by" UUID,
    "day_counts" JSONB NOT NULL DEFAULT '{}',
    "gross_paise" INTEGER NOT NULL,
    "wages_paise" INTEGER NOT NULL, -- wages as the Labour Codes define them
    "taxable_paise" INTEGER NOT NULL,
    "deductions_paise" INTEGER NOT NULL,
    "net_paise" INTEGER NOT NULL,
    "employer_paise" INTEGER NOT NULL,
    "figures" JSONB NOT NULL DEFAULT '{}',
    "flags" JSONB NOT NULL DEFAULT '[]',
    "pay_mode" TEXT NOT NULL,
    "bank_name" TEXT,
    "ifsc" TEXT,
    "account_sealed" TEXT,
    "account_last4" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payslips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payslips_days_chk" CHECK ("employed_half_days" BETWEEN 0 AND 62 AND "paid_half_days" BETWEEN 0 AND "employed_half_days" AND "net_paise" = "gross_paise" - "deductions_paise")
);
CREATE UNIQUE INDEX "payslips_tenant_id_id_key" ON "hms"."payslips"("tenant_id", "id");
CREATE UNIQUE INDEX "payslips_tenant_id_run_id_identity_id_key" ON "hms"."payslips"("tenant_id", "run_id", "identity_id");
CREATE INDEX "payslips_tenant_id_identity_id_period_idx" ON "hms"."payslips"("tenant_id", "identity_id", "period");

CREATE TABLE "hms"."payslip_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payslip_id" UUID NOT NULL,
    "kind" TEXT NOT NULL, -- EARNING, DEDUCTION, EMPLOYER
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "counts_as_wages" BOOLEAN NOT NULL DEFAULT false,
    "taxable" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'AUTO', -- AUTO, MANUAL, ARREAR
    "for_period" TEXT, -- the month an arrear belongs to
    "added_by" UUID,
    "reason" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payslip_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payslip_lines_facts_chk" CHECK ("kind" IN ('EARNING', 'DEDUCTION', 'EMPLOYER') AND "source" IN ('AUTO', 'MANUAL', 'ARREAR') AND "amount_paise" >= 0 AND ("source" <> 'MANUAL' OR "added_by" IS NOT NULL))
);
CREATE UNIQUE INDEX "payslip_lines_tenant_id_id_key" ON "hms"."payslip_lines"("tenant_id", "id");
CREATE INDEX "payslip_lines_tenant_id_payslip_id_sort_idx" ON "hms"."payslip_lines"("tenant_id", "payslip_id", "sort");

-- ═════════ Keys between tables, row-level security, grants ═════════
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('blood_centres', 'branch_id', 'branches'), ('blood_deferrals', 'donor_id', 'blood_donors'), ('blood_donations', 'branch_id', 'branches'),
    ('blood_donations', 'donor_id', 'blood_donors'), ('blood_tests', 'donation_id', 'blood_donations'), ('blood_units', 'branch_id', 'branches'),
    ('blood_units', 'donation_id', 'blood_donations'), ('blood_requests', 'branch_id', 'branches'), ('blood_requests', 'patient_id', 'patients'),
    ('blood_requests', 'admission_id', 'admissions'), ('blood_requests', 'er_visit_id', 'er_visits'), ('blood_requests', 'surgery_id', 'surgeries'),
    ('blood_overrides', 'request_id', 'blood_requests'), ('blood_groupings', 'branch_id', 'branches'), ('blood_groupings', 'patient_id', 'patients'),
    ('blood_groupings', 'request_id', 'blood_requests'), ('blood_crossmatches', 'request_id', 'blood_requests'), ('blood_crossmatches', 'unit_id', 'blood_units'),
    ('blood_crossmatches', 'grouping_id', 'blood_groupings'), ('blood_issues', 'branch_id', 'branches'), ('blood_issues', 'request_id', 'blood_requests'),
    ('blood_issues', 'unit_id', 'blood_units'), ('blood_issues', 'patient_id', 'patients'), ('blood_issues', 'crossmatch_id', 'blood_crossmatches'),
    ('blood_issues', 'override_id', 'blood_overrides'), ('blood_issues', 'invoice_id', 'invoices'), ('blood_reactions', 'branch_id', 'branches'),
    ('blood_reactions', 'issue_id', 'blood_issues'), ('blood_reactions', 'patient_id', 'patients'), ('diet_orders', 'branch_id', 'branches'),
    ('diet_orders', 'admission_id', 'admissions'), ('diet_orders', 'patient_id', 'patients'), ('diet_orders', 'diet_type_id', 'diet_types'),
    ('diet_servings', 'branch_id', 'branches'), ('diet_servings', 'admission_id', 'admissions'), ('diet_servings', 'patient_id', 'patients'),
    ('diet_servings', 'order_id', 'diet_orders'), ('diet_notes', 'branch_id', 'branches'), ('diet_notes', 'patient_id', 'patients'),
    ('diet_notes', 'admission_id', 'admissions'), ('ambulance_vehicles', 'branch_id', 'branches'), ('ambulance_documents', 'vehicle_id', 'ambulance_vehicles'),
    ('ambulance_drivers', 'branch_id', 'branches'), ('ambulance_trips', 'branch_id', 'branches'), ('ambulance_trips', 'patient_id', 'patients'),
    ('ambulance_trips', 'vehicle_id', 'ambulance_vehicles'), ('ambulance_trips', 'driver_id', 'ambulance_drivers'), ('ambulance_trips', 'er_visit_id', 'er_visits'),
    ('ambulance_trips', 'invoice_id', 'invoices'), ('pay_profiles', 'branch_id', 'branches'), ('payroll_runs', 'rule_id', 'payroll_rules'),
    ('payslips', 'run_id', 'payroll_runs'), ('payslip_lines', 'payslip_id', 'payslips')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, %I) REFERENCES hms.%I(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', r.tbl, left(r.tbl || '_tenant_id_' || r.col || '_fkey', 63), r.col, r.ref);
  END LOOP;
END $$;
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['blood_centres', 'blood_donors', 'blood_deferrals', 'blood_donations', 'blood_tests', 'blood_units', 'blood_requests', 'blood_overrides', 'blood_groupings', 'blood_crossmatches', 'blood_issues', 'blood_reactions', 'diet_types', 'diet_orders', 'diet_servings', 'diet_notes', 'ambulance_vehicles', 'ambulance_documents', 'ambulance_drivers', 'ambulance_trips', 'payroll_rules', 'pay_profiles', 'salary_structures', 'payroll_runs', 'payslips', 'payslip_lines'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- What may change afterwards. A table that is not named here only ever gets new rows.
GRANT UPDATE ON "hms"."blood_centres" TO "hms_app";
GRANT UPDATE ("full_name", "phone", "address", "abo", "rh", "permanently_deferred", "deferred_until") ON "hms"."blood_donors" TO "hms_app";
GRANT UPDATE ("status", "reaction") ON "hms"."blood_donations" TO "hms_app";
GRANT UPDATE ("status", "location", "regrouped_by", "regrouped_at", "regroup_abo", "regroup_rh", "released_by", "released_at", "discarded_by", "discarded_at", "discard_reason") ON "hms"."blood_units" TO "hms_app";
GRANT UPDATE ("status", "cancel_reason", "closed_by", "closed_at") ON "hms"."blood_requests" TO "hms_app";
GRANT UPDATE ("ended_at") ON "hms"."blood_crossmatches" TO "hms_app";
GRANT UPDATE ("status", "first_check_by", "first_check_at", "second_check_by", "second_check_at", "started_at", "ended_at", "volume_ml", "end_note", "returned_by", "returned_at", "return_note", "cold_chain_ok", "invoice_id") ON "hms"."blood_issues" TO "hms_app";
GRANT UPDATE ("nature", "outcome", "imputability", "investigations", "clerical_check", "review_note", "reviewed_by", "reviewed_at", "reported_on", "programme_ref") ON "hms"."blood_reactions" TO "hms_app";
GRANT UPDATE ("name", "description", "active") ON "hms"."diet_types" TO "hms_app";
GRANT UPDATE ("stopped_at", "stopped_by", "stop_reason") ON "hms"."diet_orders" TO "hms_app";
GRANT UPDATE ("status", "note", "recorded_by", "recorded_at", "order_id", "diet_name") ON "hms"."diet_servings" TO "hms_app";
GRANT UPDATE ("name", "kind", "ownership", "active", "note") ON "hms"."ambulance_vehicles" TO "hms_app";
GRANT UPDATE ("full_name", "phone", "licence_no", "licence_expires_on", "active") ON "hms"."ambulance_drivers" TO "hms_app";
GRANT UPDATE ON "hms"."ambulance_trips" TO "hms_app";
GRANT UPDATE ON "hms"."pay_profiles" TO "hms_app";
GRANT UPDATE ON "hms"."payroll_runs" TO "hms_app";
GRANT UPDATE, DELETE ON "hms"."payslips" TO "hms_app";
GRANT UPDATE, DELETE ON "hms"."payslip_lines" TO "hms_app";

-- Nothing is added to a patient record that was joined with another one.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['blood_requests', 'blood_groupings', 'blood_issues', 'blood_reactions', 'diet_orders', 'diet_servings', 'diet_notes', 'ambulance_trips'] LOOP
    EXECUTE format('CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON hms.%I FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient(''patient_id'')', t);
  END LOOP;
END $$;

-- Once somebody else has approved a payroll its figures stand: the application cannot add, change or remove a payslip or a line of it.
CREATE FUNCTION "hms"."payroll_is_frozen"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
DECLARE row_ jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END); rid uuid; s text;
BEGIN
  IF current_user = 'hms_app' THEN
    IF TG_TABLE_NAME = 'payslips' THEN rid := (row_ ->> 'run_id')::uuid;
    ELSE SELECT p.run_id INTO rid FROM hms.payslips p WHERE p.tenant_id = (row_ ->> 'tenant_id')::uuid AND p.id = (row_ ->> 'payslip_id')::uuid; END IF;
    SELECT r.status INTO s FROM hms.payroll_runs r WHERE r.tenant_id = (row_ ->> 'tenant_id')::uuid AND r.id = rid FOR SHARE;
    IF s IN ('APPROVED', 'LOCKED') THEN RAISE EXCEPTION 'payroll_is_frozen' USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER payroll_is_frozen BEFORE INSERT OR UPDATE OR DELETE ON "hms"."payslips" FOR EACH ROW EXECUTE FUNCTION hms.payroll_is_frozen();
CREATE TRIGGER payroll_is_frozen BEFORE INSERT OR UPDATE OR DELETE ON "hms"."payslip_lines" FOR EACH ROW EXECUTE FUNCTION hms.payroll_is_frozen();

-- Looking after the hospital's equipment, its sterile supply and its biomedical waste. Three modules, each switched on for a hospital by itself.
-- Only new tables: nothing that exists changes.
-- ═════════ Equipment ═════════
-- One machine the hospital looks after, under the number printed on its label.
CREATE TABLE "hms"."assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "asset_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'OTHER',
    "make" TEXT,
    "model" TEXT,
    "serial_no" TEXT,
    "udi" TEXT,  -- as printed or scanned from the maker's label
    "risk_class" TEXT,  -- A to D, Medical Devices Rules 2017
    "licence_no" TEXT,  -- the maker's or importer's licence, from the label
    "department" TEXT,
    "location" TEXT,  -- room, ward or bay, in the hospital's own words
    "theatre_id" UUID,
    "stops_theatre" BOOLEAN NOT NULL DEFAULT false,  -- no operation starts in that theatre while this is out of order
    "status" TEXT NOT NULL DEFAULT 'WORKING',
    "status_note" TEXT,
    "supplier" TEXT,
    "supplier_phone" TEXT,
    "purchased_on" DATE,
    "installed_on" DATE,
    "cost_paise" BIGINT,  -- a scanner can cost more than an integer holds in paise
    "warranty_until" DATE,
    "contract_kind" TEXT NOT NULL DEFAULT 'NONE',  -- NONE, AMC (labour), CMC (labour and parts)
    "contract_with" TEXT,
    "contract_phone" TEXT,
    "contract_from" DATE,
    "contract_until" DATE,
    "contract_paise" INTEGER,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "assets_status_chk" CHECK ("status" IN ('WORKING', 'DOWN', 'CONDEMNED')),
    CONSTRAINT "assets_class_chk" CHECK ("risk_class" IS NULL OR "risk_class" IN ('A', 'B', 'C', 'D')),
    CONSTRAINT "assets_contract_chk" CHECK ("contract_kind" IN ('NONE', 'AMC', 'CMC') AND ("contract_kind" = 'NONE' OR "contract_until" IS NOT NULL) AND ("contract_from" IS NULL OR "contract_until" IS NULL OR "contract_until" >= "contract_from")),
    CONSTRAINT "assets_money_chk" CHECK (("cost_paise" IS NULL OR "cost_paise" >= 0) AND ("contract_paise" IS NULL OR "contract_paise" >= 0)),
    CONSTRAINT "assets_theatre_chk" CHECK (NOT "stops_theatre" OR "theatre_id" IS NOT NULL)
);
CREATE UNIQUE INDEX "assets_tenant_id_id_key" ON "hms"."assets"("tenant_id", "id");
CREATE UNIQUE INDEX "assets_tenant_id_asset_no_key" ON "hms"."assets"("tenant_id", "asset_no");
CREATE INDEX "assets_tenant_id_branch_id_status_idx" ON "hms"."assets"("tenant_id", "branch_id", "status");
CREATE INDEX "assets_tenant_id_theatre_id_idx" ON "hms"."assets"("tenant_id", "theatre_id");

-- Bills, contracts, manuals and calibration certificates. The bytes are in the document store, encrypted like every other file.
CREATE TABLE "hms"."asset_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,
    "remove_reason" TEXT,

    CONSTRAINT "asset_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "asset_documents_kind_chk" CHECK ("kind" IN ('BILL', 'CONTRACT', 'MANUAL', 'CERTIFICATE', 'SERVICE_REPORT', 'OTHER')),
    CONSTRAINT "asset_documents_removed_chk" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL))
);
CREATE UNIQUE INDEX "asset_documents_tenant_id_id_key" ON "hms"."asset_documents"("tenant_id", "id");
CREATE INDEX "asset_documents_tenant_id_asset_id_idx" ON "hms"."asset_documents"("tenant_id", "asset_id");

-- What has to be done to a machine again and again, and when it is next due.
CREATE TABLE "hms"."asset_schedules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "every" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "next_due" DATE NOT NULL,
    "assigned_to" UUID,
    "vendor" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_schedules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "asset_schedules_plan_chk" CHECK ("kind" IN ('MAINTENANCE', 'CALIBRATION', 'SAFETY_TEST') AND "unit" IN ('DAY', 'WEEK', 'MONTH') AND "every" BETWEEN 1 AND 366)
);
CREATE UNIQUE INDEX "asset_schedules_tenant_id_id_key" ON "hms"."asset_schedules"("tenant_id", "id");
CREATE INDEX "asset_schedules_tenant_id_asset_id_idx" ON "hms"."asset_schedules"("tenant_id", "asset_id");
CREATE INDEX "asset_schedules_tenant_id_active_next_due_idx" ON "hms"."asset_schedules"("tenant_id", "active", "next_due");

-- One job on a machine: a breakdown anyone reported, or a planned visit.
CREATE TABLE "hms"."asset_work_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "work_no" TEXT NOT NULL,
    "asset_id" UUID NOT NULL,
    "schedule_id" UUID,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "unusable" BOOLEAN NOT NULL DEFAULT false,  -- the machine could not be used when this was reported
    "problem" TEXT NOT NULL,
    "reported_by" UUID NOT NULL,
    "reported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_on" DATE,
    "assigned_to" UUID,
    "vendor" TEXT,
    "task_id" UUID,  -- the to-do it put on somebody's list
    "started_at" TIMESTAMPTZ(3),
    "action_taken" TEXT,
    "result" TEXT,  -- PASSED or FAILED, for calibration, tests and planned maintenance
    "certificate_no" TEXT,
    "labour_paise" INTEGER NOT NULL DEFAULT 0,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_work_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "asset_work_orders_status_chk" CHECK ("kind" IN ('BREAKDOWN', 'MAINTENANCE', 'CALIBRATION', 'SAFETY_TEST') AND "status" IN ('OPEN', 'IN_PROGRESS', 'WAITING_PART', 'DONE', 'CANCELLED') AND ("status" IN ('DONE', 'CANCELLED')) = ("closed_at" IS NOT NULL)),
    CONSTRAINT "asset_work_orders_done_chk" CHECK ("status" <> 'DONE' OR ("action_taken" IS NOT NULL AND ("kind" = 'BREAKDOWN' OR "result" IS NOT NULL))),
    CONSTRAINT "asset_work_orders_result_chk" CHECK ("result" IS NULL OR "result" IN ('PASSED', 'FAILED')),
    CONSTRAINT "asset_work_orders_labour_chk" CHECK ("labour_paise" >= 0)
);
CREATE UNIQUE INDEX "asset_work_orders_tenant_id_id_key" ON "hms"."asset_work_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "asset_work_orders_tenant_id_work_no_key" ON "hms"."asset_work_orders"("tenant_id", "work_no");
CREATE INDEX "asset_work_orders_tenant_id_asset_id_created_at_idx" ON "hms"."asset_work_orders"("tenant_id", "asset_id", "created_at");
CREATE INDEX "asset_work_orders_tenant_id_branch_id_status_idx" ON "hms"."asset_work_orders"("tenant_id", "branch_id", "status");
CREATE UNIQUE INDEX "asset_work_orders_one_open_per_schedule" ON "hms"."asset_work_orders"("tenant_id", "schedule_id") WHERE "status" IN ('OPEN', 'IN_PROGRESS', 'WAITING_PART');
CREATE UNIQUE INDEX "asset_work_orders_one_open_breakdown" ON "hms"."asset_work_orders"("tenant_id", "asset_id") WHERE "kind" = 'BREAKDOWN' AND "status" IN ('OPEN', 'IN_PROGRESS', 'WAITING_PART');

-- Parts fitted, with what they cost. A wrong line is struck out, never changed.
CREATE TABLE "hms"."asset_work_parts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "work_order_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "part_no" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_paise" INTEGER NOT NULL,
    "added_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,

    CONSTRAINT "asset_work_parts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "asset_work_parts_amounts_chk" CHECK ("quantity" BETWEEN 1 AND 10000 AND "unit_paise" >= 0)
);
CREATE UNIQUE INDEX "asset_work_parts_tenant_id_id_key" ON "hms"."asset_work_parts"("tenant_id", "id");
CREATE INDEX "asset_work_parts_tenant_id_work_order_id_idx" ON "hms"."asset_work_parts"("tenant_id", "work_order_id");

-- The downtime clock: one row from the moment a machine stops to the moment it works again. At most one is running.
CREATE TABLE "hms"."asset_downtimes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "work_order_id" UUID,
    "reason" TEXT NOT NULL,
    "from_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "to_at" TIMESTAMPTZ(3),
    "started_by" UUID NOT NULL,
    "ended_by" UUID,

    CONSTRAINT "asset_downtimes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "asset_downtimes_times_chk" CHECK (("to_at" IS NULL) = ("ended_by" IS NULL) AND ("to_at" IS NULL OR "to_at" >= "from_at"))
);
CREATE UNIQUE INDEX "asset_downtimes_tenant_id_id_key" ON "hms"."asset_downtimes"("tenant_id", "id");
CREATE INDEX "asset_downtimes_tenant_id_asset_id_from_at_idx" ON "hms"."asset_downtimes"("tenant_id", "asset_id", "from_at");
CREATE INDEX "asset_downtimes_tenant_id_work_order_id_idx" ON "hms"."asset_downtimes"("tenant_id", "work_order_id");
CREATE UNIQUE INDEX "asset_downtimes_one_running" ON "hms"."asset_downtimes"("tenant_id", "asset_id") WHERE "to_at" IS NULL;

-- What happened to a machine, in order. Rows are only ever added.
CREATE TABLE "hms"."asset_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "detail" TEXT,
    "by_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "asset_events_tenant_id_id_key" ON "hms"."asset_events"("tenant_id", "id");
CREATE INDEX "asset_events_tenant_id_asset_id_at_idx" ON "hms"."asset_events"("tenant_id", "asset_id", "at");

-- Taking a machine out of use for good: one person asks, another decides.
CREATE TABLE "hms"."asset_condemnations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "disposal" TEXT NOT NULL,
    "residual_paise" INTEGER,
    "asked_by" UUID NOT NULL,
    "asked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decision" TEXT NOT NULL DEFAULT 'PENDING',
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,

    CONSTRAINT "asset_condemnations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "asset_condemnations_decided_chk" CHECK ("decision" IN ('PENDING', 'APPROVED', 'REFUSED') AND ("decision" = 'PENDING') = ("decided_by" IS NULL) AND ("decided_by" IS NULL) = ("decided_at" IS NULL)),
    CONSTRAINT "asset_condemnations_two_people_chk" CHECK ("decided_by" IS NULL OR "decided_by" <> "asked_by"),
    CONSTRAINT "asset_condemnations_residual_chk" CHECK ("residual_paise" IS NULL OR "residual_paise" >= 0)
);
CREATE UNIQUE INDEX "asset_condemnations_tenant_id_id_key" ON "hms"."asset_condemnations"("tenant_id", "id");
CREATE INDEX "asset_condemnations_tenant_id_asset_id_idx" ON "hms"."asset_condemnations"("tenant_id", "asset_id");
CREATE UNIQUE INDEX "asset_condemnations_one_pending" ON "hms"."asset_condemnations"("tenant_id", "asset_id") WHERE "decision" = 'PENDING';

-- Harm or a fault a device caused or could have caused, in the shape of the Medical Device Adverse Event Reporting Form.
CREATE TABLE "hms"."device_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "event_no" TEXT NOT NULL,
    "asset_id" UUID,
    "surgery_item_id" UUID,
    "patient_id" UUID,
    "event_on" DATE NOT NULL,
    "event_kind" TEXT NOT NULL,
    "serious" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "form" JSONB NOT NULL,  -- the rest of the form, field by field (packages/contracts/src/plant.ts)
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "sent_on" DATE,  -- the day the hospital sent it, and the number it was given
    "sent_reference" TEXT,
    "sent_by" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "device_events_kind_chk" CHECK ("event_kind" IN ('ADVERSE_EVENT', 'PRODUCT_PROBLEM', 'NEAR_MISS') AND "status" IN ('OPEN', 'SENT') AND ("status" = 'SENT') = ("sent_on" IS NOT NULL) AND jsonb_typeof("form") = 'object')
);
CREATE UNIQUE INDEX "device_events_tenant_id_id_key" ON "hms"."device_events"("tenant_id", "id");
CREATE UNIQUE INDEX "device_events_tenant_id_event_no_key" ON "hms"."device_events"("tenant_id", "event_no");
CREATE INDEX "device_events_tenant_id_branch_id_event_on_idx" ON "hms"."device_events"("tenant_id", "branch_id", "event_on");
CREATE INDEX "device_events_tenant_id_patient_id_idx" ON "hms"."device_events"("tenant_id", "patient_id");
CREATE INDEX "device_events_tenant_id_asset_id_idx" ON "hms"."device_events"("tenant_id", "asset_id");
CREATE INDEX "device_events_tenant_id_surgery_item_id_idx" ON "hms"."device_events"("tenant_id", "surgery_item_id");


-- ═════════ Sterile supply ═════════
-- The machines that sterilise, linked to the equipment register when that is in use.
CREATE TABLE "hms"."sterilisers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "asset_id" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sterilisers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sterilisers_method_chk" CHECK ("method" IN ('STEAM', 'ETO', 'PLASMA', 'DRY_HEAT', 'OTHER'))
);
CREATE UNIQUE INDEX "sterilisers_tenant_id_id_key" ON "hms"."sterilisers"("tenant_id", "id");
CREATE UNIQUE INDEX "sterilisers_tenant_id_branch_id_name_key" ON "hms"."sterilisers"("tenant_id", "branch_id", "name");
CREATE INDEX "sterilisers_tenant_id_asset_id_idx" ON "hms"."sterilisers"("tenant_id", "asset_id");

-- One physical tray or pack, under the number on its label.
CREATE TABLE "hms"."instrument_sets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "set_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "department" TEXT,
    "contents" JSONB NOT NULL DEFAULT '[]',
    "shelf_life_days" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'TO_PROCESS',
    "current_pack_id" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "instrument_sets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "instrument_sets_status_chk" CHECK ("status" IN ('TO_PROCESS', 'IN_CYCLE', 'STERILE', 'ISSUED', 'RECALLED') AND jsonb_typeof("contents") = 'array' AND "shelf_life_days" BETWEEN 1 AND 730)
);
CREATE UNIQUE INDEX "instrument_sets_tenant_id_id_key" ON "hms"."instrument_sets"("tenant_id", "id");
CREATE UNIQUE INDEX "instrument_sets_tenant_id_set_no_key" ON "hms"."instrument_sets"("tenant_id", "set_no");
CREATE INDEX "instrument_sets_tenant_id_branch_id_status_idx" ON "hms"."instrument_sets"("tenant_id", "branch_id", "status");

-- One load through a steriliser. Nothing in it may be used until someone has read the indicators and released it.
CREATE TABLE "hms"."sterile_cycles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "cycle_no" TEXT NOT NULL,
    "steriliser_id" UUID NOT NULL,
    "load_no" TEXT,
    "program" TEXT,
    "temperature_c" DECIMAL(7,2),
    "pressure" TEXT,  -- as the machine shows it, with its unit
    "exposure_minutes" INTEGER,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "chemical" TEXT NOT NULL DEFAULT 'PENDING',
    "biological" TEXT NOT NULL DEFAULT 'NOT_USED',
    "biological_lot" TEXT,
    "early_reason" TEXT,  -- why it was released before the biological indicator was read
    "notes" TEXT,
    "operator_id" UUID NOT NULL,
    "released_by" UUID,
    "released_at" TIMESTAMPTZ(3),
    "failed_by" UUID,
    "failed_at" TIMESTAMPTZ(3),
    "fail_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sterile_cycles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sterile_cycles_status_chk" CHECK ("status" IN ('RUNNING', 'RELEASED', 'FAILED') AND "chemical" IN ('PENDING', 'PASS', 'FAIL') AND "biological" IN ('NOT_USED', 'PENDING', 'PASS', 'FAIL') AND ("status" = 'FAILED') = ("failed_at" IS NOT NULL)),
    CONSTRAINT "sterile_cycles_release_chk" CHECK ("status" <> 'RELEASED' OR ("chemical" = 'PASS' AND "biological" <> 'FAIL' AND "released_at" IS NOT NULL AND ("biological" <> 'PENDING' OR "early_reason" IS NOT NULL)))
);
CREATE UNIQUE INDEX "sterile_cycles_tenant_id_id_key" ON "hms"."sterile_cycles"("tenant_id", "id");
CREATE UNIQUE INDEX "sterile_cycles_tenant_id_cycle_no_key" ON "hms"."sterile_cycles"("tenant_id", "cycle_no");
CREATE INDEX "sterile_cycles_tenant_id_branch_id_started_at_idx" ON "hms"."sterile_cycles"("tenant_id", "branch_id", "started_at");
CREATE INDEX "sterile_cycles_tenant_id_steriliser_id_idx" ON "hms"."sterile_cycles"("tenant_id", "steriliser_id");

-- A set in a load: what was in it then, and until when it counts as sterile.
CREATE TABLE "hms"."sterile_packs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "set_id" UUID NOT NULL,
    "contents" JSONB NOT NULL DEFAULT '[]',
    "sterile_until" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'LOADED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sterile_packs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sterile_packs_status_chk" CHECK ("status" IN ('LOADED', 'STERILE', 'ISSUED', 'RETURNED', 'RECALLED', 'REPLACED'))
);
CREATE UNIQUE INDEX "sterile_packs_tenant_id_id_key" ON "hms"."sterile_packs"("tenant_id", "id");
CREATE UNIQUE INDEX "sterile_packs_tenant_id_cycle_id_set_id_key" ON "hms"."sterile_packs"("tenant_id", "cycle_id", "set_id");
CREATE INDEX "sterile_packs_tenant_id_set_id_created_at_idx" ON "hms"."sterile_packs"("tenant_id", "set_id", "created_at");

-- A sterile set handed out, the operation it was opened for, and how it came back.
CREATE TABLE "hms"."sterile_issues" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "pack_id" UUID NOT NULL,
    "set_id" UUID NOT NULL,
    "to_kind" TEXT NOT NULL,
    "to_name" TEXT NOT NULL,
    "surgery_id" UUID,
    "received_by" TEXT,
    "warning" TEXT,  -- why a set past its date, or released early, was used all the same
    "issued_by" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linked_by" UUID,
    "linked_at" TIMESTAMPTZ(3),
    "returned_at" TIMESTAMPTZ(3),
    "returned_by" UUID,
    "returned_state" TEXT,
    "return_note" TEXT,

    CONSTRAINT "sterile_issues_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sterile_issues_to_chk" CHECK ("to_kind" IN ('THEATRE', 'WARD', 'OTHER')),
    CONSTRAINT "sterile_issues_returned_chk" CHECK (("returned_at" IS NULL) = ("returned_by" IS NULL) AND ("returned_at" IS NULL) = ("returned_state" IS NULL) AND ("returned_state" IS NULL OR "returned_state" IN ('COMPLETE', 'MISSING', 'DAMAGED')) AND (COALESCE("returned_state", 'COMPLETE') = 'COMPLETE' OR "return_note" IS NOT NULL))
);
CREATE UNIQUE INDEX "sterile_issues_tenant_id_id_key" ON "hms"."sterile_issues"("tenant_id", "id");
CREATE UNIQUE INDEX "sterile_issues_tenant_id_pack_id_key" ON "hms"."sterile_issues"("tenant_id", "pack_id");
CREATE INDEX "sterile_issues_tenant_id_set_id_issued_at_idx" ON "hms"."sterile_issues"("tenant_id", "set_id", "issued_at");
CREATE INDEX "sterile_issues_tenant_id_surgery_id_idx" ON "hms"."sterile_issues"("tenant_id", "surgery_id");
CREATE INDEX "sterile_issues_tenant_id_branch_id_returned_at_idx" ON "hms"."sterile_issues"("tenant_id", "branch_id", "returned_at");
CREATE UNIQUE INDEX "sterile_issues_one_out" ON "hms"."sterile_issues"("tenant_id", "set_id") WHERE "returned_at" IS NULL;

-- Consumables and implants used in an operation, traceable from the lot to the patient. A wrong entry is struck out with a reason, never changed.
CREATE TABLE "hms"."surgery_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "surgery_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "maker" TEXT,
    "catalogue_no" TEXT,
    "lot_no" TEXT,
    "serial_no" TEXT,
    "udi" TEXT,
    "expires_on" DATE,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "site" TEXT,  -- where an implant went: side, level, tooth
    "fee_item_id" UUID,  -- charged through the operation's charges when given
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "surgery_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "surgery_items_kind_chk" CHECK ("kind" IN ('CONSUMABLE', 'IMPLANT') AND "quantity" BETWEEN 1 AND 1000 AND ("kind" <> 'IMPLANT' OR "lot_no" IS NOT NULL OR "serial_no" IS NOT NULL)),
    CONSTRAINT "surgery_items_voided_chk" CHECK (("voided_at" IS NULL) = ("voided_by" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL))
);
CREATE UNIQUE INDEX "surgery_items_tenant_id_id_key" ON "hms"."surgery_items"("tenant_id", "id");
CREATE INDEX "surgery_items_tenant_id_surgery_id_idx" ON "hms"."surgery_items"("tenant_id", "surgery_id");
CREATE INDEX "surgery_items_tenant_id_patient_id_idx" ON "hms"."surgery_items"("tenant_id", "patient_id");
CREATE INDEX "surgery_items_tenant_id_lot_no_idx" ON "hms"."surgery_items"("tenant_id", "lot_no");
CREATE INDEX "surgery_items_tenant_id_serial_no_idx" ON "hms"."surgery_items"("tenant_id", "serial_no");
CREATE INDEX "surgery_items_tenant_id_fee_item_id_idx" ON "hms"."surgery_items"("tenant_id", "fee_item_id");


-- ═════════ Biomedical waste ═════════
-- Bags that left the storeroom together: to the common treatment facility, or to the hospital's own treatment.
CREATE TABLE "hms"."waste_handovers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "handover_no" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'FACILITY',
    "facility" TEXT NOT NULL,
    "vehicle_no" TEXT,
    "collected_by" TEXT,
    "receipt_no" TEXT,
    "facility_grams" INTEGER,  -- what the facility's own scale said
    "note" TEXT,
    "handed_by" UUID NOT NULL,
    "handed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_handovers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "waste_handovers_kind_chk" CHECK ("kind" IN ('FACILITY', 'OWN_TREATMENT') AND ("facility_grams" IS NULL OR "facility_grams" > 0))
);
CREATE UNIQUE INDEX "waste_handovers_tenant_id_id_key" ON "hms"."waste_handovers"("tenant_id", "id");
CREATE UNIQUE INDEX "waste_handovers_tenant_id_handover_no_key" ON "hms"."waste_handovers"("tenant_id", "handover_no");
CREATE INDEX "waste_handovers_tenant_id_branch_id_handed_at_idx" ON "hms"."waste_handovers"("tenant_id", "branch_id", "handed_at");

-- One bag or box, weighed. The daily register is these rows. A wrong one is struck out with a reason.
CREATE TABLE "hms"."waste_bags" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "bag_no" TEXT NOT NULL,  -- the barcode on the bag: the hospital's own label or a pre-printed one
    "category" TEXT NOT NULL,
    "colour" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "grams" INTEGER NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "recorded_by" UUID NOT NULL,
    "handover_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "waste_bags_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "waste_bags_weight_chk" CHECK ("grams" BETWEEN 1 AND 1000000 AND "colour" IN ('YELLOW', 'RED', 'WHITE', 'BLUE', 'GENERAL')),
    CONSTRAINT "waste_bags_voided_chk" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL OR "handover_id" IS NULL))
);
CREATE UNIQUE INDEX "waste_bags_tenant_id_id_key" ON "hms"."waste_bags"("tenant_id", "id");
CREATE UNIQUE INDEX "waste_bags_tenant_id_bag_no_key" ON "hms"."waste_bags"("tenant_id", "bag_no");
CREATE INDEX "waste_bags_tenant_id_branch_id_collected_at_idx" ON "hms"."waste_bags"("tenant_id", "branch_id", "collected_at");
CREATE INDEX "waste_bags_tenant_id_handover_id_idx" ON "hms"."waste_bags"("tenant_id", "handover_id");

-- Accidents while waste was handled. People are only counted, never named.
CREATE TABLE "hms"."waste_accidents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "accident_no" TEXT NOT NULL,
    "happened_at" TIMESTAMPTZ(3) NOT NULL,
    "major" BOOLEAN NOT NULL DEFAULT false,
    "kind" TEXT NOT NULL,
    "colour" TEXT,
    "area" TEXT NOT NULL,
    "affected" INTEGER NOT NULL DEFAULT 0,
    "deaths" INTEGER NOT NULL DEFAULT 0,
    "sequence" TEXT NOT NULL,
    "effects" TEXT,
    "emergency_steps" TEXT,
    "prevention" TEXT,
    "authority_told_at" TIMESTAMPTZ(3),
    "authority_reference" TEXT,
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_accidents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "waste_accidents_counts_chk" CHECK ("affected" BETWEEN 0 AND 10000 AND "deaths" BETWEEN 0 AND "affected")
);
CREATE UNIQUE INDEX "waste_accidents_tenant_id_id_key" ON "hms"."waste_accidents"("tenant_id", "id");
CREATE UNIQUE INDEX "waste_accidents_tenant_id_accident_no_key" ON "hms"."waste_accidents"("tenant_id", "accident_no");
CREATE INDEX "waste_accidents_tenant_id_branch_id_happened_at_idx" ON "hms"."waste_accidents"("tenant_id", "branch_id", "happened_at");

-- Needle-stick and sharps injuries in a month and an area, as a number only. Who was hurt is for the staff health file, not for here.
CREATE TABLE "hms"."needle_stick_counts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "area" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "needle_stick_counts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "needle_stick_counts_count_chk" CHECK ("count" BETWEEN 0 AND 1000 AND EXTRACT(DAY FROM "month") = 1)
);
CREATE UNIQUE INDEX "needle_stick_counts_tenant_id_id_key" ON "hms"."needle_stick_counts"("tenant_id", "id");
CREATE UNIQUE INDEX "needle_stick_counts_tenant_id_branch_id_month_area_key" ON "hms"."needle_stick_counts"("tenant_id", "branch_id", "month", "area");

-- ═════════ Links ═════════
ALTER TABLE "hms"."assets" ADD CONSTRAINT "assets_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."assets" ADD CONSTRAINT "assets_tenant_id_theatre_id_fkey" FOREIGN KEY ("tenant_id", "theatre_id") REFERENCES "hms"."theatres"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_documents" ADD CONSTRAINT "asset_documents_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_schedules" ADD CONSTRAINT "asset_schedules_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_work_orders" ADD CONSTRAINT "asset_work_orders_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_work_orders" ADD CONSTRAINT "asset_work_orders_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_work_orders" ADD CONSTRAINT "asset_work_orders_tenant_id_schedule_id_fkey" FOREIGN KEY ("tenant_id", "schedule_id") REFERENCES "hms"."asset_schedules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_work_parts" ADD CONSTRAINT "asset_work_parts_tenant_id_work_order_id_fkey" FOREIGN KEY ("tenant_id", "work_order_id") REFERENCES "hms"."asset_work_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_downtimes" ADD CONSTRAINT "asset_downtimes_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_downtimes" ADD CONSTRAINT "asset_downtimes_tenant_id_work_order_id_fkey" FOREIGN KEY ("tenant_id", "work_order_id") REFERENCES "hms"."asset_work_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_events" ADD CONSTRAINT "asset_events_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."asset_condemnations" ADD CONSTRAINT "asset_condemnations_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."device_events" ADD CONSTRAINT "device_events_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."device_events" ADD CONSTRAINT "device_events_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."device_events" ADD CONSTRAINT "device_events_tenant_id_surgery_item_id_fkey" FOREIGN KEY ("tenant_id", "surgery_item_id") REFERENCES "hms"."surgery_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."device_events" ADD CONSTRAINT "device_events_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterilisers" ADD CONSTRAINT "sterilisers_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterilisers" ADD CONSTRAINT "sterilisers_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "hms"."assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."instrument_sets" ADD CONSTRAINT "instrument_sets_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_cycles" ADD CONSTRAINT "sterile_cycles_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_cycles" ADD CONSTRAINT "sterile_cycles_tenant_id_steriliser_id_fkey" FOREIGN KEY ("tenant_id", "steriliser_id") REFERENCES "hms"."sterilisers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_packs" ADD CONSTRAINT "sterile_packs_tenant_id_cycle_id_fkey" FOREIGN KEY ("tenant_id", "cycle_id") REFERENCES "hms"."sterile_cycles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_packs" ADD CONSTRAINT "sterile_packs_tenant_id_set_id_fkey" FOREIGN KEY ("tenant_id", "set_id") REFERENCES "hms"."instrument_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_issues" ADD CONSTRAINT "sterile_issues_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_issues" ADD CONSTRAINT "sterile_issues_tenant_id_pack_id_fkey" FOREIGN KEY ("tenant_id", "pack_id") REFERENCES "hms"."sterile_packs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_issues" ADD CONSTRAINT "sterile_issues_tenant_id_set_id_fkey" FOREIGN KEY ("tenant_id", "set_id") REFERENCES "hms"."instrument_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."sterile_issues" ADD CONSTRAINT "sterile_issues_tenant_id_surgery_id_fkey" FOREIGN KEY ("tenant_id", "surgery_id") REFERENCES "hms"."surgeries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."surgery_items" ADD CONSTRAINT "surgery_items_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."surgery_items" ADD CONSTRAINT "surgery_items_tenant_id_surgery_id_fkey" FOREIGN KEY ("tenant_id", "surgery_id") REFERENCES "hms"."surgeries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."surgery_items" ADD CONSTRAINT "surgery_items_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."surgery_items" ADD CONSTRAINT "surgery_items_tenant_id_fee_item_id_fkey" FOREIGN KEY ("tenant_id", "fee_item_id") REFERENCES "hms"."fee_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."waste_handovers" ADD CONSTRAINT "waste_handovers_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."waste_bags" ADD CONSTRAINT "waste_bags_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."waste_bags" ADD CONSTRAINT "waste_bags_tenant_id_handover_id_fkey" FOREIGN KEY ("tenant_id", "handover_id") REFERENCES "hms"."waste_handovers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."waste_accidents" ADD CONSTRAINT "waste_accidents_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."needle_stick_counts" ADD CONSTRAINT "needle_stick_counts_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Row level security and what the application may do ═════════
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['assets', 'asset_documents', 'asset_schedules', 'asset_work_orders', 'asset_work_parts', 'asset_downtimes', 'asset_events', 'asset_condemnations', 'device_events', 'sterilisers', 'instrument_sets', 'sterile_cycles', 'sterile_packs', 'sterile_issues', 'surgery_items', 'waste_handovers', 'waste_bags', 'waste_accidents', 'needle_stick_counts'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- What describes a thing can be corrected. What was done, measured, given or handed over can only be followed by something else.
GRANT UPDATE ON "hms"."assets", "hms"."asset_schedules", "hms"."device_events", "hms"."sterilisers", "hms"."instrument_sets" TO "hms_app";
GRANT UPDATE ("removed_at", "removed_by", "remove_reason") ON "hms"."asset_documents" TO "hms_app";
GRANT UPDATE ("status", "urgent", "unusable", "assigned_to", "vendor", "task_id", "started_at", "action_taken", "result", "certificate_no", "labour_paise", "closed_by", "closed_at", "close_reason") ON "hms"."asset_work_orders" TO "hms_app";
GRANT UPDATE ("removed_at", "removed_by") ON "hms"."asset_work_parts" TO "hms_app";
GRANT UPDATE ("to_at", "ended_by") ON "hms"."asset_downtimes" TO "hms_app";
GRANT UPDATE ("decision", "decided_by", "decided_at", "decision_note") ON "hms"."asset_condemnations" TO "hms_app";
GRANT UPDATE ("load_no", "program", "temperature_c", "pressure", "exposure_minutes", "ended_at", "status", "chemical", "biological", "biological_lot", "early_reason", "notes", "released_by", "released_at", "failed_by", "failed_at", "fail_reason") ON "hms"."sterile_cycles" TO "hms_app";
GRANT UPDATE ("status") ON "hms"."sterile_packs" TO "hms_app";
GRANT UPDATE ("surgery_id", "warning", "linked_by", "linked_at", "returned_at", "returned_by", "returned_state", "return_note") ON "hms"."sterile_issues" TO "hms_app";
GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "hms"."surgery_items" TO "hms_app";
GRANT UPDATE ("handover_id", "voided_at", "voided_by", "void_reason") ON "hms"."waste_bags" TO "hms_app";
GRANT UPDATE ("effects", "emergency_steps", "prevention", "authority_told_at", "authority_reference", "updated_at") ON "hms"."waste_accidents" TO "hms_app";
GRANT UPDATE ("count", "updated_by", "updated_at") ON "hms"."needle_stick_counts" TO "hms_app";

-- The same guard as every other table with a patient in it: nothing is added to a record that was joined with another.
CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON "hms"."device_events" FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient('patient_id');
CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON "hms"."surgery_items" FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient('patient_id');

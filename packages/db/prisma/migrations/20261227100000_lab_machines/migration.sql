-- Analysers of the laboratory that send their results themselves, and quality control: control materials, their targets and what was measured on them.
-- Nothing here is a result of a patient until a person has accepted it into "lab_order_items" by the way every result takes.

-- How far a result may move from the last one before the screen asks for a second look, in per cent. Set by the hospital; empty: only the last value is shown.
ALTER TABLE "hms"."lab_tests" ADD COLUMN "delta_percent" INTEGER;
ALTER TABLE "hms"."lab_tests" ADD CONSTRAINT "lab_tests_delta_chk" CHECK ("delta_percent" IS NULL OR "delta_percent" BETWEEN 1 AND 1000);

-- ═════════ Analysers ═════════
-- Only a hash of a machine's key is kept.
CREATE TABLE "hms"."lab_machines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "model" TEXT,
    "protocol" TEXT NOT NULL,
    -- Which field of an HL7 message holds the number on the tube. In ASTM it is always O-3.
    "label_field" TEXT NOT NULL DEFAULT 'OBR-3',
    "key_hash" TEXT NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3),
    "problem" TEXT,
    "problem_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,

    CONSTRAINT "lab_machines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_machines_chk" CHECK (length(btrim("name")) >= 2 AND "protocol" IN ('HL7', 'ASTM') AND "label_field" IN ('OBR-3', 'OBR-2', 'SPM-2', 'SAC-3') AND ("ended_at" IS NULL) = ("ended_by" IS NULL))
);
CREATE UNIQUE INDEX "lab_machines_tenant_id_key_hash_key" ON "hms"."lab_machines"("tenant_id", "key_hash");

-- What each code of a machine means here. A code that arrives and is not known is written down without a test, for a person to decide.
CREATE TABLE "hms"."lab_machine_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    -- As the machine names and measures it, from its last message.
    "seen_name" TEXT,
    "seen_unit" TEXT,
    "seen_at" TIMESTAMPTZ(3),
    "test_id" UUID,
    -- The machine's own unit and what its number is multiplied by, only where the hospital entered both. Without a factor the units must be the same.
    "unit" TEXT,
    "factor" DECIMAL(16,8),
    -- A code the hospital does not want, such as an index nobody reports.
    "ignored" BOOLEAN NOT NULL DEFAULT false,
    "set_by" UUID,
    "set_at" TIMESTAMPTZ(3),

    CONSTRAINT "lab_machine_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_machine_codes_chk" CHECK (length("code") BETWEEN 1 AND 80 AND NOT ("ignored" AND "test_id" IS NOT NULL) AND ("factor" IS NULL OR ("factor" > 0 AND "unit" IS NOT NULL AND "test_id" IS NOT NULL)))
);
CREATE UNIQUE INDEX "lab_machine_codes_tenant_id_machine_id_code_key" ON "hms"."lab_machine_codes"("tenant_id", "machine_id", "code");

-- Everything a machine sent for a tube. WAITING: beside the order, not accepted. EXCEPTION: it belongs nowhere yet, "why" says why.
CREATE TABLE "hms"."lab_machine_results" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "control" BOOLEAN NOT NULL DEFAULT false,
    "code" TEXT NOT NULL,
    "raw_value" TEXT NOT NULL,
    "raw_unit" TEXT,
    "raw_flags" TEXT,
    "note" TEXT,
    "observed_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- The same result sent again has the same print and is not kept twice.
    "fingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "why" TEXT,
    "order_id" UUID,
    "item_id" UUID,
    -- In the unit of the hospital's test.
    "result_value" DECIMAL(12,3),
    "result_text" TEXT,
    "control_result_id" UUID,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "reason" TEXT,
    -- The entry of the result's history that it became.
    "revision" INTEGER,

    CONSTRAINT "lab_machine_results_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_machine_results_chk" CHECK ("status" IN ('WAITING', 'ACCEPTED', 'REPEAT', 'REPLACED', 'EXCEPTION', 'DISMISSED', 'CONTROL')
      AND ("status" <> 'EXCEPTION' OR "why" IS NOT NULL) AND ("status" NOT IN ('WAITING', 'ACCEPTED', 'REPEAT', 'REPLACED') OR ("item_id" IS NOT NULL AND "order_id" IS NOT NULL AND num_nonnulls("result_value", "result_text") = 1))
      AND ("status" <> 'ACCEPTED' OR ("decided_by" IS NOT NULL AND "revision" IS NOT NULL)) AND ("status" NOT IN ('REPEAT', 'DISMISSED') OR ("decided_by" IS NOT NULL AND length(btrim(COALESCE("reason", ''))) >= 3))
      AND ("status" = 'CONTROL') = ("control_result_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "lab_machine_results_tenant_id_machine_id_fingerprint_key" ON "hms"."lab_machine_results"("tenant_id", "machine_id", "fingerprint");
CREATE INDEX "lab_machine_results_tenant_id_order_id_idx" ON "hms"."lab_machine_results"("tenant_id", "order_id");
CREATE INDEX "lab_machine_results_tenant_id_branch_id_status_received_at_idx" ON "hms"."lab_machine_results"("tenant_id", "branch_id", "status", "received_at");

-- ═════════ Quality control ═════════
CREATE TABLE "hms"."lab_controls" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "lot" TEXT NOT NULL,
    "expires_on" DATE NOT NULL,
    -- What a machine reads from the control's tube. Two materials in use may not share one.
    "label" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,

    CONSTRAINT "lab_controls_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_controls_chk" CHECK (length(btrim("name")) >= 2 AND length(btrim("lot")) >= 1 AND length(btrim("level")) >= 1 AND ("ended_at" IS NULL) = ("ended_by" IS NULL))
);
CREATE UNIQUE INDEX "lab_controls_label_in_use_key" ON "hms"."lab_controls"("tenant_id", "branch_id", upper("label")) WHERE "label" IS NOT NULL AND "ended_at" IS NULL;

-- The mean and SD one material should have for one test, on one machine or by hand. A change ends the row and starts another, so an old value keeps the target it was judged by.
CREATE TABLE "hms"."lab_control_targets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "control_id" UUID NOT NULL,
    "test_id" UUID NOT NULL,
    "machine_id" UUID,
    "mean" DECIMAL(14,4) NOT NULL,
    "sd" DECIMAL(14,4) NOT NULL,
    "set_by" UUID NOT NULL,
    "set_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "lab_control_targets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_control_targets_chk" CHECK ("sd" > 0)
);
CREATE UNIQUE INDEX "lab_control_targets_one_now_key" ON "hms"."lab_control_targets"("tenant_id", "control_id", "test_id", COALESCE("machine_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "ended_at" IS NULL;
CREATE INDEX "lab_control_targets_tenant_id_test_id_idx" ON "hms"."lab_control_targets"("tenant_id", "test_id");

-- One value measured on a control, and what the rules said at that moment. It is never changed; a typing mistake is taken out with a reason and stays in sight.
CREATE TABLE "hms"."lab_control_results" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "target_id" UUID NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    "measured_at" TIMESTAMPTZ(3) NOT NULL,
    "rules" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "outcome" TEXT NOT NULL,
    -- Empty when the machine sent it.
    "entered_by" UUID,
    "entered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "action" TEXT,
    "action_by" UUID,
    "action_at" TIMESTAMPTZ(3),
    "withdrawn_by" UUID,
    "withdrawn_at" TIMESTAMPTZ(3),
    "withdrawn_reason" TEXT,

    CONSTRAINT "lab_control_results_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_control_results_chk" CHECK ("outcome" IN ('OK', 'WARNING', 'REJECTED') AND ("outcome" = 'OK') = (cardinality("rules") = 0) AND num_nonnulls("action", "action_by", "action_at") IN (0, 3) AND num_nonnulls("withdrawn_by", "withdrawn_at", "withdrawn_reason") IN (0, 3))
);
CREATE INDEX "lab_control_results_tenant_id_target_id_measured_at_idx" ON "hms"."lab_control_results"("tenant_id", "target_id", "measured_at");

-- What was done to a machine or a method, in a sentence: service, new reagent, calibration. A note, not a maintenance plan.
CREATE TABLE "hms"."lab_qc_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "machine_id" UUID,
    "text" TEXT NOT NULL,
    "written_by" UUID NOT NULL,
    "written_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_qc_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_qc_notes_chk" CHECK (length(btrim("text")) BETWEEN 3 AND 500)
);
CREATE INDEX "lab_qc_notes_tenant_id_branch_id_written_at_idx" ON "hms"."lab_qc_notes"("tenant_id", "branch_id", "written_at");

-- ═════════ Links, tenant isolation, and what may still change ═════════
DO $$
DECLARE r record; t TEXT; tables TEXT[] := ARRAY['lab_machines', 'lab_machine_codes', 'lab_machine_results', 'lab_controls', 'lab_control_targets', 'lab_control_results', 'lab_qc_notes'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('CREATE UNIQUE INDEX %I ON hms.%I(tenant_id, id)', t || '_tenant_id_id_key', t);
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('lab_machines', 'branch_id', 'branches'), ('lab_machine_codes', 'machine_id', 'lab_machines'), ('lab_machine_codes', 'test_id', 'lab_tests'),
    ('lab_machine_results', 'machine_id', 'lab_machines'), ('lab_machine_results', 'branch_id', 'branches'), ('lab_machine_results', 'order_id', 'lab_orders'), ('lab_machine_results', 'item_id', 'lab_order_items'), ('lab_machine_results', 'control_result_id', 'lab_control_results'),
    ('lab_controls', 'branch_id', 'branches'), ('lab_control_targets', 'control_id', 'lab_controls'), ('lab_control_targets', 'test_id', 'lab_tests'), ('lab_control_targets', 'machine_id', 'lab_machines'),
    ('lab_control_results', 'target_id', 'lab_control_targets'), ('lab_qc_notes', 'branch_id', 'branches'), ('lab_qc_notes', 'machine_id', 'lab_machines')) AS v(tbl, col, target)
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
GRANT UPDATE ("name", "model", "protocol", "label_field", "key_hash", "last_seen_at", "problem", "problem_at", "ended_at", "ended_by") ON "hms"."lab_machines" TO "hms_app";
GRANT UPDATE ("seen_name", "seen_unit", "seen_at", "test_id", "unit", "factor", "ignored", "set_by", "set_at") ON "hms"."lab_machine_codes" TO "hms_app";
GRANT UPDATE ("status", "why", "order_id", "item_id", "result_value", "result_text", "control_result_id", "decided_by", "decided_at", "reason", "revision") ON "hms"."lab_machine_results" TO "hms_app";
GRANT UPDATE ("name", "expires_on", "label", "ended_at", "ended_by") ON "hms"."lab_controls" TO "hms_app";
GRANT UPDATE ("ended_at") ON "hms"."lab_control_targets" TO "hms_app";
GRANT UPDATE ("action", "action_by", "action_at", "withdrawn_by", "withdrawn_at", "withdrawn_reason") ON "hms"."lab_control_results" TO "hms_app";

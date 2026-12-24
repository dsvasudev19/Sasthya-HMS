-- Laboratory results that can be trusted: every value ever entered is kept, a critical value is owned by someone until it is
-- acknowledged, reports are verified by a named person, and a released report is only ever corrected as a new version.

-- ═════════ Orders and items: what is in force now ═════════
ALTER TABLE "hms"."lab_orders"
  ADD COLUMN "report_version" INTEGER NOT NULL DEFAULT 0,  -- 0 until the first release
  ADD COLUMN "verification" TEXT,
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(3),
  ADD COLUMN "cancelled_by" UUID,
  ADD COLUMN "cancel_reason" TEXT;
ALTER TABLE "hms"."lab_orders" ADD CONSTRAINT "lab_orders_verification_chk"
  CHECK ("verification" IS NULL OR "verification" IN ('SECOND_PERSON', 'SAME_PERSON', 'AMENDER', 'NOT_RECORDED'));

-- The limits a result is flagged against are copied onto the item when it is ordered, so a later change to the catalogue
-- cannot quietly change what an old result means.
ALTER TABLE "hms"."lab_order_items"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,        -- 0 until the first entry
  ADD COLUMN "ref_low" DECIMAL(12,3),
  ADD COLUMN "ref_high" DECIMAL(12,3),
  ADD COLUMN "crit_low" DECIMAL(12,3),
  ADD COLUMN "crit_high" DECIMAL(12,3),
  ADD COLUMN "range_label" TEXT;
CREATE UNIQUE INDEX "lab_order_items_tenant_id_id_key" ON "hms"."lab_order_items"("tenant_id", "id");

-- ═════════ Optional ranges per sex and age band. Empty until the hospital fills them in; none are supplied. ═════════
CREATE TABLE "hms"."lab_test_ranges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "test_id" UUID NOT NULL,
    "sex" "hms"."Gender",
    "age_unit" TEXT NOT NULL DEFAULT 'YEARS',
    "age_from" INTEGER,
    "age_to" INTEGER,
    "ref_low" DECIMAL(12,3),
    "ref_high" DECIMAL(12,3),
    "crit_low" DECIMAL(12,3),
    "crit_high" DECIMAL(12,3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_test_ranges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_test_ranges_chk" CHECK (
      "age_unit" IN ('DAYS', 'MONTHS', 'YEARS')
      AND ("age_from" IS NULL OR "age_from" >= 0) AND ("age_to" IS NULL OR "age_to" >= COALESCE("age_from", 0))
      AND ("ref_low" IS NOT NULL OR "ref_high" IS NOT NULL)
      AND ("ref_low" IS NULL OR "ref_high" IS NULL OR "ref_low" <= "ref_high")
      AND ("crit_low" IS NULL OR "crit_high" IS NULL OR "crit_low" < "crit_high"))
);
CREATE UNIQUE INDEX "lab_test_ranges_tenant_id_id_key" ON "hms"."lab_test_ranges"("tenant_id", "id");
CREATE INDEX "lab_test_ranges_tenant_id_test_id_idx" ON "hms"."lab_test_ranges"("tenant_id", "test_id");

-- ═════════ History: one row per entry, correction, amendment or withdrawal ═════════
CREATE TABLE "hms"."lab_result_revisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "result_value" DECIMAL(12,3),
    "result_text" TEXT,
    "flag" "hms"."ResultFlag",
    "notes" TEXT,
    "unit" TEXT,
    "ref_range" TEXT,
    "ref_low" DECIMAL(12,3),
    "ref_high" DECIMAL(12,3),
    "crit_low" DECIMAL(12,3),
    "crit_high" DECIMAL(12,3),
    "range_label" TEXT,
    "reason" TEXT,
    "report_version" INTEGER,                             -- set on an amendment: the report version it produced
    "entered_by" UUID,
    "entered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_result_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_result_revisions_chk" CHECK (
      "revision" > 0
      AND "kind" IN ('ENTRY', 'CORRECTION', 'AMENDMENT', 'WITHDRAWN', 'CARRIED_OVER')
      AND ("kind" IN ('ENTRY', 'CARRIED_OVER') OR length(btrim(COALESCE("reason", ''))) >= 3)
      AND ("kind" = 'WITHDRAWN') = ("result_value" IS NULL AND "result_text" IS NULL)
      AND ("kind" <> 'AMENDMENT' OR "report_version" IS NOT NULL))
);
CREATE UNIQUE INDEX "lab_result_revisions_tenant_id_id_key" ON "hms"."lab_result_revisions"("tenant_id", "id");
CREATE UNIQUE INDEX "lab_result_revisions_tenant_id_item_id_revision_key" ON "hms"."lab_result_revisions"("tenant_id", "item_id", "revision");
CREATE INDEX "lab_result_revisions_tenant_id_order_id_idx" ON "hms"."lab_result_revisions"("tenant_id", "order_id");

-- ═════════ Report versions: who put their name to what, and why it was reissued ═════════
CREATE TABLE "hms"."lab_report_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "reason" TEXT,
    "verification" TEXT NOT NULL,
    "issued_by" UUID,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_report_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_report_versions_chk" CHECK (
      "version" > 0
      AND "verification" IN ('SECOND_PERSON', 'SAME_PERSON', 'AMENDER', 'NOT_RECORDED')
      AND ("version" = 1 OR length(btrim(COALESCE("reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "lab_report_versions_tenant_id_id_key" ON "hms"."lab_report_versions"("tenant_id", "id");
CREATE UNIQUE INDEX "lab_report_versions_tenant_id_order_id_version_key" ON "hms"."lab_report_versions"("tenant_id", "order_id", "version");

-- ═════════ Alerts: a critical value, or a change to a result someone may have acted on ═════════
-- The value itself is read from the revision the alert points at, so an alert can never show anything but what was entered.
CREATE TABLE "hms"."lab_result_alerts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "previous_revision" INTEGER,
    "kind" TEXT NOT NULL DEFAULT 'CRITICAL',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "doctor_id" UUID,                                     -- who ordered the test
    "admission_doctor_id" UUID,                           -- who the patient is admitted under right now
    "raised_by" UUID,
    "raised_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "escalated_at" TIMESTAMPTZ(3),
    "acknowledged_by" UUID,
    "acknowledged_at" TIMESTAMPTZ(3),
    "ack_via" TEXT,
    "action_taken" TEXT,
    "informed_name" TEXT,
    "informed_at" TIMESTAMPTZ(3),
    "superseded_at" TIMESTAMPTZ(3),
    "superseded_by_revision" INTEGER,

    CONSTRAINT "lab_result_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_result_alerts_chk" CHECK (
      "kind" IN ('CRITICAL', 'CHANGED')
      AND "status" IN ('OPEN', 'ACKNOWLEDGED', 'SUPERSEDED')
      AND ("status" <> 'ACKNOWLEDGED' OR ("acknowledged_by" IS NOT NULL AND "acknowledged_at" IS NOT NULL AND "ack_via" IN ('SCREEN', 'PHONE') AND "action_taken" IS NOT NULL))
      AND ("ack_via" IS DISTINCT FROM 'PHONE' OR ("informed_name" IS NOT NULL AND "informed_at" IS NOT NULL))
      AND ("status" <> 'SUPERSEDED' OR ("superseded_at" IS NOT NULL AND "superseded_by_revision" IS NOT NULL)))
);
CREATE UNIQUE INDEX "lab_result_alerts_tenant_id_id_key" ON "hms"."lab_result_alerts"("tenant_id", "id");
CREATE UNIQUE INDEX "lab_result_alerts_tenant_id_item_id_revision_key" ON "hms"."lab_result_alerts"("tenant_id", "item_id", "revision");
CREATE INDEX "lab_result_alerts_tenant_id_status_raised_at_idx" ON "hms"."lab_result_alerts"("tenant_id", "status", "raised_at");
CREATE INDEX "lab_result_alerts_tenant_id_patient_id_idx" ON "hms"."lab_result_alerts"("tenant_id", "patient_id");
CREATE INDEX "lab_result_alerts_tenant_id_order_id_idx" ON "hms"."lab_result_alerts"("tenant_id", "order_id");

-- ═════════ Foreign keys through the tenant ═════════
ALTER TABLE "hms"."lab_test_ranges" ADD CONSTRAINT "lab_test_ranges_tenant_id_test_id_fkey" FOREIGN KEY ("tenant_id", "test_id") REFERENCES "hms"."lab_tests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_revisions" ADD CONSTRAINT "lab_result_revisions_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."lab_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_revisions" ADD CONSTRAINT "lab_result_revisions_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "hms"."lab_order_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_report_versions" ADD CONSTRAINT "lab_report_versions_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."lab_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_alerts" ADD CONSTRAINT "lab_result_alerts_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_alerts" ADD CONSTRAINT "lab_result_alerts_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_alerts" ADD CONSTRAINT "lab_result_alerts_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "hms"."lab_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_alerts" ADD CONSTRAINT "lab_result_alerts_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "hms"."lab_order_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."lab_result_alerts" ADD CONSTRAINT "lab_result_alerts_tenant_id_item_id_revision_fkey" FOREIGN KEY ("tenant_id", "item_id", "revision") REFERENCES "hms"."lab_result_revisions"("tenant_id", "item_id", "revision") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ Backfill: results that already exist become the first revision ═════════
-- Row-level security is forced on the owner too, so it is lifted for the length of this backfill and put back below.
ALTER TABLE "hms"."lab_tests" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."lab_orders" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."lab_order_items" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."consultations" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."appointments" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admissions" NO FORCE ROW LEVEL SECURITY;

-- The limits in the catalogue today are what an existing item would have been flagged against, so they are what it keeps.
UPDATE "hms"."lab_order_items" i SET "ref_low" = t."ref_low", "ref_high" = t."ref_high", "crit_low" = t."crit_low", "crit_high" = t."crit_high"
  FROM "hms"."lab_tests" t WHERE t."tenant_id" = i."tenant_id" AND t."id" = i."test_id";
UPDATE "hms"."lab_order_items" SET "revision" = 1 WHERE "result_value" IS NOT NULL OR "result_text" IS NOT NULL;
-- Numeric limits stay empty on these rows: nobody recorded which ones were in force when the value was entered.
INSERT INTO "hms"."lab_result_revisions" ("id", "tenant_id", "order_id", "item_id", "revision", "kind", "result_value", "result_text", "flag", "notes", "unit", "ref_range", "reason", "entered_by", "entered_at")
SELECT gen_random_uuid(), i."tenant_id", i."order_id", i."id", 1, 'CARRIED_OVER', i."result_value", i."result_text", i."flag", i."notes", i."unit", i."ref_range",
       'Value held when result history began; earlier changes were not recorded', i."resulted_by", COALESCE(i."resulted_at", o."created_at")
  FROM "hms"."lab_order_items" i JOIN "hms"."lab_orders" o ON o."tenant_id" = i."tenant_id" AND o."id" = i."order_id" WHERE i."revision" = 1;

UPDATE "hms"."lab_orders" SET "report_version" = 1, "verification" = 'NOT_RECORDED' WHERE "status" = 'RELEASED';
INSERT INTO "hms"."lab_report_versions" ("id", "tenant_id", "order_id", "version", "verification", "issued_by", "issued_at")
SELECT gen_random_uuid(), "tenant_id", "id", 1, 'NOT_RECORDED', "released_by", COALESCE("released_at", "created_at") FROM "hms"."lab_orders" WHERE "status" = 'RELEASED';

-- Critical values from the last two days (the window the notification bell used until now) start as unacknowledged alerts.
INSERT INTO "hms"."lab_result_alerts" ("id", "tenant_id", "branch_id", "patient_id", "order_id", "item_id", "revision", "kind", "status", "doctor_id", "admission_doctor_id", "raised_by", "raised_at")
SELECT gen_random_uuid(), o."tenant_id", o."branch_id", o."patient_id", o."id", i."id", 1, 'CRITICAL', 'OPEN', COALESCE(c."doctor_id", ap."doctor_id"),
       (SELECT a."doctor_id" FROM "hms"."admissions" a WHERE a."tenant_id" = o."tenant_id" AND a."patient_id" = o."patient_id" AND a."status" = 'ADMITTED' ORDER BY a."admitted_at" DESC LIMIT 1),
       i."resulted_by", i."resulted_at"
  FROM "hms"."lab_order_items" i
  JOIN "hms"."lab_orders" o ON o."tenant_id" = i."tenant_id" AND o."id" = i."order_id"
  LEFT JOIN "hms"."consultations" c ON c."tenant_id" = o."tenant_id" AND c."id" = o."consultation_id"
  LEFT JOIN "hms"."appointments" ap ON ap."tenant_id" = c."tenant_id" AND ap."id" = c."appointment_id"
 WHERE i."revision" = 1 AND i."flag" IN ('CRITICAL_LOW', 'CRITICAL_HIGH') AND o."status" <> 'CANCELLED' AND i."resulted_at" >= now() - interval '2 days';

ALTER TABLE "hms"."lab_tests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."lab_orders" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."lab_order_items" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."consultations" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."appointments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admissions" FORCE ROW LEVEL SECURITY;

-- ═════════ Row level security and what the application may do ═════════
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['lab_test_ranges', 'lab_result_revisions', 'lab_report_versions', 'lab_result_alerts'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- History and report versions are append-only. A range is retired, never rewritten. An alert can be closed, never edited or removed.
GRANT UPDATE ("active") ON "hms"."lab_test_ranges" TO "hms_app";
GRANT UPDATE ("status", "escalated_at", "acknowledged_by", "acknowledged_at", "ack_via", "action_taken", "informed_name", "informed_at", "superseded_at", "superseded_by_revision")
  ON "hms"."lab_result_alerts" TO "hms_app";

-- The database itself refuses a result that changes without its history row, whatever code asks for it.
CREATE FUNCTION "hms"."lab_result_needs_history"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.result_value IS NULL AND NEW.result_text IS NULL THEN RETURN NEW; END IF;
  ELSIF NEW.revision = OLD.revision AND (NEW.result_value, NEW.result_text, NEW.flag, NEW.notes) IS NOT DISTINCT FROM (OLD.result_value, OLD.result_text, OLD.flag, OLD.notes) THEN
    RETURN NEW;
  ELSIF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'a lab result changes one revision at a time' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM hms.lab_result_revisions r
     WHERE r.tenant_id = NEW.tenant_id AND r.item_id = NEW.id AND r.revision = NEW.revision
       AND (r.result_value, r.result_text, r.flag, r.notes) IS NOT DISTINCT FROM (NEW.result_value, NEW.result_text, NEW.flag, NEW.notes)
  ) THEN
    RAISE EXCEPTION 'a lab result cannot change without a matching history entry' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "lab_result_needs_history" BEFORE INSERT OR UPDATE ON "hms"."lab_order_items" FOR EACH ROW EXECUTE FUNCTION "hms"."lab_result_needs_history"();

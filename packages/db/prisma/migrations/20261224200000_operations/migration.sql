-- Running the service: jobs that any worker can pick up, workers that say they are alive, limits shared by every API server, push notifications,
-- delivery reports for messages, and a record of backups and tested restores.

-- ═════════ Background work ═════════
-- One row per job and hospital (or '*' for a job that belongs to the whole platform). A worker takes a row for a limited time, so any number of workers
-- can run, one that dies is replaced when its time runs out, and a hospital whose job keeps failing waits longer each time without holding up anyone else.
CREATE TABLE "platform"."job_states" (
    "job" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "next_run_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_owner" UUID,
    "lease_until" TIMESTAMPTZ(3),
    "last_started_at" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_duration_ms" INTEGER,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "last_error_at" TIMESTAMPTZ(3),

    CONSTRAINT "job_states_pkey" PRIMARY KEY ("job", "scope"),
    CONSTRAINT "job_states_lease_chk" CHECK (("lease_owner" IS NULL) = ("lease_until" IS NULL))
);
CREATE INDEX "job_states_job_next_run_at_idx" ON "platform"."job_states"("job", "next_run_at");
GRANT DELETE ON "platform"."job_states" TO "hms_app";

-- A worker writes here every few seconds. No recent row means nobody is sending reminders or escalating critical results.
CREATE TABLE "platform"."worker_instances" (
    "id" UUID NOT NULL,
    "host" TEXT NOT NULL,
    "version" TEXT,
    "provider" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ(3),
    "running" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "worker_instances_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "worker_instances_last_seen_at_idx" ON "platform"."worker_instances"("last_seen_at");
GRANT DELETE ON "platform"."worker_instances" TO "hms_app";

-- ═════════ Limits shared by every API server ═════════
-- Only counters for the next minute or so: unlogged, because losing them in a crash costs nothing and writing them stays cheap.
CREATE UNLOGGED TABLE "platform"."rate_limits" (
    "key" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "window_ends_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "rate_limits_window_ends_at_idx" ON "platform"."rate_limits"("window_ends_at");
GRANT DELETE ON "platform"."rate_limits" TO "hms_app";

-- ═════════ Backups ═════════
-- Written by the backup and restore scripts with the owner role. The application only reads it, to show when a restore was last proven to work.
CREATE TABLE "platform"."backup_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3) NOT NULL,
    "size_bytes" BIGINT,
    "artifact" TEXT,
    "details" JSONB,

    CONSTRAINT "backup_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "backup_runs_kind_chk" CHECK ("kind" IN ('DATABASE', 'DOCUMENTS', 'RESTORE_TEST'))
);
CREATE INDEX "backup_runs_kind_finished_at_idx" ON "platform"."backup_runs"("kind", "finished_at" DESC);
REVOKE INSERT, UPDATE, DELETE ON "platform"."backup_runs" FROM "hms_app";
-- The backup job writes its own line. Where its role is made later (infra/postgres/bootstrap.sql), the same grant is given by hand; docs/OPERATIONS.md has it.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_backup') THEN GRANT INSERT ON "platform"."backup_runs" TO "hms_backup"; END IF;
  -- /ready compares what has been applied with what this version needs. A database built without Prisma has no such table.
  IF to_regclass('platform._prisma_migrations') IS NOT NULL THEN GRANT SELECT ON "platform"."_prisma_migrations" TO "hms_app"; END IF;
END $$;

-- ═════════ Messages ═════════
ALTER TYPE "hms"."MessageStatus" ADD VALUE 'DELIVERED' AFTER 'SENT';
ALTER TABLE "hms"."messages"
    ADD COLUMN "vars" JSONB,
    ADD COLUMN "provider" TEXT,
    ADD COLUMN "sending_at" TIMESTAMPTZ(3),
    ADD COLUMN "expires_at" TIMESTAMPTZ(3),
    ADD COLUMN "delivered_at" TIMESTAMPTZ(3);
COMMENT ON COLUMN "hms"."messages"."sending_at" IS 'Set just before the gateway is called and cleared with the answer. Still set later: the worker stopped in between, and nobody knows whether it went out.';
-- The queue is read per hospital every minute; sent messages far outnumber waiting ones.
CREATE INDEX "messages_waiting_idx" ON "hms"."messages"("tenant_id", "next_attempt_at") WHERE "status" = 'QUEUED';

-- A delivery report names the gateway's own number for a message. This finds the hospital and the message without looking inside any hospital.
CREATE TABLE "platform"."message_refs" (
    "provider" TEXT NOT NULL,
    "provider_ref" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_refs_pkey" PRIMARY KEY ("provider", "provider_ref")
);
CREATE INDEX "message_refs_created_at_idx" ON "platform"."message_refs"("created_at");
GRANT DELETE ON "platform"."message_refs" TO "hms_app";

-- ═════════ Push notifications ═════════
-- The address of one installed app. It belongs to whoever is signed in on that phone now, and stops working with that sign-in.
CREATE TABLE "platform"."push_tokens" (
    "id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "app" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_tokens_app_chk" CHECK ("app" IN ('staff', 'patient'))
);
CREATE UNIQUE INDEX "push_tokens_token_key" ON "platform"."push_tokens"("token");
CREATE INDEX "push_tokens_identity_id_app_idx" ON "platform"."push_tokens"("identity_id", "app");
CREATE INDEX "push_tokens_session_id_idx" ON "platform"."push_tokens"("session_id");
ALTER TABLE "platform"."push_tokens" ADD CONSTRAINT "push_tokens_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "platform"."identities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "platform"."push_tokens" ADD CONSTRAINT "push_tokens_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "platform"."sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
GRANT DELETE ON "platform"."push_tokens" TO "hms_app";

-- One row per phone. The text never names a patient, a test or a value: it shows on a locked screen and passes through other companies' servers.
CREATE TABLE "hms"."push_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB,
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "ticket_id" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "error" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_messages_app_chk" CHECK ("app" IN ('staff', 'patient')),
    CONSTRAINT "push_messages_status_chk" CHECK ("status" IN ('QUEUED', 'SENT', 'DELIVERED', 'FAILED'))
);
CREATE UNIQUE INDEX "push_messages_tenant_id_id_key" ON "hms"."push_messages"("tenant_id", "id");
CREATE UNIQUE INDEX "push_messages_tenant_id_dedupe_key_key" ON "hms"."push_messages"("tenant_id", "dedupe_key");
CREATE INDEX "push_messages_tenant_id_status_next_attempt_at_idx" ON "hms"."push_messages"("tenant_id", "status", "next_attempt_at");
ALTER TABLE "hms"."push_messages" ADD CONSTRAINT "push_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."push_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."push_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "hms"."push_messages" USING ("tenant_id" = "hms"."current_tenant_id"()) WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());

-- ═════════ Reports by email ═════════
-- The person who made the schedule is told that the report is ready. The file itself stays in the application, behind their sign-in.
ALTER TABLE "hms"."report_schedules" ADD COLUMN "notify_email" BOOLEAN NOT NULL DEFAULT false;

-- ═════════ How long is the queue ═════════
-- Counts only, hospital by hospital under each one's own row-level security, so the caller learns nothing it could not count for itself.
CREATE FUNCTION "platform"."message_queue"() RETURNS TABLE ("tenant_id" uuid, "waiting" bigint, "due" bigint, "oldest_due" timestamptz, "failed_24h" bigint, "push_due" bigint, "push_oldest_due" timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog AS $$
DECLARE t uuid; before text := current_setting('app.tenant_id', true);
BEGIN
  FOR t IN SELECT x.id FROM platform.tenants x WHERE x.status IN ('TRIAL', 'ACTIVE', 'SUSPENDED') LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    RETURN QUERY SELECT t, a.n, a.d, a.o, b.n, c.n, c.o
      FROM (SELECT count(*) AS n, count(*) FILTER (WHERE m.next_attempt_at <= now()) AS d, min(m.next_attempt_at) FILTER (WHERE m.next_attempt_at <= now()) AS o FROM hms.messages m WHERE m.tenant_id = t AND m.status = 'QUEUED') a,
           (SELECT count(*) AS n FROM hms.messages m WHERE m.tenant_id = t AND m.status = 'FAILED' AND m.created_at > now() - interval '1 day') b,
           (SELECT count(*) AS n, min(p.next_attempt_at) AS o FROM hms.push_messages p WHERE p.tenant_id = t AND p.status = 'QUEUED' AND p.next_attempt_at <= now()) c;
  END LOOP;
  PERFORM set_config('app.tenant_id', coalesce(before, ''), true);
END $$;
REVOKE ALL ON FUNCTION "platform"."message_queue"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "platform"."message_queue"() TO "hms_app";

-- ═════════ Finding patients, bills and orders by what people type ═════════
-- With row-level security, "contains" searches cannot use an index at all: PostgreSQL will not show a row to such a comparison before it has checked the
-- hospital, so every keystroke read every patient. Here the words and numbers people search by are kept on their own, sorted, and a search is a range of
-- them. A patient is found by the beginning of any part of the name, by the number, and by the beginning or the end of the phone number.
CREATE TABLE "hms"."search_keys" (
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT COLLATE "C" NOT NULL,
    "ref_id" UUID NOT NULL,

    CONSTRAINT "search_keys_pkey" PRIMARY KEY ("tenant_id", "kind", "key", "ref_id"),
    CONSTRAINT "search_keys_kind_chk" CHECK ("kind" IN ('patient', 'invoice', 'customer', 'lab_order'))
);
CREATE INDEX "search_keys_tenant_id_ref_id_idx" ON "hms"."search_keys"("tenant_id", "ref_id");
ALTER TABLE "hms"."search_keys" ADD CONSTRAINT "search_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A name is cut at spaces and punctuation only: vowel signs of Hindi and other scripts belong to their word.
CREATE FUNCTION "hms"."search_words"(t text) RETURNS SETOF text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT DISTINCT left(w, 60) FROM (SELECT lower(btrim(t)) AS w UNION ALL SELECT regexp_split_to_table(lower(t), '[\s\-_/.,;:()''"]+')) x WHERE w <> '' $$;
-- SUN-2026-00012 is found as sun-2026-00012, 00012 and 12.
CREATE FUNCTION "hms"."search_number"(t text) RETURNS SETOF text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT DISTINCT left(w, 60) FROM (SELECT lower(btrim(t)) AS w UNION ALL SELECT substring(lower(t) from '[^\s\-/]+$') UNION ALL SELECT ltrim(substring(t from '\d+$'), '0')) x WHERE w <> '' $$;
-- The end of a phone number is kept back to front, so that "ends with" is a range as well.
CREATE FUNCTION "hms"."search_phone"(t text) RETURNS SETOF text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT w FROM (SELECT right(regexp_replace(t, '\D', '', 'g'), 10) AS d) x, LATERAL (VALUES ('#' || d), ('~' || reverse(d))) v(w) WHERE d <> '' $$;

CREATE FUNCTION "hms"."keep_patient_keys"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
DECLARE target uuid := coalesce(NEW.merged_into_id, NEW.id);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM hms.search_keys k WHERE k.tenant_id = NEW.tenant_id AND k.ref_id = NEW.id AND k.kind = 'patient'
      -- The numbers of records that were joined with this one stay: an old card must still find the patient.
      AND NOT k.key IN (SELECT hms.search_number(p.patient_no) FROM hms.patients p WHERE p.tenant_id = NEW.tenant_id AND p.merged_into_id = NEW.id);
  END IF;
  INSERT INTO hms.search_keys (tenant_id, kind, key, ref_id)
    SELECT NEW.tenant_id, 'patient', w, target FROM (
      SELECT hms.search_number(NEW.patient_no) AS w
      UNION SELECT w FROM hms.search_words(NEW.full_name) w WHERE NEW.merged_into_id IS NULL
      UNION SELECT w FROM hms.search_phone(NEW.phone) w WHERE NEW.merged_into_id IS NULL AND NEW.phone IS NOT NULL) x ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER "keep_patient_keys" AFTER INSERT OR UPDATE OF "full_name", "patient_no", "phone", "merged_into_id" ON "hms"."patients" FOR EACH ROW EXECUTE FUNCTION "hms"."keep_patient_keys"();

-- Numbers of bills and orders never change, so they are written once.
CREATE FUNCTION "hms"."keep_number_key"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
BEGIN
  INSERT INTO hms.search_keys (tenant_id, kind, key, ref_id) SELECT NEW.tenant_id, TG_ARGV[0], w, NEW.id FROM hms.search_number(to_jsonb(NEW) ->> TG_ARGV[1]) w ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER "keep_number_key" AFTER INSERT ON "hms"."invoices" FOR EACH ROW EXECUTE FUNCTION "hms"."keep_number_key"('invoice', 'invoice_no');
CREATE TRIGGER "keep_number_key" AFTER INSERT ON "hms"."lab_orders" FOR EACH ROW EXECUTE FUNCTION "hms"."keep_number_key"('lab_order', 'order_no');

-- A bill made out to someone who is not registered is found by the name on it, and every bill by the number of a credit note against it.
CREATE FUNCTION "hms"."keep_customer_key"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
BEGIN
  INSERT INTO hms.search_keys (tenant_id, kind, key, ref_id) SELECT NEW.tenant_id, 'customer', w, NEW.id FROM hms.search_words(NEW.customer_name) w ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER "keep_customer_key" AFTER INSERT ON "hms"."invoices" FOR EACH ROW WHEN (NEW.customer_name IS NOT NULL) EXECUTE FUNCTION "hms"."keep_customer_key"();
CREATE FUNCTION "hms"."keep_credit_note_key"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hms AS $$
BEGIN
  INSERT INTO hms.search_keys (tenant_id, kind, key, ref_id) SELECT NEW.tenant_id, 'invoice', w, NEW.invoice_id FROM hms.search_number(NEW.note_no) w ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER "keep_credit_note_key" AFTER INSERT ON "hms"."credit_notes" FOR EACH ROW EXECUTE FUNCTION "hms"."keep_credit_note_key"();

-- What is there already, hospital by hospital under its own row-level security.
DO $$ DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM platform.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO hms.search_keys (tenant_id, kind, key, ref_id)
      SELECT p.tenant_id, 'patient', w, coalesce(p.merged_into_id, p.id) FROM hms.patients p, hms.search_number(p.patient_no) w WHERE p.tenant_id = t
      UNION SELECT p.tenant_id, 'patient', w, p.id FROM hms.patients p, hms.search_words(p.full_name) w WHERE p.tenant_id = t AND p.merged_into_id IS NULL
      UNION SELECT p.tenant_id, 'patient', w, p.id FROM hms.patients p, hms.search_phone(p.phone) w WHERE p.tenant_id = t AND p.merged_into_id IS NULL AND p.phone IS NOT NULL
      UNION SELECT i.tenant_id, 'invoice', w, i.id FROM hms.invoices i, hms.search_number(i.invoice_no) w WHERE i.tenant_id = t
      UNION SELECT i.tenant_id, 'customer', w, i.id FROM hms.invoices i, hms.search_words(i.customer_name) w WHERE i.tenant_id = t AND i.customer_name IS NOT NULL
      UNION SELECT c.tenant_id, 'invoice', w, c.invoice_id FROM hms.credit_notes c, hms.search_number(c.note_no) w WHERE c.tenant_id = t
      UNION SELECT o.tenant_id, 'lab_order', w, o.id FROM hms.lab_orders o, hms.search_number(o.order_no) w WHERE o.tenant_id = t ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
ALTER TABLE "hms"."search_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."search_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "hms"."search_keys" USING ("tenant_id" = "hms"."current_tenant_id"()) WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());

-- ═════════ Indexes for lists that grow with the hospital ═════════
-- A patient's own visits, stays, papers and messages; without these each record opened read whole tables.
CREATE INDEX "appointments_tenant_id_patient_id_scheduled_at_idx" ON "hms"."appointments"("tenant_id", "patient_id", "scheduled_at");
CREATE INDEX "messages_tenant_id_patient_id_idx" ON "hms"."messages"("tenant_id", "patient_id");
CREATE INDEX "dispenses_tenant_id_patient_id_idx" ON "hms"."dispenses"("tenant_id", "patient_id");
CREATE INDEX "er_visits_tenant_id_patient_id_idx" ON "hms"."er_visits"("tenant_id", "patient_id");
CREATE INDEX "surgeries_tenant_id_patient_id_idx" ON "hms"."surgeries"("tenant_id", "patient_id");
CREATE INDEX "claims_tenant_id_patient_id_idx" ON "hms"."claims"("tenant_id", "patient_id");
CREATE INDEX "tasks_tenant_id_patient_id_idx" ON "hms"."tasks"("tenant_id", "patient_id");
CREATE INDEX "feedback_tenant_id_patient_id_idx" ON "hms"."feedback"("tenant_id", "patient_id");
CREATE INDEX "documents_tenant_id_appointment_id_idx" ON "hms"."documents"("tenant_id", "appointment_id");
CREATE INDEX "documents_tenant_id_created_at_idx" ON "hms"."documents"("tenant_id", "created_at");
CREATE INDEX "stock_batches_tenant_id_medicine_id_idx" ON "hms"."stock_batches"("tenant_id", "medicine_id");
CREATE INDEX "stock_movements_tenant_id_medicine_id_created_at_idx" ON "hms"."stock_movements"("tenant_id", "medicine_id", "created_at");
CREATE INDEX "stock_movements_tenant_id_batch_id_idx" ON "hms"."stock_movements"("tenant_id", "batch_id");
CREATE INDEX "dispense_lines_tenant_id_medicine_id_idx" ON "hms"."dispense_lines"("tenant_id", "medicine_id");
CREATE INDEX "consultations_tenant_id_completed_at_idx" ON "hms"."consultations"("tenant_id", "completed_at");
CREATE INDEX "consultations_tenant_id_follow_up_on_idx" ON "hms"."consultations"("tenant_id", "follow_up_on");
-- The newest patients first is the screen every desk opens.
CREATE INDEX "patients_tenant_id_created_at_idx" ON "hms"."patients"("tenant_id", "created_at");
-- A list of fifty rows fetches what belongs to them in one query that names the hospital fifty times over. PostgreSQL then takes an index that begins with
-- the hospital for fifty times fifty lookups, and reads everything the hospital has instead. An index on the parent alone is what it does use.
CREATE INDEX "invoices_appointment_id_idx" ON "hms"."invoices"("appointment_id");
CREATE INDEX "consultations_appointment_id_idx" ON "hms"."consultations"("appointment_id");
CREATE INDEX "lab_order_items_order_id_idx" ON "hms"."lab_order_items"("order_id");
CREATE INDEX "invoice_lines_invoice_id_idx" ON "hms"."invoice_lines"("invoice_id");
CREATE INDEX "payments_invoice_id_idx" ON "hms"."payments"("invoice_id");
CREATE INDEX "advance_allocations_invoice_id_idx" ON "hms"."advance_allocations"("invoice_id");
CREATE INDEX "refunds_invoice_id_idx" ON "hms"."refunds"("invoice_id");
CREATE INDEX "credit_notes_invoice_id_idx" ON "hms"."credit_notes"("invoice_id");
CREATE INDEX "dispense_lines_dispense_id_idx" ON "hms"."dispense_lines"("dispense_id");
CREATE INDEX "dispenses_consultation_id_idx" ON "hms"."dispenses"("consultation_id");
CREATE INDEX "dispenses_invoice_id_idx" ON "hms"."dispenses"("invoice_id");
CREATE INDEX "prescription_items_consultation_id_idx" ON "hms"."prescription_items"("consultation_id");
CREATE INDEX "lab_orders_consultation_id_idx" ON "hms"."lab_orders"("consultation_id");
CREATE INDEX "lab_result_alerts_order_id_idx" ON "hms"."lab_result_alerts"("order_id");
CREATE INDEX "lab_result_revisions_order_id_idx" ON "hms"."lab_result_revisions"("order_id");
CREATE INDEX "admission_charges_admission_id_idx" ON "hms"."admission_charges"("admission_id");
CREATE INDEX "bed_stays_admission_id_idx" ON "hms"."bed_stays"("admission_id");
CREATE INDEX "patients_merged_into_id_idx" ON "hms"."patients"("merged_into_id");
CREATE INDEX "tele_sessions_appointment_id_idx" ON "hms"."tele_sessions"("appointment_id");
-- The status sits in the index so that counting reads the index alone. It cannot narrow the search by itself: comparing a status is one more thing
-- PostgreSQL will not do before the hospital has been checked.
CREATE INDEX "lab_orders_tenant_id_branch_id_created_at_status_idx" ON "hms"."lab_orders"("tenant_id", "branch_id", "created_at", "status");
-- What is still open is a small part of what there is, and is what the desks ask for all day.
CREATE INDEX "lab_orders_open_idx" ON "hms"."lab_orders"("tenant_id", "branch_id", "created_at") INCLUDE ("status") WHERE "status" IN ('ORDERED', 'COLLECTED', 'RESULTED');
CREATE INDEX "invoices_open_idx" ON "hms"."invoices"("tenant_id", "branch_id", "created_at") INCLUDE ("total_paise", "paid_paise") WHERE "status" IN ('UNPAID', 'PARTIAL');

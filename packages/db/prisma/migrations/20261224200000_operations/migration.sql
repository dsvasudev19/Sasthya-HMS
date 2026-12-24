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

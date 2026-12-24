-- The waiting-room screen gets its own way in, and a visit remembers when the patient arrived and when they were called.

-- ═════════ When a patient arrived and was called ═════════
-- Empty on visits from before this change: nobody noted the time, and guessing it would show a wrong waiting time.
ALTER TABLE "hms"."appointments" ADD COLUMN "checked_in_at" TIMESTAMPTZ(3), ADD COLUMN "called_at" TIMESTAMPTZ(3);

-- Set here and not in the application, because a visit is checked in and called from many places (the desk, the scanner, the phone, the doctor's note, a video
-- visit) and none of them may forget it. Calling the patient again moves called_at forward; the application does that by writing the column itself.
CREATE FUNCTION "hms"."stamp_visit"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE was TEXT := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status::text END;
BEGIN
  -- A patient who was checked in before the time was kept stays without one.
  IF NEW.status IN ('CHECKED_IN', 'IN_PROGRESS') AND NEW.checked_in_at IS NULL AND was IS DISTINCT FROM 'CHECKED_IN' AND was IS DISTINCT FROM 'IN_PROGRESS' THEN NEW.checked_in_at := now(); END IF;
  IF NEW.status = 'IN_PROGRESS' AND NEW.called_at IS NULL AND was IS DISTINCT FROM 'IN_PROGRESS' THEN NEW.called_at := now(); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "stamp_visit" BEFORE INSERT OR UPDATE OF "status" ON "hms"."appointments" FOR EACH ROW EXECUTE FUNCTION "hms"."stamp_visit"();

-- ═════════ Screens in the waiting room ═════════
-- A screen is opened with a link that an administrator makes. The link shows token numbers and nothing else of the hospital, needs no staff sign-in, and
-- can be ended at any time. Only a hash of its secret is kept.
CREATE TABLE "hms"."waiting_displays" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    -- Only these doctors' patients are shown. Empty: everyone's.
    "doctor_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "language" TEXT NOT NULL DEFAULT 'BOTH',
    "token_hash" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,

    CONSTRAINT "waiting_displays_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "waiting_displays_language_chk" CHECK ("language" IN ('EN', 'HI', 'BOTH')),
    CONSTRAINT "waiting_displays_ended_chk" CHECK (("ended_at" IS NULL) = ("ended_by" IS NULL))
);
CREATE UNIQUE INDEX "waiting_displays_tenant_id_id_key" ON "hms"."waiting_displays"("tenant_id", "id");
CREATE UNIQUE INDEX "waiting_displays_tenant_id_token_hash_key" ON "hms"."waiting_displays"("tenant_id", "token_hash");
ALTER TABLE "hms"."waiting_displays" ADD CONSTRAINT "waiting_displays_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."waiting_displays" ADD CONSTRAINT "waiting_displays_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "hms"."waiting_displays" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."waiting_displays" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "hms"."waiting_displays" USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id());
-- A screen's link is ended, never deleted or given a new secret, so who made it and until when it worked stays on record.
REVOKE ALL ON "hms"."waiting_displays" FROM "hms_app";
GRANT SELECT, INSERT ON "hms"."waiting_displays" TO "hms_app";
GRANT UPDATE ("name", "doctor_ids", "language", "last_seen_at", "ended_at", "ended_by") ON "hms"."waiting_displays" TO "hms_app";

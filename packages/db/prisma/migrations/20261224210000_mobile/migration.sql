-- The phone apps: work saved without a connection and sent once, families on one sign-in, and what patients ask the hospital from the app.

-- ═════════ Entries sent from a phone ═════════
-- A nurse's phone keeps an entry until the hospital's network is back, and may send it more than once if the answer is lost on the way. Each entry
-- carries an id the phone made. The first one with that id does the work; the same one again gets the same answer.
CREATE TABLE "hms"."device_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    -- What was sent, as a hash, so an id reused for something else is refused.
    "fingerprint" TEXT NOT NULL,
    "result_id" UUID NOT NULL,
    -- When the person entered it on the phone, if that was earlier than when it arrived.
    "recorded_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "device_entries_tenant_id_id_key" ON "hms"."device_entries"("tenant_id", "id");
CREATE UNIQUE INDEX "device_entries_tenant_id_client_id_key" ON "hms"."device_entries"("tenant_id", "client_id");

-- When the reading or note was made at the bedside, if it reached the server later. Empty: it was entered as it happened.
ALTER TABLE "hms"."admission_notes" ADD COLUMN "recorded_at" TIMESTAMPTZ(3);
-- When the visit's vitals were taken and by whom, so an older reading that arrives late never replaces a newer one without someone deciding so.
ALTER TABLE "hms"."consultations" ADD COLUMN "vitals_at" TIMESTAMPTZ(3), ADD COLUMN "vitals_by" UUID;

-- ═════════ Families ═════════
-- Whose records, besides their own, someone signed in to the patient app may open at this hospital. Made because the patient's phone number at the
-- hospital is the one the person proved is theirs, because the hospital confirmed it, or because the person registered a new family member.
CREATE TABLE "hms"."family_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "relation" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "confirmed_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,
    "ended_reason" TEXT,

    CONSTRAINT "family_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "family_links_relation_chk" CHECK ("relation" IN ('SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER')),
    CONSTRAINT "family_links_via_chk" CHECK ("via" IN ('PHONE', 'HOSPITAL', 'REGISTERED')),
    CONSTRAINT "family_links_confirmed_chk" CHECK (("via" = 'HOSPITAL') = ("confirmed_by" IS NOT NULL)),
    CONSTRAINT "family_links_ended_chk" CHECK (("ended_at" IS NULL) = ("ended_reason" IS NULL))
);
CREATE UNIQUE INDEX "family_links_tenant_id_id_key" ON "hms"."family_links"("tenant_id", "id");
CREATE INDEX "family_links_tenant_id_identity_id_idx" ON "hms"."family_links"("tenant_id", "identity_id");
CREATE INDEX "family_links_tenant_id_patient_id_idx" ON "hms"."family_links"("tenant_id", "patient_id");
ALTER TABLE "hms"."family_links" ADD CONSTRAINT "family_links_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════ What patients ask for ═════════
-- Adding a family member who is registered under another number, a copy of the records, a correction, or closing the app account. A person at the
-- hospital decides; what was asked and what was answered is kept.
CREATE TABLE "hms"."patient_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    -- The person asking, as this hospital knows them.
    "patient_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "relation" TEXT,
    "member_name" TEXT,
    "member_patient_no" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "answer" TEXT,
    -- For a family member: the record the hospital confirmed.
    "linked_patient_id" UUID,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "patient_requests_kind_chk" CHECK ("kind" IN ('FAMILY_LINK', 'DATA_COPY', 'CORRECTION', 'CLOSE_ACCOUNT')),
    CONSTRAINT "patient_requests_status_chk" CHECK ("status" IN ('OPEN', 'DONE', 'REFUSED', 'WITHDRAWN')),
    CONSTRAINT "patient_requests_family_chk" CHECK ("kind" <> 'FAMILY_LINK' OR ("relation" IS NOT NULL AND "member_name" IS NOT NULL)),
    CONSTRAINT "patient_requests_decided_chk" CHECK (("status" IN ('DONE', 'REFUSED')) = ("decided_by" IS NOT NULL))
);
CREATE UNIQUE INDEX "patient_requests_tenant_id_id_key" ON "hms"."patient_requests"("tenant_id", "id");
CREATE INDEX "patient_requests_tenant_id_status_created_at_idx" ON "hms"."patient_requests"("tenant_id", "status", "created_at");
CREATE INDEX "patient_requests_tenant_id_identity_id_idx" ON "hms"."patient_requests"("tenant_id", "identity_id");
ALTER TABLE "hms"."patient_requests" ADD CONSTRAINT "patient_requests_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."patient_requests" ADD CONSTRAINT "patient_requests_tenant_id_linked_patient_id_fkey" FOREIGN KEY ("tenant_id", "linked_patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Someone who closed their app account at their last hospital: the row stays, because entries they made point to it, but nothing in it says who it was.
ALTER TABLE "platform"."identities" ADD COLUMN "closed_at" TIMESTAMPTZ(3);
ALTER TABLE "platform"."identities" DROP CONSTRAINT IF EXISTS "identities_contact_chk";
ALTER TABLE "platform"."identities" ADD CONSTRAINT "identities_contact_chk" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL OR "closed_at" IS NOT NULL) NOT VALID;

-- Sent by the patient from the app, not by the hospital's staff.
ALTER TABLE "hms"."documents" ADD COLUMN "from_patient" BOOLEAN NOT NULL DEFAULT false;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['device_entries', 'family_links', 'patient_requests'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- Access can be ended and a request answered; who was given access to whom, and what was asked, stays as it was.
GRANT UPDATE ("ended_at", "ended_by", "ended_reason") ON "hms"."family_links" TO "hms_app";
GRANT UPDATE ("status", "answer", "linked_patient_id", "decided_by", "decided_at") ON "hms"."patient_requests" TO "hms_app";

-- Records that were joined with another one take nothing new, here as everywhere else (hms.move_patient_rows moves these rows by itself).
CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON "hms"."family_links" FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient('patient_id');
CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON "hms"."patient_requests" FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient('patient_id');

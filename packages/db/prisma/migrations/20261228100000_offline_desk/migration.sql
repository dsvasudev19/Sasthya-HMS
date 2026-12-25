-- Working through an internet cut. docs/OFFLINE.md says how the parts fit together.

-- A computer that somebody with the right keeps ready. It has a key of its own, which can hand in sealed records and nothing else. Only a hash of it is kept.
CREATE TABLE "hms"."offline_computers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    -- The middle of its provisional numbers: OFF-01-0001. Never given to another computer.
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_contact_at" TIMESTAMPTZ(3),
    -- How many records it said it still had to send when it was last in touch.
    "waiting" INTEGER NOT NULL DEFAULT 0,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" UUID,

    CONSTRAINT "offline_computers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "offline_computers_tenant_id_code_key" ON "hms"."offline_computers"("tenant_id", "code");
CREATE UNIQUE INDEX "offline_computers_tenant_id_key_hash_key" ON "hms"."offline_computers"("tenant_id", "key_hash");

-- One person on one computer, with the key that seals what is stored there for them. The key stays after they have gone, so that records they left can be opened.
CREATE TABLE "hms"."offline_people" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "computer_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "sealed_key" TEXT NOT NULL,
    -- The sign-in that last filled the store. When that sign-in is ended by somebody, the store goes at the next contact.
    "session_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_filled_at" TIMESTAMPTZ(3),

    CONSTRAINT "offline_people_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "offline_people_tenant_id_computer_id_identity_id_key" ON "hms"."offline_people"("tenant_id", "computer_id", "identity_id");

-- Everything entered in a cut, as it was entered, and what became of it. Written in the same transaction as the visit, the readings or the sale it made.
CREATE TABLE "hms"."offline_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    -- The id the computer gave it when the person pressed Save. It takes effect once.
    "client_id" UUID NOT NULL,
    "computer_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "local_no" TEXT NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" JSONB NOT NULL,
    "fingerprint" TEXT NOT NULL,
    -- DONE; LOOK: done, and somebody has to look at something; HELD: nothing was made yet, somebody has to decide; DISMISSED: somebody decided to make nothing of it.
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "message" TEXT,
    "detail" JSONB,
    -- What has been decided about it so far.
    "choices" JSONB,
    "patient_id" UUID,
    "appointment_id" UUID,
    "invoice_id" UUID,
    "dispense_id" UUID,
    "settled_by" UUID,
    "settled_at" TIMESTAMPTZ(3),
    "settled_note" TEXT,

    CONSTRAINT "offline_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "offline_entries_kind_chk" CHECK ("kind" IN ('ARRIVAL', 'VITALS', 'SALE')),
    CONSTRAINT "offline_entries_status_chk" CHECK ("status" IN ('DONE', 'LOOK', 'HELD', 'DISMISSED')),
    CONSTRAINT "offline_entries_reason_chk" CHECK ("status" NOT IN ('LOOK', 'HELD') OR "reason" IS NOT NULL),
    CONSTRAINT "offline_entries_dismissed_chk" CHECK ("status" <> 'DISMISSED' OR ("settled_by" IS NOT NULL AND "settled_note" IS NOT NULL))
);
CREATE UNIQUE INDEX "offline_entries_tenant_id_client_id_key" ON "hms"."offline_entries"("tenant_id", "client_id");
CREATE INDEX "offline_entries_tenant_id_branch_id_status_idx" ON "hms"."offline_entries"("tenant_id", "branch_id", "status");
CREATE INDEX "offline_entries_tenant_id_local_no_idx" ON "hms"."offline_entries"("tenant_id", "local_no");
CREATE INDEX "offline_entries_tenant_id_patient_id_idx" ON "hms"."offline_entries"("tenant_id", "patient_id");

-- The number on the provisional paper, and when it really happened. Empty on everything made in the ordinary way.
ALTER TABLE "hms"."invoices" ADD COLUMN "provisional_no" TEXT, ADD COLUMN "occurred_at" TIMESTAMPTZ(3);
ALTER TABLE "hms"."appointments" ADD COLUMN "provisional_no" TEXT;
CREATE INDEX "invoices_tenant_id_provisional_no_idx" ON "hms"."invoices"("tenant_id", "provisional_no");
CREATE INDEX "appointments_tenant_id_provisional_no_idx" ON "hms"."appointments"("tenant_id", "provisional_no");

-- ═════════ Links, tenant isolation, and what may still change ═════════
DO $$
DECLARE r record; t TEXT; tables TEXT[] := ARRAY['offline_computers', 'offline_people', 'offline_entries'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('CREATE UNIQUE INDEX %I ON hms.%I(tenant_id, id)', t || '_tenant_id_id_key', t);
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('offline_computers', 'branch_id', 'branches'), ('offline_people', 'computer_id', 'offline_computers'), ('offline_entries', 'computer_id', 'offline_computers'), ('offline_entries', 'branch_id', 'branches'),
    ('offline_entries', 'patient_id', 'patients'), ('offline_entries', 'appointment_id', 'appointments'), ('offline_entries', 'invoice_id', 'invoices'), ('offline_entries', 'dispense_id', 'dispenses')) AS v(tbl, col, target)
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
GRANT UPDATE ("label", "last_contact_at", "waiting", "ended_at", "ended_by") ON "hms"."offline_computers" TO "hms_app";
GRANT UPDATE ("session_id", "last_filled_at") ON "hms"."offline_people" TO "hms_app";
-- What was entered never changes; only what became of it does.
GRANT UPDATE ("status", "reason", "message", "detail", "choices", "patient_id", "appointment_id", "invoice_id", "dispense_id", "settled_by", "settled_at", "settled_note") ON "hms"."offline_entries" TO "hms_app";

-- WhatsApp agreement of patients, links to papers sent to a phone, the owner's evening summary, and what has gone to the accountant.

-- The number the patient agreed to be written to on WhatsApp. When the mobile number changes, the two differ and the agreement no longer holds.
ALTER TABLE "hms"."patients" ADD COLUMN "whatsapp_phone" TEXT;

CREATE TABLE "hms"."whatsapp_consents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "given" BOOLEAN NOT NULL,
    "how" TEXT NOT NULL,
    "note" TEXT,
    "recorded_by" UUID,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_consents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "whatsapp_consents_how" CHECK ("how" IN ('COUNTER', 'PHONE', 'FORM', 'REPLY')),
    CONSTRAINT "whatsapp_consents_who" CHECK ("recorded_by" IS NOT NULL OR ("how" = 'REPLY' AND NOT "given"))
);
CREATE UNIQUE INDEX "whatsapp_consents_tenant_id_id_key" ON "hms"."whatsapp_consents"("tenant_id", "id");
CREATE INDEX "whatsapp_consents_tenant_id_patient_id_recorded_at_idx" ON "hms"."whatsapp_consents"("tenant_id", "patient_id", "recorded_at");

-- A bill, a prescription or a report sent to the patient's phone. Only a hash of the link's secret is kept here.
CREATE TABLE "hms"."document_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "message_id" UUID,
    "kind" TEXT NOT NULL,
    "record_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "opened" INTEGER NOT NULL DEFAULT 0,
    "opened_at" TIMESTAMPTZ(3),

    CONSTRAINT "document_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_links_kind" CHECK ("kind" IN ('BILL', 'RX', 'LAB'))
);
CREATE UNIQUE INDEX "document_links_tenant_id_id_key" ON "hms"."document_links"("tenant_id", "id");
CREATE UNIQUE INDEX "document_links_tenant_id_token_hash_key" ON "hms"."document_links"("tenant_id", "token_hash");
CREATE INDEX "document_links_tenant_id_patient_id_idx" ON "hms"."document_links"("tenant_id", "patient_id");
CREATE INDEX "document_links_tenant_id_message_id_idx" ON "hms"."document_links"("tenant_id", "message_id");

-- Staff who asked for the evening summary, with the number or address they confirmed by a code.
CREATE TABLE "hms"."summary_subscribers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "summary_subscribers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "summary_subscribers_channel" CHECK ("channel" IN ('SMS', 'WHATSAPP', 'EMAIL'))
);
CREATE UNIQUE INDEX "summary_subscribers_tenant_id_id_key" ON "hms"."summary_subscribers"("tenant_id", "id");
CREATE UNIQUE INDEX "summary_subscribers_tenant_id_identity_id_key" ON "hms"."summary_subscribers"("tenant_id", "identity_id");

-- One row for each person and day: whoever writes it first sends it, so several workers never send it twice.
CREATE TABLE "hms"."summary_sends" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "summary_sends_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "summary_sends_status" CHECK ("status" IN ('QUEUED', 'SENDING', 'SENT', 'FAILED'))
);
CREATE UNIQUE INDEX "summary_sends_tenant_id_id_key" ON "hms"."summary_sends"("tenant_id", "id");
CREATE UNIQUE INDEX "summary_sends_tenant_id_date_identity_id_key" ON "hms"."summary_sends"("tenant_id", "date", "identity_id");

-- Every file made for the accounting software.
CREATE TABLE "hms"."accounting_exports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "format" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "with_names" BOOLEAN NOT NULL DEFAULT false,
    "vouchers" INTEGER NOT NULL,
    "total_paise" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_exports_dates" CHECK ("from_date" <= "to_date"),
    CONSTRAINT "accounting_exports_format" CHECK ("format" IN ('TALLY', 'CSV')),
    CONSTRAINT "accounting_exports_detail" CHECK ("detail" IN ('DAY', 'BILL'))
);
CREATE UNIQUE INDEX "accounting_exports_tenant_id_id_key" ON "hms"."accounting_exports"("tenant_id", "id");
CREATE INDEX "accounting_exports_tenant_id_to_date_idx" ON "hms"."accounting_exports"("tenant_id", "to_date");

-- How much of the open bills insurers and companies have taken on, as it changed day by day. Claims and company bills only keep the figure of today;
-- the books need to know on which day it moved.
CREATE TABLE "hms"."payer_share_moves" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "date" DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata'::text))::date,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payer_share_moves_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payer_share_moves_source" CHECK ("source" IN ('CLAIM', 'COMPANY'))
);
CREATE UNIQUE INDEX "payer_share_moves_tenant_id_id_key" ON "hms"."payer_share_moves"("tenant_id", "id");
CREATE INDEX "payer_share_moves_tenant_id_date_idx" ON "hms"."payer_share_moves"("tenant_id", "date");
CREATE INDEX "payer_share_moves_tenant_id_invoice_id_idx" ON "hms"."payer_share_moves"("tenant_id", "invoice_id");

ALTER TABLE "hms"."whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."document_links" ADD CONSTRAINT "document_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."document_links" ADD CONSTRAINT "document_links_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."summary_subscribers" ADD CONSTRAINT "summary_subscribers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."summary_sends" ADD CONSTRAINT "summary_sends_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."accounting_exports" ADD CONSTRAINT "accounting_exports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."payer_share_moves" ADD CONSTRAINT "payer_share_moves_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."payer_share_moves" ADD CONSTRAINT "payer_share_moves_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."payer_share_moves" ADD CONSTRAINT "payer_share_moves_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "hms"."invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- What a payer has taken on: all it paid or deducted so far, and what it still owes. Amounts written off go back to the bill itself.
CREATE FUNCTION "hms"."payer_part"("c" "hms"."claims") RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN c.pay_to <> 'HOSPITAL' OR c.invoice_id IS NULL THEN 0 ELSE c.settled_paise + c.tds_paise + CASE WHEN c.status = 'APPROVED' THEN greatest(0, c.approved_paise - c.settled_paise - c.tds_paise) ELSE 0 END END $$;
CREATE FUNCTION "hms"."payer_part"("c" "hms"."company_charges") RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN c.status = 'OPEN' THEN c.share_paise - c.written_off_paise ELSE c.received_paise END $$;

CREATE FUNCTION "hms"."note_payer_share"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d integer := hms.payer_part(NEW);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.invoice_id IS NOT NULL AND OLD.invoice_id IS DISTINCT FROM NEW.invoice_id AND hms.payer_part(OLD) <> 0 THEN
      INSERT INTO hms.payer_share_moves (tenant_id, branch_id, invoice_id, source, amount_paise) VALUES (OLD.tenant_id, OLD.branch_id, OLD.invoice_id, TG_ARGV[0], -hms.payer_part(OLD));
    ELSE d := d - hms.payer_part(OLD); END IF;
  END IF;
  IF d <> 0 THEN INSERT INTO hms.payer_share_moves (tenant_id, branch_id, invoice_id, source, amount_paise) VALUES (NEW.tenant_id, NEW.branch_id, coalesce(NEW.invoice_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.invoice_id END), TG_ARGV[0], d); END IF;
  RETURN NULL;
END $$;

-- Where it stands today, on the day each of them was made. (The owner role is subject to RLS too, hence NO FORCE.)
ALTER TABLE "hms"."claims" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."company_charges" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "hms"."payer_share_moves" ("tenant_id", "branch_id", "invoice_id", "source", "amount_paise", "date")
  SELECT c.tenant_id, c.branch_id, c.invoice_id, 'CLAIM', hms.payer_part(c), (c.created_at AT TIME ZONE 'Asia/Kolkata')::date FROM "hms"."claims" c WHERE hms.payer_part(c) <> 0;
INSERT INTO "hms"."payer_share_moves" ("tenant_id", "branch_id", "invoice_id", "source", "amount_paise", "date")
  SELECT c.tenant_id, c.branch_id, c.invoice_id, 'COMPANY', hms.payer_part(c), (c.created_at AT TIME ZONE 'Asia/Kolkata')::date FROM "hms"."company_charges" c WHERE hms.payer_part(c) <> 0;
ALTER TABLE "hms"."claims" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."company_charges" FORCE ROW LEVEL SECURITY;

CREATE TRIGGER "note_payer_share" AFTER INSERT OR UPDATE ON "hms"."claims" FOR EACH ROW EXECUTE FUNCTION "hms"."note_payer_share"('CLAIM');
CREATE TRIGGER "note_payer_share" AFTER INSERT OR UPDATE ON "hms"."company_charges" FOR EACH ROW EXECUTE FUNCTION "hms"."note_payer_share"('COMPANY');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_consents', 'document_links', 'summary_subscribers', 'summary_sends', 'accounting_exports', 'payer_share_moves'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- The rest of each is history: an agreement, an export or a day's movement is never changed. Joining two patient records moves the consents (move_patient_rows).
GRANT UPDATE ON "hms"."document_links", "hms"."summary_subscribers", "hms"."summary_sends" TO hms_app;
GRANT DELETE ON "hms"."summary_subscribers" TO hms_app;

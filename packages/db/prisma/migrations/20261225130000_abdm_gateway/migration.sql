-- ═════════ Which environment confirmed an ABHA, and with which transaction ═════════
-- Nothing on this system has ever had an answer from the gateway, so no row may already claim one. (The owner role is subject to RLS too, hence NO FORCE.)
ALTER TABLE "hms"."patients" ADD COLUMN "abha_verified_at" TIMESTAMPTZ(3),
ADD COLUMN "abha_verified_via" TEXT,
ADD COLUMN "abha_verification_ref" TEXT,
ADD COLUMN "abha_sharing_agreed_at" TIMESTAMPTZ(3),
ADD COLUMN "abha_sharing_agreed_by" UUID;
ALTER TABLE "hms"."patients" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."patients" SET "abha_status" = 'UNVERIFIED' WHERE "abha_status" = 'VERIFIED';
ALTER TABLE "hms"."patients" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."patients" DROP CONSTRAINT "patients_abha_status_chk";
-- UNVERIFIED: typed or scanned here. VERIFIED: confirmed by the national gateway. SANDBOX: by its test environment. TEST: by the stand-in used in development.
ALTER TABLE "hms"."patients" ADD CONSTRAINT "patients_abha_status_chk" CHECK (
  ("abha_number" IS NULL AND "abha_address" IS NULL AND "abha_status" IS NULL AND "abha_captured_by" IS NULL AND "abha_captured_at" IS NULL
    AND "abha_verified_at" IS NULL AND "abha_verified_via" IS NULL AND "abha_verification_ref" IS NULL AND "abha_sharing_agreed_at" IS NULL AND "abha_sharing_agreed_by" IS NULL)
  OR (("abha_number" IS NOT NULL OR "abha_address" IS NOT NULL) AND "abha_status" IS NOT NULL AND (
    ("abha_status" = 'UNVERIFIED' AND "abha_verified_at" IS NULL AND "abha_verified_via" IS NULL AND "abha_verification_ref" IS NULL AND "abha_sharing_agreed_at" IS NULL)
    OR ("abha_status" IN ('VERIFIED', 'SANDBOX', 'TEST') AND "abha_verified_at" IS NOT NULL AND "abha_verified_via" IS NOT NULL AND "abha_verification_ref" IS NOT NULL)
  ))
);
-- Consents and records arrive under an ABHA address, so a confirmed one may belong to one patient only.
CREATE UNIQUE INDEX "patients_tenant_abha_address_confirmed_key" ON "hms"."patients"("tenant_id", "abha_address") WHERE "abha_address" IS NOT NULL AND "abha_status" <> 'UNVERIFIED';

-- ═════════ What really happened on the connection ═════════
ALTER TABLE "hms"."abdm_facility_configs" ADD COLUMN "last_ok_at" TIMESTAMPTZ(3),
ADD COLUMN "last_ok_call" TEXT,
ADD COLUMN "last_error_at" TIMESTAMPTZ(3),
ADD COLUMN "last_error_call" TEXT,
ADD COLUMN "last_error_text" TEXT,
ADD COLUMN "clock_offset_ms" INTEGER,
ADD COLUMN "callback_url" TEXT,
ADD COLUMN "callback_set_at" TIMESTAMPTZ(3),
ADD COLUMN "facility_roles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "facility_checked_at" TIMESTAMPTZ(3),
ADD COLUMN "live_by" UUID,
ADD COLUMN "live_at" TIMESTAMPTZ(3);
-- Without a connection nothing can be live. A hospital switches itself on again once its own credentials have worked.
ALTER TABLE "hms"."abdm_facility_configs" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."abdm_facility_configs" SET "active" = false WHERE "active";
ALTER TABLE "hms"."abdm_facility_configs" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."abdm_facility_configs" ADD CONSTRAINT "abdm_facility_configs_live_chk" CHECK (NOT "active" OR ("last_ok_at" IS NOT NULL AND "live_by" IS NOT NULL AND "live_at" IS NOT NULL AND "client_id" IS NOT NULL AND "client_secret_enc" IS NOT NULL));

-- ═════════ Care contexts: one signed document each ═════════
ALTER TABLE "hms"."abdm_care_contexts" ADD COLUMN "hi_type" TEXT,
ADD COLUMN "source_id" UUID,
ADD COLUMN "record_date" DATE,
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'WAITING',
ADD COLUMN "link_request_id" UUID,
ADD COLUMN "link_error" TEXT,
ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "next_try_at" TIMESTAMPTZ(3),
ADD COLUMN "linked_via" TEXT,
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "told_version" INTEGER;
-- No visit was ever linked: nothing here could reach the gateway.
ALTER TABLE "hms"."abdm_care_contexts" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."abdm_care_contexts" SET "linked_at" = NULL WHERE "linked_at" IS NOT NULL;
ALTER TABLE "hms"."abdm_care_contexts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."abdm_care_contexts" ADD CONSTRAINT "abdm_care_contexts_status_chk" CHECK ("status" IN ('WAITING', 'SENT', 'LINKED', 'FAILED')),
ADD CONSTRAINT "abdm_care_contexts_linked_chk" CHECK (("status" = 'LINKED') = ("linked_at" IS NOT NULL)),
ADD CONSTRAINT "abdm_care_contexts_via_chk" CHECK ("linked_via" IS NULL OR "linked_via" IN ('HOSPITAL', 'PATIENT'));
CREATE INDEX "abdm_care_contexts_tenant_id_status_next_try_at_idx" ON "hms"."abdm_care_contexts"("tenant_id", "status", "next_try_at");

-- ═════════ Consents: given for this hospital's records (HIP) or to this hospital (HIU) ═════════
ALTER TABLE "hms"."abdm_consent_artifacts" ALTER COLUMN "status" DROP DEFAULT, ALTER COLUMN "purpose" DROP DEFAULT, ALTER COLUMN "hi_types" DROP DEFAULT,
ADD COLUMN "role" TEXT NOT NULL DEFAULT 'HIP',
ADD COLUMN "abha_address" TEXT,
ADD COLUMN "purpose_text" TEXT,
ADD COLUMN "hip_id" TEXT,
ADD COLUMN "hip_name" TEXT,
ADD COLUMN "hiu_id" TEXT,
ADD COLUMN "hiu_name" TEXT,
ADD COLUMN "requester_name" TEXT,
ADD COLUMN "care_contexts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "artefact" TEXT,
ADD COLUMN "signature" TEXT,
ADD COLUMN "signature_state" TEXT NOT NULL DEFAULT 'NOT_CHECKED',
ADD COLUMN "ended_at" TIMESTAMPTZ(3),
ADD COLUMN "consent_request_id" UUID;
ALTER TABLE "hms"."abdm_consent_artifacts" ALTER COLUMN "role" DROP DEFAULT;
DROP INDEX "hms"."abdm_consent_artifacts_tenant_id_consent_id_key";
CREATE UNIQUE INDEX "abdm_consent_artifacts_tenant_id_role_consent_id_key" ON "hms"."abdm_consent_artifacts"("tenant_id", "role", "consent_id");
ALTER TABLE "hms"."abdm_consent_artifacts" ADD CONSTRAINT "abdm_consent_artifacts_role_chk" CHECK ("role" IN ('HIP', 'HIU')),
ADD CONSTRAINT "abdm_consent_artifacts_status_chk" CHECK ("status" IN ('REQUESTED', 'GRANTED', 'DENIED', 'REVOKED', 'EXPIRED')),
ADD CONSTRAINT "abdm_consent_artifacts_signature_chk" CHECK ("signature_state" IN ('VALID', 'NOT_CHECKED'));

-- ═════════ Requests sent to the gateway, waiting for its answer. Numbers and states only, never whom they were about ═════════
CREATE TABLE "hms"."abdm_exchanges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "ref_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "error_code" TEXT,
    "error_text" TEXT,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMPTZ(3),

    CONSTRAINT "abdm_exchanges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abdm_exchanges_status_chk" CHECK ("status" IN ('SENT', 'ANSWERED', 'FAILED', 'NO_ANSWER'))
);
CREATE UNIQUE INDEX "abdm_exchanges_tenant_id_request_id_key" ON "hms"."abdm_exchanges"("tenant_id", "request_id");
CREATE INDEX "abdm_exchanges_tenant_id_status_sent_at_idx" ON "hms"."abdm_exchanges"("tenant_id", "status", "sent_at");

-- A token that lets this hospital link one patient's visits. Sealed: it stands for the patient's agreement.
CREATE TABLE "hms"."abdm_link_tokens" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "abha_address" TEXT NOT NULL,
    "token_enc" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "request_id" UUID,
    "requested_at" TIMESTAMPTZ(3),
    "blocked_until" TIMESTAMPTZ(3),
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_link_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "abdm_link_tokens_tenant_id_patient_id_abha_address_key" ON "hms"."abdm_link_tokens"("tenant_id", "patient_id", "abha_address");

-- A patient linking their visits from their own health app: found, then confirmed with a code sent to the mobile number on file.
CREATE TABLE "hms"."abdm_link_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "link_ref" UUID,
    "abha_address" TEXT,
    "context_refs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "code_hash" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_link_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "abdm_link_sessions_tenant_id_transaction_id_key" ON "hms"."abdm_link_sessions"("tenant_id", "transaction_id");
CREATE UNIQUE INDEX "abdm_link_sessions_tenant_id_link_ref_key" ON "hms"."abdm_link_sessions"("tenant_id", "link_ref");

-- A doctor here asking a patient for records held elsewhere.
CREATE TABLE "hms"."abdm_consent_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "abha_address" TEXT NOT NULL,
    "gateway_request_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SENDING',
    "purpose" TEXT NOT NULL,
    "hi_types" TEXT[] NOT NULL,
    "date_from" TIMESTAMPTZ(3) NOT NULL,
    "date_to" TIMESTAMPTZ(3) NOT NULL,
    "erase_at" TIMESTAMPTZ(3) NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_consent_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abdm_consent_requests_status_chk" CHECK ("status" IN ('SENDING', 'REQUESTED', 'GRANTED', 'DENIED', 'REVOKED', 'EXPIRED', 'FAILED')),
    CONSTRAINT "abdm_consent_requests_dates_chk" CHECK ("date_from" <= "date_to")
);
CREATE UNIQUE INDEX "abdm_consent_requests_tenant_id_gateway_request_id_key" ON "hms"."abdm_consent_requests"("tenant_id", "gateway_request_id");
CREATE INDEX "abdm_consent_requests_tenant_id_patient_id_idx" ON "hms"."abdm_consent_requests"("tenant_id", "patient_id");

-- One transfer of records under a consent, in either direction. The private key is sealed and cleared when the transfer ends.
CREATE TABLE "hms"."abdm_transfers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "consent_artifact_id" UUID NOT NULL,
    "transaction_id" TEXT,
    "date_from" TIMESTAMPTZ(3) NOT NULL,
    "date_to" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "push_url" TEXT,
    "push_token_hash" TEXT,
    "peer_key" JSONB,
    "own_key_enc" TEXT,
    "pages_expected" INTEGER,
    "pages_done" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "results" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "deadline" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "abdm_transfers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abdm_transfers_role_chk" CHECK ("role" IN ('HIP', 'HIU')),
    CONSTRAINT "abdm_transfers_status_chk" CHECK ("status" IN ('WAITING', 'RUNNING', 'DONE', 'PARTLY', 'FAILED')),
    CONSTRAINT "abdm_transfers_key_chk" CHECK ("finished_at" IS NULL OR ("own_key_enc" IS NULL AND "peer_key" IS NULL AND "push_token_hash" IS NULL AND "push_url" IS NULL))
);
CREATE UNIQUE INDEX "abdm_transfers_tenant_id_role_transaction_id_key" ON "hms"."abdm_transfers"("tenant_id", "role", "transaction_id");
CREATE INDEX "abdm_transfers_tenant_id_status_deadline_idx" ON "hms"."abdm_transfers"("tenant_id", "status", "deadline");

-- Records received from other hospitals: never mixed with this hospital's own, sealed, and emptied when the consent ends. The row stays as evidence that it was held.
CREATE TABLE "hms"."abdm_external_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "consent_artifact_id" UUID NOT NULL,
    "source_id" TEXT NOT NULL,
    "source_name" TEXT,
    "care_context_ref" TEXT NOT NULL,
    "hi_type" TEXT,
    "title" TEXT,
    "record_date" TIMESTAMPTZ(3),
    "content_enc" TEXT,
    "digest" TEXT NOT NULL,
    "issues" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "erase_at" TIMESTAMPTZ(3) NOT NULL,
    "erased_at" TIMESTAMPTZ(3),
    "erased_why" TEXT,

    CONSTRAINT "abdm_external_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abdm_external_records_erased_chk" CHECK (("erased_at" IS NULL) = ("content_enc" IS NOT NULL) AND ("erased_at" IS NULL) = ("erased_why" IS NULL)),
    CONSTRAINT "abdm_external_records_why_chk" CHECK ("erased_why" IS NULL OR "erased_why" IN ('REVOKED', 'EXPIRED'))
);
CREATE UNIQUE INDEX "abdm_external_records_tenant_id_consent_artifact_id_digest_key" ON "hms"."abdm_external_records"("tenant_id", "consent_artifact_id", "digest");
CREATE INDEX "abdm_external_records_tenant_id_patient_id_received_at_idx" ON "hms"."abdm_external_records"("tenant_id", "patient_id", "received_at");
CREATE INDEX "abdm_external_records_tenant_id_erase_at_idx" ON "hms"."abdm_external_records"("tenant_id", "erase_at");

-- "Scan and share": a person scans the hospital's QR code and sends their profile to the desk. Sealed, and cleared once handled or a day old.
CREATE TABLE "hms"."abdm_profile_shares" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "token_no" INTEGER NOT NULL,
    "counter" TEXT,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "profile_enc" TEXT,
    "patient_id" UUID,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_profile_shares_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abdm_profile_shares_status_chk" CHECK ("status" IN ('WAITING', 'DONE', 'DISMISSED', 'EXPIRED')),
    CONSTRAINT "abdm_profile_shares_cleared_chk" CHECK (("status" = 'WAITING') = ("profile_enc" IS NOT NULL))
);
CREATE UNIQUE INDEX "abdm_profile_shares_tenant_id_request_id_key" ON "hms"."abdm_profile_shares"("tenant_id", "request_id");
CREATE INDEX "abdm_profile_shares_tenant_id_status_created_at_idx" ON "hms"."abdm_profile_shares"("tenant_id", "status", "created_at");

-- One ABHA being created or checked at the desk. An Aadhaar number or a one-time code is never written here or anywhere else.
CREATE TABLE "hms"."abdm_abha_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID,
    "staff_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "txn_id" TEXT,
    "consent_code" TEXT,
    "consent_version" TEXT,
    "consent_sha256" TEXT,
    "consent_at" TIMESTAMPTZ(3),
    "state_enc" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_abha_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abdm_abha_sessions_purpose_chk" CHECK ("purpose" IN ('CREATE', 'VERIFY')),
    CONSTRAINT "abdm_abha_sessions_consent_chk" CHECK ("purpose" <> 'CREATE' OR ("consent_code" IS NOT NULL AND "consent_version" IS NOT NULL AND "consent_sha256" IS NOT NULL AND "consent_at" IS NOT NULL)),
    CONSTRAINT "abdm_abha_sessions_cleared_chk" CHECK ("finished_at" IS NULL OR "state_enc" IS NULL)
);
CREATE INDEX "abdm_abha_sessions_tenant_id_expires_at_idx" ON "hms"."abdm_abha_sessions"("tenant_id", "expires_at");

-- ═════════ Keys, hospital isolation and rights for the new tables ═════════
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['abdm_exchanges', 'abdm_link_tokens', 'abdm_link_sessions', 'abdm_consent_requests', 'abdm_transfers', 'abdm_external_records', 'abdm_profile_shares', 'abdm_abha_sessions'] LOOP
    EXECUTE format('CREATE UNIQUE INDEX %I ON hms.%I (tenant_id, id)', t || '_tenant_id_id_key', t);
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants (id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON hms.%I TO hms_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['abdm_link_tokens', 'abdm_link_sessions', 'abdm_consent_requests', 'abdm_external_records', 'abdm_profile_shares', 'abdm_abha_sessions'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, patient_id) REFERENCES hms.patients (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_patient_id_fkey');
    EXECUTE format('CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON hms.%I FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient(''patient_id'')', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['abdm_transfers', 'abdm_external_records'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, consent_artifact_id) REFERENCES hms.abdm_consent_artifacts (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_consent_artifact_id_fkey');
  END LOOP;
END $$;
ALTER TABLE "hms"."abdm_consent_artifacts" ADD CONSTRAINT "abdm_consent_artifacts_tenant_id_consent_request_id_fkey" FOREIGN KEY ("tenant_id", "consent_request_id") REFERENCES "hms"."abdm_consent_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- What was agreed and what was received cannot be rewritten: only the state moves on.
REVOKE UPDATE, DELETE ON "hms"."abdm_consent_artifacts" FROM "hms_app";
GRANT UPDATE ("status", "ended_at", "patient_id") ON "hms"."abdm_consent_artifacts" TO "hms_app";
REVOKE UPDATE ON "hms"."abdm_external_records" FROM "hms_app";
GRANT UPDATE ("content_enc", "erased_at", "erased_why") ON "hms"."abdm_external_records" TO "hms_app";
REVOKE DELETE ON "hms"."abdm_care_contexts" FROM "hms_app";
-- A token is made for one patient and one address. When two records are joined it is dropped, and a new one is asked for.
GRANT DELETE ON "hms"."abdm_link_tokens" TO "hms_app";

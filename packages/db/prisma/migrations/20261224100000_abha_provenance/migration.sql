-- ═════════ Where a patient's ABHA came from ═════════
-- A number typed at the desk is a claim, not proof. VERIFIED is reserved for an answer from the national gateway, which no installation has yet.
ALTER TABLE "hms"."patients" ADD COLUMN "abha_status" TEXT,
ADD COLUMN "abha_captured_by" UUID,
ADD COLUMN "abha_captured_at" TIMESTAMPTZ(3);

-- Every ABHA already on file was typed in here or filled in by a demo screen: none was checked with the gateway.
-- Who captured it is filled in only where the audit trail says so; otherwise it stays unknown. (The owner role is subject to RLS too, hence NO FORCE.)
ALTER TABLE "hms"."patients" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."audit_logs" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."patients" SET "abha_status" = 'UNVERIFIED' WHERE "abha_number" IS NOT NULL OR "abha_address" IS NOT NULL;
UPDATE "hms"."patients" p SET "abha_captured_by" = l."actor_identity_id", "abha_captured_at" = l."created_at"
FROM (
  SELECT DISTINCT ON ("tenant_id", "entity_id") "tenant_id", "entity_id", "actor_identity_id", "created_at", "meta" ->> 'abhaNumber' AS "abha_number"
  FROM "hms"."audit_logs" WHERE "action" = 'abdm.abha_link' AND "entity" = 'patient'
  ORDER BY "tenant_id", "entity_id", "created_at" DESC
) l
WHERE l."tenant_id" = p."tenant_id" AND l."entity_id" = p."id"::text AND l."abha_number" = p."abha_number";
ALTER TABLE "hms"."audit_logs" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."patients" FORCE ROW LEVEL SECURITY;

-- An ABHA always carries a status, and a patient without one never does.
ALTER TABLE "hms"."patients" ADD CONSTRAINT "patients_abha_status_chk" CHECK (
  ("abha_number" IS NULL AND "abha_address" IS NULL AND "abha_status" IS NULL AND "abha_captured_by" IS NULL AND "abha_captured_at" IS NULL)
  OR (("abha_number" IS NOT NULL OR "abha_address" IS NOT NULL) AND "abha_status" IS NOT NULL AND "abha_status" IN ('UNVERIFIED', 'VERIFIED'))
);

-- ═════════ Care contexts were stamped as linked without any gateway ═════════
ALTER TABLE "hms"."abdm_care_contexts" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."abdm_care_contexts" SET "linked_at" = NULL, "linked_abha_address" = NULL WHERE "linked_at" IS NOT NULL OR "linked_abha_address" IS NOT NULL;
ALTER TABLE "hms"."abdm_care_contexts" FORCE ROW LEVEL SECURITY;

-- ═════════ Gateway settings ═════════
-- The client secret was kept in clear. Nothing has ever used it, so it is dropped rather than re-encrypted: SQL has no access to the
-- application key, and encrypting on first read would leave it readable until someone opened the page. It is typed in once more when needed.
ALTER TABLE "hms"."abdm_facility_configs" ADD COLUMN "client_secret_enc" TEXT;
ALTER TABLE "hms"."abdm_facility_configs" NO FORCE ROW LEVEL SECURITY;
UPDATE "hms"."abdm_facility_configs" SET "client_secret" = NULL, "active" = false;
ALTER TABLE "hms"."abdm_facility_configs" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."abdm_facility_configs" DROP COLUMN "client_secret";
ALTER TABLE "hms"."abdm_facility_configs" ALTER COLUMN "active" SET DEFAULT false;
ALTER TABLE "hms"."abdm_facility_configs" ADD CONSTRAINT "abdm_facility_configs_active_chk" CHECK (NOT "active" OR "hip_id" IS NOT NULL);
-- One live hospital per HIP id, so a gateway request can only ever mean one tenant.
CREATE UNIQUE INDEX "abdm_facility_configs_active_hip_key" ON "hms"."abdm_facility_configs"("hip_id") WHERE "active";
-- A gateway request names a HIP id and no tenant. This lets the API read the one active row with exactly that id, and nothing else.
CREATE POLICY "gateway_hip_lookup" ON "hms"."abdm_facility_configs" FOR SELECT
  USING ("active" AND "hip_id" = NULLIF(current_setting('app.abdm_hip_id', true), ''));

-- ═════════ Requests already answered: the gateway's requestId is a nonce ═════════
CREATE TABLE "hms"."abdm_gateway_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abdm_gateway_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "abdm_gateway_requests_tenant_id_id_key" ON "hms"."abdm_gateway_requests"("tenant_id", "id");
-- Unique across hospitals, so a request seen once cannot be sent again to another one.
CREATE UNIQUE INDEX "abdm_gateway_requests_request_id_key" ON "hms"."abdm_gateway_requests"("request_id");
ALTER TABLE "hms"."abdm_gateway_requests" ADD CONSTRAINT "abdm_gateway_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."abdm_gateway_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."abdm_gateway_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hms"."abdm_gateway_requests"
  USING ("tenant_id" = "hms"."current_tenant_id"())
  WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());
GRANT SELECT, INSERT ON "hms"."abdm_gateway_requests" TO "hms_app";
REVOKE UPDATE, DELETE ON "hms"."abdm_gateway_requests" FROM "hms_app";

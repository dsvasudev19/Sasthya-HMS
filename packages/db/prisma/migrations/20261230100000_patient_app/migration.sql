-- Medicines a patient asks the pharmacy to keep ready, from a prescription of theirs. Nothing is sold here: the counter makes the bill as always.
CREATE TABLE "hms"."pharmacy_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "consultation_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "items" JSONB NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "answer" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pharmacy_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pharmacy_orders_status_chk" CHECK ("status" IN ('REQUESTED', 'READY', 'DECLINED', 'COLLECTED', 'CANCELLED'))
);
CREATE UNIQUE INDEX "pharmacy_orders_tenant_id_id_key" ON "hms"."pharmacy_orders"("tenant_id", "id");
CREATE INDEX "pharmacy_orders_tenant_id_status_created_at_idx" ON "hms"."pharmacy_orders"("tenant_id", "status", "created_at");
CREATE INDEX "pharmacy_orders_tenant_id_patient_id_created_at_idx" ON "hms"."pharmacy_orders"("tenant_id", "patient_id", "created_at");
ALTER TABLE "hms"."pharmacy_orders" ADD CONSTRAINT "pharmacy_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."pharmacy_orders" ADD CONSTRAINT "pharmacy_orders_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."pharmacy_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."pharmacy_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "hms"."pharmacy_orders" USING ("tenant_id" = "hms"."current_tenant_id"()) WITH CHECK ("tenant_id" = "hms"."current_tenant_id"());

-- A patient who has proved their number may link their Google account and sign in with it afterwards.
ALTER TABLE "platform"."identities" ADD COLUMN "google_sub" TEXT;
CREATE UNIQUE INDEX "identities_google_sub_key" ON "platform"."identities"("google_sub");

-- What a delivery says about price and free goods, bills put aside at the counter, waiting-room screens joined with a short code, and tests done by another laboratory.

-- ═════════ Goods received: free quantity and printed price ═════════
-- "10 + 1 free": the free ones are stock like the others and cost nothing, so they are kept apart from what was billed. Older deliveries recorded none.
ALTER TABLE "hms"."goods_receipt_lines" ADD COLUMN "free_qty" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "mrp_paise" INTEGER;
ALTER TABLE "hms"."goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_free_qty_chk" CHECK ("free_qty" >= 0), ADD CONSTRAINT "goods_receipt_lines_mrp_chk" CHECK ("mrp_paise" > 0);
-- The price printed on this batch, for one unit as it is counted. Empty when nobody typed it.
ALTER TABLE "hms"."stock_batches" ADD COLUMN "mrp_paise" INTEGER;
ALTER TABLE "hms"."stock_batches" ADD CONSTRAINT "stock_batches_mrp_chk" CHECK ("mrp_paise" > 0);

-- ═════════ Bills on hold at the counter ═════════
-- Work half done, not a record: it is one person's, in one branch, for a day. Nothing is reserved and nothing is owed until it is sold.
CREATE TABLE "hms"."held_bills" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "held_by" UUID NOT NULL,
    "patient_id" UUID,
    "content" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "held_bills_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "held_bills_tenant_id_id_key" ON "hms"."held_bills"("tenant_id", "id");
CREATE INDEX "held_bills_tenant_id_branch_id_held_by_idx" ON "hms"."held_bills"("tenant_id", "branch_id", "held_by");
CREATE INDEX "held_bills_tenant_id_patient_id_idx" ON "hms"."held_bills"("tenant_id", "patient_id");
ALTER TABLE "hms"."held_bills" ADD CONSTRAINT "held_bills_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."held_bills" ADD CONSTRAINT "held_bills_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "hms"."branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."held_bills" ADD CONSTRAINT "held_bills_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "hms"."patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hms"."held_bills" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hms"."held_bills" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "hms"."held_bills" USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id());
REVOKE ALL ON "hms"."held_bills" FROM "hms_app";
GRANT SELECT, INSERT, DELETE ON "hms"."held_bills" TO "hms_app";

-- ═════════ Joining a waiting-room screen with a code ═════════
-- A TV shows a short code; an administrator types it in the app. The code belongs to no hospital until then, works once and only for a few minutes, and
-- opens nothing by itself: the TV proves who it is with its own secret, of which only a hash is kept.
CREATE TABLE "platform"."display_pairings" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "tenant_id" UUID,

    CONSTRAINT "display_pairings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "display_pairings_code_key" ON "platform"."display_pairings"("code");
CREATE UNIQUE INDEX "display_pairings_token_hash_key" ON "platform"."display_pairings"("token_hash");
CREATE INDEX "display_pairings_expires_at_idx" ON "platform"."display_pairings"("expires_at");
ALTER TABLE "platform"."display_pairings" ADD CONSTRAINT "display_pairings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
GRANT DELETE ON "platform"."display_pairings" TO "hms_app";

-- ═════════ Tests done by another laboratory ═════════
ALTER TABLE "hms"."lab_order_items"
    ADD COLUMN "outside_lab" TEXT,
    ADD COLUMN "outside_sent_at" TIMESTAMPTZ(3),
    ADD COLUMN "outside_sent_by" UUID,
    ADD COLUMN "outside_received_at" TIMESTAMPTZ(3),
    ADD COLUMN "outside_received_by" UUID,
    ADD COLUMN "outside_document_id" UUID;
ALTER TABLE "hms"."lab_order_items" ADD CONSTRAINT "lab_order_items_outside_chk"
    CHECK (("outside_lab" IS NULL) = ("outside_sent_at" IS NULL) AND ("outside_lab" IS NOT NULL OR ("outside_received_at" IS NULL AND "outside_document_id" IS NULL)));
CREATE INDEX "lab_order_items_tenant_id_outside_document_id_idx" ON "hms"."lab_order_items"("tenant_id", "outside_document_id");
ALTER TABLE "hms"."lab_order_items" ADD CONSTRAINT "lab_order_items_tenant_id_outside_document_id_fkey" FOREIGN KEY ("tenant_id", "outside_document_id") REFERENCES "hms"."documents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

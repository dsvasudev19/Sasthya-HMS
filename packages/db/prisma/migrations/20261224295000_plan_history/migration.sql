-- Which plan a hospital was on, and since when. The invoice for a month that is made late is worked out on the plan of that month, not on a later one.
CREATE TABLE "platform"."tenant_plan_changes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "plan_code" "platform"."PlanCode" NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_plan_changes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "tenant_plan_changes_tenant_id_changed_at_idx" ON "platform"."tenant_plan_changes"("tenant_id", "changed_at");
ALTER TABLE "platform"."tenant_plan_changes" ADD CONSTRAINT "tenant_plan_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
REVOKE UPDATE, DELETE ON "platform"."tenant_plan_changes" FROM "hms_app";

-- For the hospitals already here only the plan of today is known. It is taken as theirs from the start, which is how their invoices were made until now.
INSERT INTO "platform"."tenant_plan_changes" ("tenant_id", "plan_code", "changed_at") SELECT "id", "plan_code", "created_at" FROM "platform"."tenants";

-- Written by the database itself, so that no way of changing a plan can leave it out.
CREATE FUNCTION "platform"."note_plan_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "platform"."tenant_plan_changes" ("tenant_id", "plan_code", "changed_at") VALUES (NEW."id", NEW."plan_code", 
    CASE WHEN TG_OP = 'INSERT' THEN NEW."created_at" ELSE GREATEST(CURRENT_TIMESTAMP, (SELECT max(c."changed_at") + interval '1 millisecond' FROM "platform"."tenant_plan_changes" c WHERE c."tenant_id" = NEW."id")) END);
  RETURN NULL;
END $$;
CREATE TRIGGER "tenants_plan_added" AFTER INSERT ON "platform"."tenants" FOR EACH ROW EXECUTE FUNCTION "platform"."note_plan_change"();
CREATE TRIGGER "tenants_plan_changed" AFTER UPDATE OF "plan_code" ON "platform"."tenants" FOR EACH ROW WHEN (OLD."plan_code" IS DISTINCT FROM NEW."plan_code") EXECUTE FUNCTION "platform"."note_plan_change"();

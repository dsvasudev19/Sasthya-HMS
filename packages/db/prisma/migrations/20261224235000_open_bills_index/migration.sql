-- What is still owed is asked for by every home screen and every bell, all day. The index for it was made before a bill could be lowered by a credit note, so
-- it did not hold that amount, and each question read the whole table of bills (450 ms with 500,000 bills; 3 ms with this).
CREATE INDEX "invoices_open_idx_new" ON "hms"."invoices"("tenant_id", "branch_id", "created_at") INCLUDE ("total_paise", "paid_paise", "credited_paise") WHERE "status" IN ('UNPAID', 'PARTIAL');
DROP INDEX IF EXISTS "hms"."invoices_open_idx";
ALTER INDEX "hms"."invoices_open_idx_new" RENAME TO "invoices_open_idx";

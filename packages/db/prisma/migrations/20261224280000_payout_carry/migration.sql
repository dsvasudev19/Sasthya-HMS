-- A month in which more was given back than a doctor earned: what is below zero is taken off the next month that is approved for them.
-- "share_paise" stays what is paid out. "brought_paise" is what earlier months took off it, "carry_paise" what is still below zero after this one (both zero
-- or less), and "carried_to" the month that took it over.
ALTER TABLE "hms"."doctor_payouts"
  ADD COLUMN "brought_paise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "carry_paise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "carried_to" TEXT;
-- A doctor's kinds of work have different rates, so in a month with refunds the share can be more than what is left of the takings: only below zero is ruled out.
ALTER TABLE "hms"."doctor_payouts" DROP CONSTRAINT "doctor_payouts_chk";
ALTER TABLE "hms"."doctor_payouts" ADD CONSTRAINT "doctor_payouts_chk" CHECK (
  "period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "status" IN ('APPROVED', 'PAID', 'CARRIED') AND "share_paise" >= 0 AND ("status" <> 'CARRIED' OR "share_paise" = 0)
  AND "brought_paise" <= 0 AND "carry_paise" <= 0 AND ("carry_paise" = 0 OR "share_paise" = 0) AND ("carried_to" IS NULL OR ("carry_paise" < 0 AND "carried_to" > "period"))
);

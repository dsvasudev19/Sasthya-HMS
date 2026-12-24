-- The security log is kept 180 days (CERT-In directions of 28 April 2022, paragraph iv). Only where nobody has chosen a number yet.
UPDATE "platform"."platform_flags" SET "value" = '{"days":180}'::jsonb WHERE "key" = 'log_retention_days' AND "value" = '{"days":30}'::jsonb AND "updated_by" IS NULL;

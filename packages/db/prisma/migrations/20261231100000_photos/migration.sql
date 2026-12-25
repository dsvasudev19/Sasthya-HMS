-- Pictures patients see when they choose where and whom to visit: a web address, or nothing.
ALTER TABLE "hms"."branches" ADD COLUMN "photo_url" TEXT;
ALTER TABLE "hms"."doctor_profiles" ADD COLUMN "photo_url" TEXT;

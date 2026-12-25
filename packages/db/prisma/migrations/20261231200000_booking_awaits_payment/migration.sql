-- A booking made from the app is confirmed only when its booking charge is paid.
ALTER TYPE "hms"."AppointmentStatus" ADD VALUE IF NOT EXISTS 'PENDING_PAYMENT' BEFORE 'SCHEDULED';

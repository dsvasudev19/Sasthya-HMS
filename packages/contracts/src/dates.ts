import { z } from "zod";

const DAY_MS = 86_400_000;
/** The calendar date in India, where every hospital here works, whatever zone the machine is in. */
export const istDate = (at: Date | number = Date.now()): string => new Date(Number(at) + 5.5 * 3_600_000).toISOString().slice(0, 10);
export const addDaysTo = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** A day on the calendar that exists: 2026-02-30 is refused, not moved to March. */
export const ymdSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-04-30").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, "That date does not exist");

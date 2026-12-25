import { z } from "zod";

/**
 * Numbered pages for lists that are read by name or by number rather than newest first (for those, see older.ts).
 * A list is paged only when `page` is asked for: without it the route answers as it always did, which is what the pickers, the phone apps and the offline copy expect.
 * With `page` the answer is { rows, total, ...anything the screen counts over the whole list }.
 */
export const pageParams = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
/** The search box of a list. */
export const searchParam = z.string().trim().max(100).optional().transform((v) => v || undefined);
/** `skip` and `take` for a Prisma query; only call when `page` was asked for. */
export const pageOf = (q: { page?: number; pageSize: number }) => ({ skip: ((q.page ?? 1) - 1) * q.pageSize, take: q.pageSize });

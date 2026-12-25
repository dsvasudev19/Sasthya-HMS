import { Prisma } from "@hms/db";
import { z } from "zod";

/**
 * Long lists show their newest rows and are asked for older ones with `before`: the time of the last row on screen and, after a "~", its id. The id is
 * what tells apart rows of one moment, such as the patients of one spreadsheet; with the time alone some of them would never be shown.
 */
export interface Before { at: Date; id?: string }
export const beforeParam = z.string().regex(/^\d{4}-\d\d-\d\dT[\d:.]{5,15}Z(~[0-9a-f-]{36})?$/, "Not a place in this list").optional().transform((v): Before | undefined => { if (!v) return undefined; const [at, id] = v.split("~"); return { at: new Date(at!), id }; })
  .refine((v) => !v || !Number.isNaN(v.at.getTime()), "Not a place in this list");

export const olderThan = (b?: Before) => (!b ? {} : b.id ? { AND: [{ createdAt: { lte: b.at } }, { OR: [{ createdAt: { lt: b.at } }, { id: { lt: b.id } }] }] } : { createdAt: { lt: b.at } });
export const NEWEST_FIRST = [{ createdAt: "desc" as const }, { id: "desc" as const }];
/** The same for a hand-written query on table `t`. */
export const olderSql = (b?: Before, t = Prisma.sql`r`) => (!b ? Prisma.sql`true` : b.id ? Prisma.sql`(${t}.created_at, ${t}.id) < (${b.at}, ${b.id}::uuid)` : Prisma.sql`${t}.created_at < ${b.at}`);

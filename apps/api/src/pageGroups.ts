import { pageOf } from "./paging";

/**
 * One page of a list that is shown group after group, such as the urgent ones first and then the rest, where the database cannot put them in that order by itself.
 * Each group is counted, and read only where the page falls in it.
 */
export async function pageInGroups<W, T>(groups: W[], page: { page?: number; pageSize: number }, count: (where: W) => Promise<number>, find: (where: W, skip: number, take: number) => Promise<T[]>) {
  let { skip } = pageOf(page), total = 0;
  const rows: T[] = [];
  for (const g of groups) {
    const n = await count(g);
    total += n;
    if (rows.length < page.pageSize && skip < n) rows.push(...(await find(g, skip, page.pageSize - rows.length)));
    skip = Math.max(0, skip - n);
  }
  return { rows, total };
}

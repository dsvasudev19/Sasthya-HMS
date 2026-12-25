import { createHash } from "node:crypto";
import { createDb, withTenant, type PrismaClient } from "@hms/db";
import { createBlobs, createFileStore, type Blobs, type SealedStore } from "./storage";

/** Every stored file of every hospital, a page at a time, whatever the hospital's status: papers outlive the account. */
export async function* storedKeys(db: PrismaClient, page = 200): AsyncGenerator<string> {
  for (const t of await db.tenant.findMany({ select: { id: true }, orderBy: { id: "asc" } })) for (const kind of ["patients", "equipment", "scans"] as const) {
    let after: string | undefined;
    for (;;) {
      const next = { select: { id: true, storageKey: true }, orderBy: { id: "asc" as const }, take: page, ...(after ? { cursor: { id: after }, skip: 1 } : {}) };
      const rows = await withTenant(db, t.id, (tx) => (kind === "patients" ? tx.patientDocument.findMany(next) : kind === "equipment" ? tx.assetDocument.findMany(next) : tx.imagingFile.findMany(next)));
      for (const r of rows) yield r.storageKey;
      if (rows.length < page) break;
      after = rows.at(-1)!.id;
    }
  }
}
export interface Tally { files: number; changed: number; problems: string[] }
export async function eachFile(db: PrismaClient, work: (key: string) => Promise<boolean>): Promise<Tally> {
  const t: Tally = { files: 0, changed: 0, problems: [] };
  for await (const key of storedKeys(db)) { t.files++; try { if (await work(key)) t.changed++; } catch (e) { t.problems.push(`${key}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : (e as Error).message}`); } }
  return t;
}
export const reseal = (db: PrismaClient, store: SealedStore) => eachFile(db, (k) => store.reseal(k));
/** Opens every file, so a missing or damaged one is found before somebody needs it. */
export const verify = (db: PrismaClient, store: SealedStore) => eachFile(db, async (k) => { for await (const _ of await store.getStream(k)) { /* each piece is checked as it comes */ } return false; });
const print = async (b: Blobs, key: string) => { const h = createHash("sha256"); for await (const c of await b.getStream(key)) h.update(c as Buffer); return h.digest("hex"); };
/** Copies the encrypted files as they are, skipping those already there and equal. */
export const copy = (db: PrismaClient, from: Blobs, to: Blobs) => eachFile(db, async (k) => { const had = await print(to, k).catch(() => null); if (had && had === (await print(from, k))) return false; await to.putStream(k, await from.getStream(k)); return true; });

const [, script, command, target] = process.argv;
if (script && /documentsCli\.(ts|js)$|documents\.js$/.test(script)) {
  const db = createDb(undefined, { name: "hms-documents", max: 2 });
  const run = command === "reseal" ? () => reseal(db, createFileStore()) : command === "verify" ? () => verify(db, createFileStore())
    : command === "copy" && (target === "s3" || target === "disk") ? () => copy(db, createBlobs({ ...process.env, DOCUMENTS_STORE: target === "s3" ? "disk" : "s3" }), createBlobs({ ...process.env, DOCUMENTS_STORE: target })) : null;
  if (!run) { console.error("documents reseal        encrypt every file again with the newest key in DOCUMENTS_KEYS\ndocuments verify        open every file and list what is missing or damaged\ndocuments copy s3|disk  copy every file to the other store, still encrypted"); process.exit(2); }
  const t = await run();
  console.log(JSON.stringify({ command, files: t.files, changed: t.changed, problems: t.problems.length })); for (const p of t.problems.slice(0, 200)) console.error(` - ${p}`);
  await db.$disconnect(); process.exit(t.problems.length ? 1 : 0);
}

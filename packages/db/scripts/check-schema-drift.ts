// CI guard: everything prisma/schema.prisma declares must exist in the migrated database. Fails (exit 1) and names each gap.
// It reads the schema file and the database catalogue directly, so it needs neither the Prisma engines nor a shadow database.
import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

interface Field { name: string; type: string; list: boolean; optional: boolean; column: string; native: string | null; id: boolean; unique: boolean; fk: { fields: string[]; references: string[] } | null }
interface Model { name: string; table: string; schema: string; fields: Field[]; ids: string[][]; uniques: string[][]; indexes: string[][] }
interface EnumDef { name: string; type: string; schema: string; values: string[] }

const PG_TYPE: Record<string, string> = { String: "text", Int: "int4", BigInt: "int8", Boolean: "bool", DateTime: "timestamp", Decimal: "numeric", Float: "float8", Json: "jsonb", Bytes: "bytea" };
const NATIVE_TYPE: Record<string, string> = { Uuid: "uuid", Timestamptz: "timestamptz", Date: "date", Decimal: "numeric", Text: "text", VarChar: "varchar", SmallInt: "int2", Time: "time", Inet: "inet", Char: "bpchar" };

const names = (s: string) => s.split(",").map((x) => x.trim().replace(/\(.*$/, "")).filter(Boolean);
const mapped = (s: string, attr: "@map" | "@@map") => new RegExp(`(?:^|\\s)${attr}\\("([^"]+)"\\)`).exec(s)?.[1];

export function parseSchema(source: string): { models: Model[]; enums: EnumDef[] } {
  const models: Model[] = [];
  const enums: EnumDef[] = [];
  for (const [, kind, name, body] of source.matchAll(/^(model|enum)\s+(\w+)\s*\{\n([\s\S]*?)^\}/gm) as Iterable<RegExpMatchArray & { 1: string; 2: string; 3: string }>) {
    // A trailing comment starts with whitespace and two slashes; slashes inside a quoted default are left alone.
    const lines = body!.split("\n").map((l) => l.replace(/\s+\/\/.*$/, "").trim()).filter((l) => l && !l.startsWith("//"));
    const block = lines.filter((l) => l.startsWith("@@"));
    const schema = /@@schema\("(\w+)"\)/.exec(block.join("\n"))?.[1] ?? "public";
    if (kind === "enum") {
      enums.push({ name: name!, type: mapped(block.join("\n"), "@@map") ?? name!, schema, values: lines.filter((l) => !l.startsWith("@@")).map((l) => mapped(l, "@map") ?? l.split(/\s/)[0]!) });
      continue;
    }
    const keys = (attr: string) => block.filter((l) => l.startsWith(`${attr}(`)).map((l) => names(/\[(.*?)\]/.exec(l)![1]!));
    models.push({
      name: name!, table: mapped(block.join("\n"), "@@map") ?? name!, schema, ids: keys("@@id"), uniques: keys("@@unique"), indexes: keys("@@index"),
      fields: lines.filter((l) => !l.startsWith("@@")).map((l) => {
        const m = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(l);
        if (!m) throw new Error(`cannot read "${l}" in model ${name}`);
        const rest = m[5]!;
        const rel = /@relation\(.*?fields:\s*\[(.*?)\],\s*references:\s*\[(.*?)\]/.exec(rest);
        return { name: m[1]!, type: m[2]!, list: !!m[3], optional: !!m[4], column: mapped(rest, "@map") ?? m[1]!, native: /@db\.(\w+)/.exec(rest)?.[1] ?? null, id: /(^|\s)@id\b/.test(rest), unique: /(^|\s)@unique\b/.test(rest), fk: rel ? { fields: names(rel[1]!), references: names(rel[2]!) } : null };
      }),
    });
  }
  return { models, enums };
}

export async function findDrift(client: pg.Client, source: string): Promise<{ problems: string[]; tables: number; enums: number }> {
  const { models, enums } = parseSchema(source);
  const problems: string[] = [];
  const byName = new Map(models.map((m) => [m.name, m]));
  const enumByName = new Map(enums.map((e) => [e.name, e]));

  const dbEnums = new Map<string, Set<string>>();
  for (const r of (await client.query(`SELECT n.nspname, t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace`)).rows) {
    const k = `${r.nspname}.${r.typname}`;
    dbEnums.set(k, (dbEnums.get(k) ?? new Set()).add(r.enumlabel));
  }
  for (const e of enums) {
    const have = dbEnums.get(`${e.schema}.${e.type}`);
    if (!have) { problems.push(`enum ${e.schema}.${e.type} is missing`); continue; }
    for (const v of e.values) if (!have.has(v)) problems.push(`enum ${e.schema}.${e.type} has no value ${v}`);
  }

  const columns = new Map<string, { nullable: boolean; type: string }>();
  const tables = new Set<string>();
  for (const r of (await client.query(`SELECT table_schema, table_name, column_name, is_nullable, udt_name FROM information_schema.columns WHERE table_schema IN ('platform', 'hms')`)).rows) {
    tables.add(`${r.table_schema}.${r.table_name}`);
    columns.set(`${r.table_schema}.${r.table_name}.${r.column_name}`, { nullable: r.is_nullable === "YES", type: r.udt_name });
  }
  // Whole-table indexes only: a partial index does not stand in for the full one the schema asks for.
  const indexes = new Map<string, { cols: string; unique: boolean }[]>();
  for (const r of (await client.query(`SELECT n.nspname, c.relname, i.indisunique, array_to_string(ARRAY(SELECT a.attname FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum ORDER BY k.ord), ',') AS cols
      FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('platform', 'hms') AND i.indpred IS NULL`)).rows) {
    const k = `${r.nspname}.${r.relname}`;
    indexes.set(k, [...(indexes.get(k) ?? []), { cols: r.cols, unique: r.indisunique }]);
  }
  const fks = new Set<string>();
  for (const r of (await client.query(`SELECT n.nspname, c.relname, fn.nspname AS fschema, fc.relname AS ftable,
      array_to_string(ARRAY(SELECT a.attname FROM unnest(o.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = o.conrelid AND a.attnum = k.attnum ORDER BY k.ord), ',') AS cols
      FROM pg_constraint o JOIN pg_class c ON c.oid = o.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_class fc ON fc.oid = o.confrelid JOIN pg_namespace fn ON fn.oid = fc.relnamespace WHERE o.contype = 'f'`)).rows)
    fks.add(`${r.nspname}.${r.relname}(${r.cols})->${r.fschema}.${r.ftable}`);

  for (const m of models) {
    const t = `${m.schema}.${m.table}`;
    if (!tables.has(t)) { problems.push(`table ${t} is missing`); continue; }
    const col = (f: string) => m.fields.find((x) => x.name === f)!.column;
    for (const f of m.fields) {
      if (byName.has(f.type)) {
        if (!f.fk) continue;
        const target = byName.get(f.type)!;
        const want = `${t}(${f.fk.fields.map(col).join(",")})->${target.schema}.${target.table}`;
        if (!fks.has(want)) problems.push(`foreign key ${want} is missing`);
        continue;
      }
      const c = columns.get(`${t}.${f.column}`);
      if (!c) { problems.push(`column ${t}.${f.column} is missing`); continue; }
      const base = enumByName.get(f.type)?.type ?? (f.native ? NATIVE_TYPE[f.native] : undefined) ?? PG_TYPE[f.type] ?? f.type;
      const want = f.list ? `_${base}` : base;
      if (c.type !== want) problems.push(`column ${t}.${f.column} is ${c.type}, the schema says ${want}`);
      if (!f.list && c.nullable !== f.optional) problems.push(`column ${t}.${f.column} is ${c.nullable ? "nullable" : "NOT NULL"}, the schema says ${f.optional ? "optional" : "required"}`);
    }
    const have = indexes.get(t) ?? [];
    const unique = [...m.ids, ...m.uniques, ...m.fields.filter((f) => f.id || f.unique).map((f) => [f.name])];
    for (const u of unique) { const cols = u.map(col).join(","); if (!have.some((i) => i.unique && i.cols === cols)) problems.push(`unique index on ${t}(${cols}) is missing`); }
    for (const i of m.indexes) { const cols = i.map(col).join(","); if (!have.some((x) => x.cols === cols)) problems.push(`index on ${t}(${cols}) is missing`); }
  }
  return { problems, tables: models.length, enums: enums.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const client = new pg.Client({ connectionString: process.env["MIGRATOR_DATABASE_URL"] });
  try {
    await client.connect();
    const r = await findDrift(client, readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../prisma/schema.prisma"), "utf8"));
    if (r.problems.length) {
      console.error(`Schema check FAILED: the migrations do not build what schema.prisma declares\n - ${r.problems.join("\n - ")}`);
      process.exitCode = 1;
    } else console.log(`Schema check passed: ${r.tables} tables and ${r.enums} enums match schema.prisma`);
  } finally {
    await client.end();
  }
}

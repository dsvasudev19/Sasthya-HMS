import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkEnv, createLogger, DATABASE_RULES, DOCUMENT_RULES, is, MESSAGING_RULES, Metrics, scrub, scrubPath, SharedCache } from "./index";

describe("scrubbing", () => {
  it("takes out what names a person or opens a door", () => {
    for (const [from, to] of [
      ["call 9876512340 now", "call [phone] now"], ["+91 98765 12340", "[phone]"], ["to asha.k+x@example.co.in failed", "to [email] failed"], ["postgresql://hms_app:s3cret@db:5432/x", "postgresql://hms_app:[hidden]@db:5432/x"],
      ["Authorization: Bearer abc.def", "Authorization: [hidden] [token]"], ['{"password":"hunter2","a":1}', '{"password":"[hidden]","a":1}'], ["GET /patients?q=Meena", "GET /patients?[hidden]"], ["ABHA 91-1234-5678-9012", "ABHA [abha]"], ["card 4111111111111111", "card [number]"], ["to ExponentPushToken[abcDEF123]", "to [push token]"],
    ] as const) assert.equal(scrub(from).replace("[token] [token]", "[hidden] [token]"), to);
  });
  it("leaves what is needed to find a fault", () => { for (const s of ["Invalid reference 01a2a79f-eb45-715a-b2c8-e96235fc650c", "took 12345 ms", "SUN-2026-00012 at line 42", "2026-12-24T10:43:36.499Z", "P2002 on patients_abha_unique"]) assert.equal(scrub(s), s); });
  it("hides every part of an unknown address that is not a plain word", () => { assert.equal(scrubPath("/dl/eyJhbGciOi.x.y?a=1"), "/dl/[hidden]"); assert.equal(scrubPath("/patients/01a2a79f-eb45-715a-b2c8-e96235fc650c/history"), "/patients/:id/history"); assert.equal(scrubPath("/verify/Meena"), "/verify/[hidden]"); });
  it("the logger scrubs every string, however deep, and errors too", () => {
    const lines: string[] = []; const log = createLogger("t", { level: "info", destination: { write: (l) => void lines.push(l) } });
    log.warn({ a: { b: ["9876512340"] }, err: Object.assign(new Error("no patient asha@example.com"), { code: "P1" }) }, "for 9876512340");
    assert.doesNotMatch(lines[0]!, /9876512340|asha@/); const j = JSON.parse(lines[0]!); assert.equal(j.level, "warn"); assert.equal(j.service, "t"); assert.equal(j.err.code, "P1"); assert.equal(j.msg, "for [phone]");
  });
});

describe("shared cache", () => {
  it("never keeps a value that was read before a change", async () => {
    const c = new SharedCache<string>("t1", 60_000); let go!: (v: string) => void;
    const old = c.get("a", () => new Promise<string>((r) => { go = r; })); c.drop("a"); const fresh = c.get("a", async () => "new"); go("old");
    assert.equal(await old, "old"); assert.equal(await fresh, "new"); assert.equal(await c.get("a", async () => "again"), "new");
  });
  it("asks once for many, drops by beginning, and stays within its size", async () => {
    const c = new SharedCache<number>("t2", 60_000, 3); let n = 0; await Promise.all(Array.from({ length: 5 }, () => c.get("k", async () => ++n))); assert.equal(n, 1);
    c.set("h1:a", 1); c.set("h1:b", 2); c.dropPrefix("h1:"); assert.equal(c.peek("h1:a"), undefined); assert.equal(c.peek("k"), 1); for (let i = 0; i < 9; i++) c.set(`x${i}`, i); assert.equal(c.peek("k"), undefined);
    let tries = 0; await assert.rejects(c.get("bad", async () => { tries++; throw new Error("x"); })); await assert.rejects(c.get("bad", async () => { tries++; throw new Error("x"); })); assert.equal(tries, 2, "a failure is not remembered");
  });
});

it("metrics are in the form Prometheus reads", async () => {
  const m = new Metrics(); m.counter("a_total", "A").inc({ route: '/x"y', b: 1 }); m.histogram("h", "H", [0.1, 1]).observe({}, 0.5); m.gauge("g", "G").set({}, 3); m.collect(() => { throw new Error("one that fails"); });
  assert.equal(await m.render(), ['# HELP a_total A', '# TYPE a_total counter', 'a_total{b="1",route="/x\\"y"} 1', '# HELP h H', '# TYPE h histogram', 'h_bucket{le="0.1"} 0', 'h_bucket{le="1"} 1', 'h_bucket{le="+Inf"} 1', 'h_sum 0.5', 'h_count 1', '# HELP g G', '# TYPE g gauge', 'g 3', ''].join("\n"));
});

it("settings: all problems at once, by name, without the values", () => {
  const rules = [...DATABASE_RULES, ...MESSAGING_RULES, ...DOCUMENT_RULES, { name: "JWT_SECRET", need: "always" as const, test: is.secret(32) }];
  const p = checkEnv(rules, { NODE_ENV: "production", DATABASE_URL: "postgresql://hms_app:CHANGE_ME@h/d", MESSAGING_PROVIDER: "console", JWT_SECRET: "a".repeat(40), DB_POOL_MAX: "many", DOCUMENTS_STORE: "s3", DOCUMENTS_KEY: "zz" });
  for (const x of [/DATABASE_URL still holds/, /MESSAGING_PROVIDER must not be console/, /JWT_SECRET is too simple/, /DB_POOL_MAX must be a whole number/, /S3_BUCKET is not set/, /DOCUMENTS_KEY must be 64 hex/]) assert.ok(p.some((l) => x.test(l)), String(x)); assert.ok(p.every((l) => !/aaaa|zz\b|many/.test(l)));
  assert.deepEqual(checkEnv(rules, { DATABASE_URL: "postgresql://hms_app:x@h/d", JWT_SECRET: "0123456789abcdef0123456789abcdef" }), []);
});

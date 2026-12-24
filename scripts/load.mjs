// Measures the busy screens the way staff use them: many people at once, each with a sign-in of their own, opening one screen after another.
//   node scripts/load.mjs --url http://127.0.0.1:4000 --logins logins.json --users 50 --seconds 30 [--pause 1000] [--only patients]
// Made for a database filled by `pnpm --filter @hms/db seed:volume`. The API must run with TRUST_PROXY=1, because each person signs in from an address of
// their own, as they would. Only reads, so it can be repeated.
import http from "node:http";
import { readFileSync } from "node:fs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const base = new URL(arg("url", "http://127.0.0.1:4000")), users = Number(arg("users", 50)), seconds = Number(arg("seconds", 30)), pause = Number(arg("pause", 1000)), only = arg("only");
const logins = JSON.parse(readFileSync(arg("logins", "logins.json"), "utf8")), agent = new http.Agent({ keepAlive: true, maxSockets: users + 10 });
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) && process.env.LOAD_REMOTE_IS_NOT_PRODUCTION !== "yes") { console.error("Only against this computer. For a test server of your own, set LOAD_REMOTE_IS_NOT_PRODUCTION=yes."); process.exit(1); }

const call = (method, path, { token, body, from } = {}) => new Promise((done) => {
  const t = performance.now(), data = body && JSON.stringify(body);
  const req = http.request({ hostname: base.hostname, port: base.port, path, method, agent, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(from ? { "x-forwarded-for": from } : {}), ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (res) => { const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => done({ status: res.statusCode, ms: performance.now() - t, text: () => Buffer.concat(parts).toString() })); });
  req.on("error", (e) => done({ status: 0, ms: performance.now() - t, text: () => e.message })); req.setTimeout(60_000, () => req.destroy(new Error("timeout"))); req.end(data);
});
const any = (xs) => xs[Math.floor(Math.random() * xs.length)], n = (max) => 1 + Math.floor(Math.random() * max);
const NAMES = ["Asha", "Chitra Example", "Farhan", "Meera Volume", "Lokesh Test", "Tara 99", "Gita Nob"], today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
const day = () => new Date(Date.now() + 19_800_000 - n(700) * 86_400_000).toISOString().slice(0, 10);
let patients = [];
/** What each screen asks for, and who opens it. The name is what the report calls it. */
const SCREENS = [
  ["patients: newest", 6, "ADORN", () => "/patients"], ["patients: search by name", 10, "ADORN", () => `/patients?q=${encodeURIComponent(any(NAMES))}`], ["patients: search by number", 4, "ADR", () => `/patients?q=VOL-${String(n(90_000)).padStart(6, "0")}`], ["patients: search by phone", 4, "ADR", () => `/patients?q=6${String(n(90_000) * 11).padStart(9, "0")}`],
  ["patient: record", 8, "ADORN", () => `/patients/${any(patients)}`], ["patient: history", 5, "ODN", () => `/patients/${any(patients)}/history`], ["search everywhere", 5, "AOR", () => `/search?q=${encodeURIComponent(any(NAMES))}`],
  ["front desk: today", 10, "ADORN", () => "/dashboard/today"], ["appointments of a day", 5, "ADOR", () => `/appointments?date=${day()}`], ["home: overview", 6, "ADORNPCHL", () => "/analytics/overview"], ["bell", 10, "ADORNPCHL", () => "/inbox"],
  ["bills: newest", 6, "AOR", () => "/invoices"], ["bills: unpaid", 3, "AOR", () => "/invoices?status=UNPAID"], ["bills: search", 4, "AOR", () => `/invoices?q=VOL-${n(250_000)}`], ["bills: search by name", 3, "AOR", () => `/invoices?q=${encodeURIComponent(any(NAMES))}`], ["money taken today", 3, "AO", () => `/billing/collections?date=${today()}`], ["care not billed", 2, "AOR", () => "/billing/unbilled"],
  ["pharmacy: dashboard", 4, "OPC", () => "/pharmacy/dashboard"], ["pharmacy: find a medicine", 8, "OPC", () => `/medicines?q=${encodeURIComponent(any(["Madeupcin", "Fict", "12", "Generic 3"]))}`], ["pharmacy: alerts", 2, "OP", () => "/pharmacy/alerts"], ["pharmacy: prescriptions waiting", 3, "OPC", () => "/pharmacy/prescriptions"],
  ["laboratory: orders", 6, "OLH", () => "/lab/orders"], ["laboratory: to collect", 4, "OLH", () => "/lab/orders?status=ORDERED"], ["laboratory: counts", 4, "OLH", () => "/lab/stats"], ["messages", 2, "AOR", () => "/messages"], ["audit trail", 1, "O", () => "/audit"], ["executive overview", 1, "O", () => "/analytics/executive"], ["report: last 30 days", 1, "O", () => "/analytics/report"],
].filter(([name]) => !only || name.startsWith(only));
const LETTER = { OWNER: "O", ADMIN: "A", DOCTOR: "D", NURSE: "N", RECEPTIONIST: "R", PHARMACIST: "P", CASHIER: "C", PATHOLOGIST: "H", LAB_TECH: "L" };

console.log(`signing in ${users} people…`);
const people = [];
for (let i = 0; i < users; i += 10) people.push(...(await Promise.all(Array.from({ length: Math.min(10, users - i) }, async (_, k) => { const l = logins[(i + k) % logins.length], r = await call("POST", "/auth/login", { from: `10.${(i + k) >> 8}.${(i + k) & 255}.7`, body: { email: l.login, password: l.password } }); if (r.status !== 200) throw new Error(`${l.login} could not sign in: ${r.status} ${r.text().slice(0, 200)}`); return { token: JSON.parse(r.text()).token, letter: LETTER[l.role] }; }))));
patients = JSON.parse((await call("GET", "/patients?q=Asha", { token: people.find((p) => p.letter === "R").token })).text()).map((p) => p.id);

const got = new Map(), bad = new Map(); let stop = false, all = [];
const person = async (p) => {
  const mine = SCREENS.filter(([, , who]) => who.includes(p.letter)), total = mine.reduce((a, s) => a + s[1], 0); if (!mine.length) return;
  await new Promise((r) => setTimeout(r, Math.random() * Math.max(pause, 500)));
  while (!stop) {
    let x = Math.random() * total; const s = mine.find((m) => (x -= m[1]) < 0) ?? mine[0], r = await call("GET", s[3](), { token: p.token });
    if (stop) break;
    if (r.status !== 200) bad.set(`${s[0]} ${r.status}`, (bad.get(`${s[0]} ${r.status}`) ?? 0) + 1); (got.get(s[0]) ?? got.set(s[0], []).get(s[0])).push(r.ms); all.push(r.ms);
    if (pause) await new Promise((q) => setTimeout(q, pause * (0.5 + Math.random())));
  }
};
const t0 = performance.now(); setTimeout(() => { stop = true; }, seconds * 1000); await Promise.all(people.map(person)); const took = Math.min((performance.now() - t0) / 1000, seconds);
const p = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; }, f = (x) => String(Math.round(x)).padStart(7);
console.log(`\n${users} people, ${pause} ms between screens, ${seconds} s: ${all.length} requests, ${(all.length / took).toFixed(0)} a second\n\n${"screen".padEnd(34)}  count    p50    p95    max (ms)`);
for (const [name, xs] of [...got].sort((a, b) => p(b[1], 0.95) - p(a[1], 0.95))) console.log(`${name.padEnd(34)}${f(xs.length)}${f(p(xs, 0.5))}${f(p(xs, 0.95))}${f(Math.max(...xs))}`);
console.log(`${"ALL".padEnd(34)}${f(all.length)}${f(p(all, 0.5))}${f(p(all, 0.95))}${f(Math.max(...all))}`);
if (bad.size) console.log(`\nnot answered with 200: ${[...bad].map(([k, v]) => `${k}: ${v}`).join(", ")}`);
agent.destroy(); process.exit(bad.size ? 1 : 0);

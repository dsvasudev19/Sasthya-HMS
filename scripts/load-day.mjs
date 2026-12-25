// A busy day of a 100-bed hospital and 20 clinics on one server: staff at every desk doing whole pieces of work, writes included, with the pauses people
// make, waiting-room screens that ask again every few seconds, and patients booking from their phones. Afterwards it checks the books in the database.
//   node scripts/load-day.mjs --url http://127.0.0.1:4000 --logins logins-day.json [--staff 150] [--screens 30] [--patients 20] [--seconds 300] [--speed 1] [--pid 1234[,1235]]
// For a database filled by `seed:volume` and then `seed:day` (packages/db), with DATABASE_URL and MIGRATOR_DATABASE_URL pointing at it. The API must run with
// TRUST_PROXY=1 (each person signs in from an address of their own) and AUTH_DEV_CODES=true (patients sign in with a code). --pid is the API's process, to
// measure it; --speed 2 makes everybody twice as fast.
import http from "node:http";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; }, num = (n, d) => Number(arg(n, d));
const base = new URL(arg("url", "http://127.0.0.1:4000")), STAFF = num("staff", 150), SCREENS = num("screens", 30), PATIENTS = num("patients", 20), seconds = num("seconds", 300), speed = num("speed", 1);
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) && process.env.LOAD_REMOTE_IS_NOT_PRODUCTION !== "yes") { console.error("Only against this computer. For a test server of your own, set LOAD_REMOTE_IS_NOT_PRODUCTION=yes."); process.exit(1); }
const pg = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), "../packages/db/package.json"))("pg"), dbUrl = new URL(process.env.MIGRATOR_DATABASE_URL ?? "");
if (!/load|volume/.test(dbUrl.pathname)) { console.error(`This writes thousands of made-up bills, so only into a database with "load" or "volume" in its name, not ${dbUrl.pathname.slice(1)}.`); process.exit(1); }
dbUrl.search = "";
const db = new pg.Client({ connectionString: dbUrl.toString() }); await db.connect();
const logins = JSON.parse(readFileSync(arg("logins", "logins-day.json"), "utf8")), TENANTS = [...new Set(logins.map((l) => l.tenantId))], ONE = randomUUID().slice(0, 4);

// ── asking the server, and keeping what it took ──
const agent = new http.Agent({ keepAlive: true, maxSockets: 1000 }), took = new Map(), bad = new Map(), refused = new Map();
let measuring = false, stop = false;
const add = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v), plus = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
const send = (method, url, { token, body, from, key } = {}) => new Promise((done) => {
  const t = performance.now(), data = body && JSON.stringify(body);
  const req = http.request({ hostname: base.hostname, port: base.port, path: url, method, agent, headers: { "x-requested-with": "hms", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(from ? { "x-forwarded-for": from } : {}), ...(key ? { "idempotency-key": key } : {}), ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (res) => { const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => { const text = Buffer.concat(parts).toString(); let json = null; try { json = JSON.parse(text); } catch { /* a paper, or nothing */ } done({ status: res.statusCode, ms: performance.now() - t, body: json }); }); });
  req.on("error", (e) => done({ status: 0, ms: performance.now() - t, body: { error: e.message } })); req.setTimeout(60_000, () => req.destroy(new Error("no answer in a minute"))); req.end(data);
});
/** One step of someone's work. A 409 is an answer (the slot has just gone), anything else but a 2xx is an error. */
async function step(name, who, method, url, body) {
  const key = method === "POST" ? randomUUID() : undefined, r = await send(method, url, { token: who.token, from: who.from, body, key });
  if (measuring) add(took, name, r.ms);
  if (r.status === 409) plus(refused, `${name}: ${r.body?.error ?? ""}`.slice(0, 150)); else if (r.status < 200 || r.status > 299) plus(bad, `${name} ${r.status}: ${JSON.stringify(r.body)?.slice(0, 200)}`);
  return r.status >= 200 && r.status < 300 ? r.body : null;
}
const any = (xs) => xs[Math.floor(Math.random() * xs.length)], n = (a, b) => a + Math.floor(Math.random() * (b - a + 1)), chance = (p) => Math.random() < p;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), think = async (from, to) => { const end = performance.now() + (n(from * 1000, to * 1000) / speed); while (!stop && performance.now() < end) await sleep(Math.min(500, end - performance.now())); };
const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10), WORDS = ["Asha", "Meera", "Farhan", "Lokesh", "Tara", "Kavya", "Sample", "Clinic"];
const paid = [], sold = []; // what the server said yes to, for the check at the end

// ── what is lying around in each hospital: today's work passes from one desk to the next ──
const places = new Map(TENANTS.map((t) => [t, { doctors: [], medicines: [], tests: [], waiting: new Map(), toPay: [], rx: [], samples: [], collected: [], entered: [], admitted: [], beds: [], patients: [] }]));

const pay = async (p, w, bill) => { const due = bill.totalPaise - bill.creditedPaise - bill.paidPaise; if (due <= 0) return; const part = due > 20_000 && chance(0.15) ? Math.floor(due / 2) : due;
  for (const amountPaise of part === due ? [due] : [part, due - part]) if (await step("take a payment", p, "POST", `/invoices/${bill.id}/payments`, { amountPaise, method: any(["CASH", "UPI", "UPI", "CARD"]) })) paid.push({ id: bill.id, amountPaise }); };

/** Front desk: find or register someone, book, check in, take the money, print. */
async function frontDesk(p, w) {
  if (chance(0.3)) { await step("bills unpaid", p, "GET", "/invoices?status=UNPAID"); if (chance(0.2)) await step("money taken today", p, "GET", `/billing/collections?date=${today}`); }
  const owed = w.toPay.shift(); if (owed) { const b = await step("open a bill", p, "GET", `/invoices/${owed}`); await think(4, 10); if (b) await pay(p, w, b); }
  let patient;
  if (chance(0.35)) { await think(8, 20); patient = await step("register a patient", p, "POST", "/patients", { fullName: `Day ${any(["Asha", "Ravi", "Noor", "Dev", "Mina", "Omar"])} ${randomUUID().replace(/[^a-f]/g, "").slice(0, 10)}`, gender: any(["MALE", "FEMALE"]), ageYears: n(1, 85), phone: `6${String(n(0, 999_999_999)).padStart(9, "0")}`, notDuplicate: true }); }
  else { const found = await step("find a patient", p, "GET", `/patients?q=${encodeURIComponent(any(WORDS))}`); await think(2, 5); patient = found?.length ? any(found) : null; if (patient) await step("open a patient", p, "GET", `/patients/${patient.id}`); }
  if (!patient) return;
  await think(3, 8);
  const doctor = any(w.doctors), slots = await step("free times of a doctor", p, "GET", `/doctors/${doctor}/slots?date=${today}`), free = slots?.filter((s) => s.available).slice(0, 12);
  if (!free?.length) return;
  const visit = await step("book a visit", p, "POST", "/appointments", { patientId: patient.id, doctorId: doctor, scheduledAt: any(free).time, reason: "Made-up reason" });
  if (!visit) return;
  await step("today's list", p, "GET", "/dashboard/today"); await think(2, 6);
  const inside = await step("check in", p, "PATCH", `/appointments/${visit.id}`, { status: "CHECKED_IN" });
  if (!inside) return;
  (w.waiting.get(doctor) ?? w.waiting.set(doctor, []).get(doctor)).push({ id: visit.id, patientId: patient.id });
  if (inside.invoice) { await step("open a bill", p, "GET", `/invoices/${inside.invoice.id}`); await think(4, 10); await pay(p, w, { creditedPaise: 0, ...inside.invoice }); if (chance(0.5)) await step("print a bill", p, "GET", `/invoices/${inside.invoice.id}/pdf?format=thermal`); }
  await step("home screen", p, "GET", "/analytics/overview");
}
/** Doctor: open the visit, write with the draft saved every few seconds, tests, sign. */
async function doctor(p, w) {
  const mine = w.waiting.get(p.id) ?? [], v = mine.shift();
  if (!v) { await step("home screen", p, "GET", "/analytics/overview"); return think(8, 20); }
  if (!(await step("open a consultation", p, "GET", `/appointments/${v.id}/consultation`))) return;
  await step("history of a patient", p, "GET", `/patients/${v.patientId}/history`);
  const a = await step("allergies", p, "GET", `/patients/${v.patientId}/allergies`);
  if (a?.status === "NOT_RECORDED") await step("record no allergies", p, "PUT", `/patients/${v.patientId}/allergies`, { status: "NONE_KNOWN", allergies: [], basedOn: [] });
  const note = { complaints: "Made-up cough", vitals: { pulse: n(60, 100), bpSystolic: n(100, 140), bpDiastolic: n(60, 90) }, items: [] };
  for (let i = 0; i < n(3, 6) && !stop; i++) { await think(8, 15); note.complaints += ", since some days"; if (i > 0) note.diagnosis = "Made-up fever"; if (i > 1 && chance(0.6)) { const m = any(w.medicines); await step("find a medicine", p, "GET", `/medicines?q=${encodeURIComponent(m.name)}`); if (!note.items.some((x) => x.medicineId === m.id)) { note.items.push({ medicineId: m.id, name: m.name, dose: "1 tablet", frequency: "1-0-1", durationDays: 3, quantity: n(1, 6) }); await step("safety check", p, "POST", `/appointments/${v.id}/safety-check`, { items: note.items.map(({ medicineId, name }) => ({ medicineId, name })) }); } } await step("save the draft", p, "PUT", `/appointments/${v.id}/consultation`, note); }
  if (stop) return;
  if (chance(0.3)) { const o = await step("order tests", p, "POST", `/appointments/${v.id}/lab-orders`, { testIds: [any(w.tests), any(w.tests)].filter((x, i, xs) => xs.indexOf(x) === i) }); if (o) { w.samples.push(o.id); if (o.invoice) w.toPay.push(o.invoice.id); } }
  const c = await step("save the draft", p, "PUT", `/appointments/${v.id}/consultation`, { ...note, diagnosis: "Made-up fever", advice: "Rest" });
  const alerts = note.items.length ? (await step("safety check", p, "POST", `/appointments/${v.id}/safety-check`, { items: note.items.map(({ medicineId, name }) => ({ medicineId, name })) }))?.alerts ?? [] : [];
  const signed = await step("sign", p, "POST", `/appointments/${v.id}/consultation/complete`, { overrides: alerts.filter((x) => x.level !== "INFO").map((x) => ({ key: x.key, reason: "Made-up reason, long enough to count" })) });
  if (signed && note.items.length) w.rx.push({ consultationId: c.id, patientId: v.patientId, items: note.items.map((i) => ({ medicineId: i.medicineId, qty: i.quantity })) });
  if (signed && chance(0.6)) await step("print a prescription", p, "GET", `/consultations/${c.id}/prescription.pdf`);
}
/** Pharmacy counter: a prescription when one waits, otherwise someone off the street. */
async function pharmacist(p, w) {
  if (!p.drawer) { const s = await step("open a drawer", p, "GET", "/pos/shift"); p.drawer = s?.shift ?? (await step("open a drawer", p, "POST", "/pos/shifts/open", { openingCashPaise: 100_000 })); }
  await step("prescriptions waiting", p, "GET", "/pharmacy/prescriptions");
  const rx = w.rx.shift(), items = rx?.items ?? Array.from({ length: n(1, 3) }, () => ({ medicineId: any(w.medicines).id, qty: n(1, 10) })).filter((x, i, xs) => xs.findIndex((y) => y.medicineId === x.medicineId) === i);
  for (const i of items) { await step("find a medicine", p, "GET", `/medicines?q=${encodeURIComponent(w.medicines.find((m) => m.id === i.medicineId)?.name ?? "Daymed")}`); await think(2, 5); }
  const checked = await step("safety check at the counter", p, "POST", "/pos/safety-check", { ...(rx ? { patientId: rx.patientId, consultationId: rx.consultationId } : {}), items: items.map((i) => ({ medicineId: i.medicineId })) });
  const total = items.reduce((s, i) => s + i.qty * w.medicines.find((m) => m.id === i.medicineId).pricePaise, 0);
  await think(3, 8);
  const sale = await step("sell medicines", p, "POST", "/pos/sales", { ...(rx ? { patientId: rx.patientId, consultationId: rx.consultationId } : { customerName: "Walk-in" }), items, payments: [{ method: any(["CASH", "UPI"]), amountPaise: total }], acknowledgements: (checked?.alerts ?? []).filter((a) => a.level !== "INFO").map((a) => ({ key: a.key, reason: "Asked the patient, made-up check" })) });
  if (sale) { sold.push({ id: sale.saleId, units: items.reduce((s, i) => s + i.qty, 0) }); paid.push({ id: sale.invoice.id, amountPaise: total }); await step("print a bill", p, "GET", `/pos/sales/${sale.saleId}/receipt.pdf`); }
  await think(3, 10);
}
async function laboratory(p, w) {
  await step("laboratory list", p, "GET", `/lab/orders?status=${any(["ORDERED", "COLLECTED"])}`);
  const c = w.samples.shift(); if (c) { await think(3, 8); if (await step("collect a sample", p, "POST", `/lab/orders/${c}/collect`, {})) w.collected.push(c); }
  const r = w.collected.length > 2 || chance(0.5) ? w.collected.shift() : null;
  if (r) { const o = await step("open a test order", p, "GET", `/lab/orders/${r}`); await think(6, 15); if (o && (await step("enter results", p, "PUT", `/lab/orders/${r}/results`, { results: o.items.map((i) => ({ itemId: i.id, expectedRevision: i.revision, ...(i.refLow != null && i.refHigh != null ? { resultValue: Number(((Number(i.refLow) + Number(i.refHigh)) / 2).toFixed(1)) } : { resultValue: 5 }) })) }))) w.entered.push(r); }
  await step("laboratory counts", p, "GET", "/lab/stats"); await think(4, 10);
}
async function pathologist(p, w) {
  await step("laboratory list", p, "GET", "/lab/orders?status=RESULTED");
  const id = w.entered.shift(); if (id) { await step("open a test order", p, "GET", `/lab/orders/${id}`); await think(4, 10); await step("release a report", p, "POST", `/lab/orders/${id}/release`, {}); await step("print a report", p, "GET", `/lab/orders/${id}/report.pdf`); }
  await think(5, 15);
}
async function nurse(p, w) {
  if (w.admitted.length && chance(0.6)) { const id = any(w.admitted); await step("open an admission", p, "GET", `/ipd/admissions/${id}`); await think(6, 15); await step("ward readings", p, "POST", `/ipd/admissions/${id}/notes`, { kind: "VITALS", vitals: { pulse: n(60, 100), spo2: n(94, 100) } }); }
  else { await step("home screen", p, "GET", "/analytics/overview"); const v = any([...w.waiting.values()].flat()); if (v) { await think(8, 15); await step("visit readings", p, "PUT", `/appointments/${v.id}/vitals`, { pulse: n(60, 100), tempC: 37 }); } }
  await step("ward overview", p, "GET", "/ipd/overview"); await think(5, 15);
}
async function office(p) { await step("home screen", p, "GET", "/analytics/overview"); await think(5, 10); await step(...any([["report of 30 days", p, "GET", "/analytics/report"], ["executive overview", p, "GET", "/analytics/executive"], ["find a bill", p, "GET", `/invoices?q=${any(WORDS)}`], ["money taken today", p, "GET", `/billing/collections?date=${today}`], ["audit trail", p, "GET", "/audit"]])); await think(10, 25); }
const WORK = { RECEPTIONIST: frontDesk, DOCTOR: doctor, PHARMACIST: pharmacist, CASHIER: pharmacist, LAB_TECH: laboratory, PATHOLOGIST: pathologist, NURSE: nurse, ADMIN: office, OWNER: office };
/** What every open browser window asks for by itself. */
const beat = async (name, p, url, every) => { await sleep(Math.random() * every); while (!stop) { await step(name, p, "GET", url); await think(every / 1000 * speed, every / 1000 * speed); } };
/** The patient app: look at the day, choose a doctor and a time, book; now and then cancel. */
async function phone(p, w) {
  await step("app: my hospitals", p, "GET", "/patient/me"); await step("app: my visits", p, "GET", "/patient/appointments"); await think(4, 12);
  await step("app: doctors", p, "GET", `/public/hospitals/${p.tenantId}/doctors`); await think(3, 8);
  const day = new Date(Date.now() + 19_800_000 + n(1, 25) * 86_400_000).toISOString().slice(0, 10), d = any(w.doctors), slots = await step("app: free times", p, "GET", `/public/hospitals/${p.tenantId}/doctors/${d}/slots?date=${day}&branchId=${w.branchId}`), free = slots?.filter((s) => s.available);
  await think(3, 10); if (!free?.length) return;
  const a = await step("app: book", p, "POST", "/patient/appointments", { tenantId: p.tenantId, doctorId: d, scheduledAt: any(free.slice(0, 30)).time });
  if (a) { await think(3, 8); await step("app: cancel", p, "POST", `/patient/appointments/${p.tenantId}/${a.id}/cancel`, {}); }
}

// ── the books: read before and after ── row-level security shows one hospital at a time, to the owner of the tables too
async function each(sql, params = [], tenants = TENANTS) { const out = []; for (const t of tenants) { await db.query("SELECT set_config('app.tenant_id', $1, false)", [t]); out.push(...(await db.query(sql, [[t], ...params])).rows); } return out; }
async function books(since) {
  const one = async (sql) => (await each(sql, [since])).reduce((a, r) => a + Number(r.n), 0);
  return [
    ["bill numbers used twice", await one(`SELECT count(*) n FROM (SELECT 1 FROM hms.invoices WHERE tenant_id = ANY($1) AND created_at > $2::timestamptz - interval '3 years' GROUP BY tenant_id, invoice_no HAVING count(*) > 1) x`)],
    ["gaps in the bill numbers of this run", await one(`SELECT coalesce(sum(last - first + 1 - c), 0) n FROM (SELECT count(*) c, min(substring(invoice_no FROM '[0-9]+$')::int) first, max(substring(invoice_no FROM '[0-9]+$')::int) last FROM hms.invoices WHERE tenant_id = ANY($1) AND created_at >= $2 GROUP BY tenant_id, regexp_replace(invoice_no, '[0-9]+$', '')) x`)],
    ["bills whose paid amount is not the sum of their payments", await one(`SELECT count(*) n FROM hms.invoices i WHERE tenant_id = ANY($1) AND created_at >= $2 AND paid_paise <> coalesce((SELECT sum(amount_paise) FROM hms.payments p WHERE p.tenant_id = i.tenant_id AND p.invoice_id = i.id), 0)`)],
    ["bills paid over their total, or with the wrong status", await one(`SELECT count(*) n FROM hms.invoices WHERE tenant_id = ANY($1) AND created_at >= $2 AND (paid_paise + credited_paise > total_paise OR status IN ('PAID','PARTIAL','UNPAID') AND status::text <> CASE WHEN paid_paise + credited_paise = total_paise THEN 'PAID' WHEN paid_paise > 0 THEN 'PARTIAL' ELSE 'UNPAID' END)`)],
    ["bills whose lines do not add up", await one(`SELECT count(*) n FROM hms.invoices i WHERE tenant_id = ANY($1) AND created_at >= $2 AND subtotal_paise <> (SELECT coalesce(sum(amount_paise), 0) FROM hms.invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id)`)],
    ["checked-in visits with two bills", await one(`SELECT count(*) n FROM (SELECT 1 FROM hms.invoices WHERE tenant_id = ANY($1) AND created_at >= $2 AND appointment_id IS NOT NULL AND status <> 'VOID' GROUP BY tenant_id, appointment_id HAVING count(*) > 1) x`)],
    ["batches below zero", await one(`SELECT count(*) n FROM hms.stock_batches WHERE tenant_id = ANY($1) AND $2::timestamptz IS NOT NULL AND qty_on_hand < 0`)],
    ["sales whose lines are not in the stock ledger", await one(`SELECT count(*) n FROM hms.dispenses d WHERE tenant_id = ANY($1) AND created_at >= $2 AND (SELECT sum(qty) FROM hms.dispense_lines l WHERE l.tenant_id = d.tenant_id AND l.dispense_id = d.id) IS DISTINCT FROM (SELECT -sum(qty) FROM hms.stock_movements m WHERE m.tenant_id = d.tenant_id AND m.ref_id = d.id::text)`)],
    ["prescriptions sold twice", await one(`SELECT count(*) n FROM (SELECT 1 FROM hms.dispenses WHERE tenant_id = ANY($1) AND created_at >= $2 AND consultation_id IS NOT NULL AND voided_at IS NULL GROUP BY tenant_id, consultation_id HAVING count(*) > 1) x`)],
    ["times with two visits for one doctor", await one(`SELECT count(*) n FROM (SELECT 1 FROM hms.appointments WHERE tenant_id = ANY($1) AND created_at >= $2 AND status NOT IN ('CANCELLED','NO_SHOW') GROUP BY tenant_id, doctor_id, scheduled_at HAVING count(*) > 1) x`)],
    ["token numbers given twice", await one(`SELECT count(*) n FROM (SELECT 1 FROM hms.appointments WHERE tenant_id = ANY($1) AND created_at >= $2 GROUP BY tenant_id, branch_id, (scheduled_at AT TIME ZONE 'Asia/Kolkata')::date, token_no HAVING count(*) > 1) x`)],
    ["patient, prescription or order numbers given twice", await one(`SELECT (SELECT count(*) FROM (SELECT 1 FROM hms.patients WHERE tenant_id = ANY($1) AND created_at >= $2 GROUP BY tenant_id, patient_no HAVING count(*) > 1) a) + (SELECT count(*) FROM (SELECT 1 FROM hms.consultations WHERE tenant_id = ANY($1) AND completed_at >= $2 GROUP BY tenant_id, rx_no HAVING count(*) > 1) b) + (SELECT count(*) FROM (SELECT 1 FROM hms.lab_orders WHERE tenant_id = ANY($1) AND created_at >= $2 GROUP BY tenant_id, order_no HAVING count(*) > 1) c) n`)],
    ["reports released without every result", await one(`SELECT count(*) n FROM hms.lab_orders o WHERE tenant_id = ANY($1) AND released_at >= $2 AND EXISTS (SELECT 1 FROM hms.lab_order_items i WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id AND i.result_value IS NULL AND i.result_text IS NULL)`)],
  ];
}
/** On hand minus everything the ledger says happened: must not move, whatever is sold. */
const stockGap = async () => new Map((await each(`SELECT b.id, b.qty_on_hand - coalesce((SELECT sum(qty) FROM hms.stock_movements m WHERE m.tenant_id = b.tenant_id AND m.batch_id = b.id), 0) AS gap FROM hms.stock_batches b WHERE tenant_id = ANY($1)`)).map((r) => [r.id, Number(r.gap)]));

// ── what it costs the computer (Linux) ──
const HZ = 100, cpuOf = (pid) => { try { const f = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" "); return (Number(f[11]) + Number(f[12])) / HZ; } catch { return null; } }, rss = (pid) => { try { return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024; } catch { return 0; } };
const apiPids = (arg("pid", "") || "").split(",").filter(Boolean), busyAll = () => { try { const f = readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/).slice(1).map(Number); return { idle: f[3] + f[4], all: f.reduce((a, b) => a + b, 0) }; } catch { return null; } };
const seen = new Map(), usage = { api: [], db: [], mem: [], machine: [] }; let last = null;
async function sample() {
  const now = performance.now(), pids = (await db.query("SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()")).rows.map((r) => r.pid), used = (list) => list.reduce((a, pid) => { const c = cpuOf(pid), before = seen.get(pid); if (c === null) return a; seen.set(pid, c); return before === undefined ? a : a + c - before; }, 0);
  const api = used(apiPids), pgs = used(pids), m = busyAll();
  if (last && measuring) { const s = (now - last.now) / 1000; usage.api.push(api / s); usage.db.push(pgs / s); usage.mem.push(apiPids.reduce((a, p) => a + rss(p), 0)); if (m && last.m) usage.machine.push(1 - (m.idle - last.m.idle) / (m.all - last.m.all)); }
  last = { now, m };
}

// ── go ──
const share = (role) => ({ RECEPTIONIST: 24, DOCTOR: 24, PHARMACIST: 12, NURSE: 14, CASHIER: 6, LAB_TECH: 8, PATHOLOGIST: 3, ADMIN: 2, OWNER: 1 })[role] ?? 1;
const hospital = logins.filter((l) => !l.clinic), clinics = logins.filter((l) => l.clinic && l.role !== "OWNER"), weight = Object.values(Object.groupBy(hospital, (l) => l.role)).reduce((a, xs) => a + share(xs[0].role), 0);
const inHospital = STAFF - Math.min(clinics.length, Math.floor(STAFF * 0.4)); // 40% of the people are at the clinics
const cast = [...Object.values(Object.groupBy(hospital, (l) => l.role)).flatMap((xs) => xs.slice(0, Math.max(1, Math.round((inHospital * share(xs[0].role)) / weight)))), ...clinics].slice(0, STAFF);
console.log(`signing in ${cast.length} staff, ${SCREENS} waiting-room screens and ${PATIENTS} patients…`);
const signIn = async (l, i) => { const from = `10.${i >> 8}.${i & 255}.7`, r = await send("POST", "/auth/login", { from, body: { email: l.login, password: l.password } }); if (r.status !== 200) throw new Error(`${l.login} could not sign in: ${r.status} ${JSON.stringify(r.body)}`); return { ...l, from, id: r.body.user.id, token: r.body.token }; };
const batch = async (xs, fn) => { const out = []; for (let i = 0; i < xs.length; i += 8) out.push(...(await Promise.all(xs.slice(i, i + 8).map((x, k) => fn(x, i + k))))); return out; };
const people = await batch(cast, signIn), boards = await batch(Array.from({ length: SCREENS }, (_, i) => (i < SCREENS / 3 ? hospital.filter((l) => l.role === "RECEPTIONIST") : logins.filter((l) => l.clinic && l.role === "RECEPTIONIST"))).map((xs, i) => xs[i % xs.length]), (l, i) => signIn(l, 5000 + i));
for (const [tenantId, w] of places) {
  const here = (sql, ...params) => each(sql, params, [tenantId]);
  w.doctors = (await here("SELECT identity_id FROM hms.doctor_profiles WHERE tenant_id = ANY($1) AND identity_id = ANY($2)", people.filter((p) => p.role === "DOCTOR").map((p) => p.id))).map((r) => r.identity_id);
  w.medicines = await here(`SELECT DISTINCT m.id, m.name, m.price_paise AS "pricePaise" FROM hms.medicines m JOIN hms.stock_batches b ON b.tenant_id = m.tenant_id AND b.medicine_id = m.id WHERE m.tenant_id = ANY($1) AND m.name LIKE 'Daymed%' AND b.qty_on_hand > 500`);
  w.tests = (await here("SELECT id FROM hms.lab_tests WHERE tenant_id = ANY($1) AND active AND price_paise > 0 ORDER BY code LIMIT 6")).map((r) => r.id);
  w.branchId = (await here("SELECT id FROM hms.branches WHERE tenant_id = ANY($1) AND is_main"))[0].id;
}
const big = [hospital[0].tenantId], ward = places.get(big[0]), desk = people.find((p) => p.role === "RECEPTIONIST" && !p.clinic), beds = await each("SELECT id FROM hms.beds WHERE tenant_id = ANY($1) AND status = 'AVAILABLE' AND active LIMIT 70", [], big), sick = await each("SELECT id FROM hms.patients p WHERE tenant_id = ANY($1) AND patient_no LIKE 'VOL-%' AND NOT EXISTS (SELECT 1 FROM hms.admissions a WHERE a.tenant_id = p.tenant_id AND a.patient_id = p.id) ORDER BY id DESC LIMIT 70", [], big);
for (const [i, b] of beds.entries()) { const a = await step("admit", desk, "POST", "/ipd/admissions", { patientId: sick[i].id, bedId: b.id, doctorId: any(ward.doctors), reason: "Made-up stay" }); if (a) ward.admitted.push(a.id); }
ward.admitted.push(...(await each("SELECT id FROM hms.admissions WHERE tenant_id = ANY($1) AND status = 'ADMITTED' LIMIT 100", [], big)).map((r) => r.id).filter((id) => !ward.admitted.includes(id)));
const phones = await batch(Array.from({ length: PATIENTS }), async (_, i) => { const from = `10.99.${i}.7`, phone = `6${String(700_000_000 + n(0, 99_999_999))}`, t = TENANTS[i % 5], a = await send("POST", "/patient/otp/request", { from, body: { phone } }), b = await send("POST", "/patient/otp/verify", { from, body: { phone, code: a.body?.devCode } }); if (b.status !== 200) throw new Error(`a patient could not sign in: ${JSON.stringify(b.body)}`); const p = { from, token: b.body.token, tenantId: t }; await send("POST", `/patient/hospitals/${t}/join`, { ...p, body: { fullName: `Phone ${ONE} ${i}`, gender: "FEMALE", ageYears: 30 } }); return p; });
const gapBefore = await stockGap(), started = (await db.query("SELECT now() AS t")).rows[0].t;
console.log(`${people.length} people at work for ${seconds} s…`);
bad.clear(); refused.clear(); measuring = true; await sample(); const t0 = performance.now(), ticker = setInterval(() => void sample().catch(() => undefined), 5000); setTimeout(() => { stop = true; }, seconds * 1000);
const loop = async (fn, p) => { await think(0, 15); while (!stop) { await fn(p, places.get(p.tenantId)); if (!stop) await think(1, 4); } };
await Promise.all([...people.flatMap((p) => [loop(WORK[p.role], p), beat("bell", p, "/inbox", 30_000), ...(p.role === "RECEPTIONIST" ? [beat("home screen", p, "/analytics/overview", 15_000)] : p.role === "LAB_TECH" ? [beat("laboratory list", p, "/lab/orders", 20_000)] : p.role === "PHARMACIST" ? [beat("pharmacy dashboard", p, "/pharmacy/dashboard", 60_000)] : [])]), ...boards.map((b) => beat("waiting-room screen", b, arg("board", "/analytics/overview"), 4_000)), ...phones.map((p) => loop(phone, p))]);
measuring = false; clearInterval(ticker); const lasted = (performance.now() - t0) / 1000; await sleep(1000);

// ── the report ──
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; }, f = (x, w = 8) => String(Math.round(x)).padStart(w), all = [...took.values()].flat(), mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
console.log(`\n${"action".padEnd(30)}   count     p50     p95     p99     max (ms)`);
for (const [name, xs] of [...took].sort((a, b) => q(b[1], 0.95) - q(a[1], 0.95))) console.log(`${name.padEnd(30)}${f(xs.length)}${f(q(xs, 0.5))}${f(q(xs, 0.95))}${f(q(xs, 0.99))}${f(Math.max(...xs))}`);
console.log(`${"ALL".padEnd(30)}${f(all.length)}${f(q(all, 0.5))}${f(q(all, 0.95))}${f(q(all, 0.99))}${f(Math.max(...all))}\n\n${(all.length / lasted).toFixed(0)} requests a second for ${lasted.toFixed(0)} s`);
if (usage.api.length) console.log(`API: ${(100 * mean(usage.api)).toFixed(0)}% of one core on average, ${(100 * Math.max(...usage.api)).toFixed(0)}% at most; memory ${f(mean(usage.mem.slice(0, 5)), 0)} MB at the start, ${f(mean(usage.mem.slice(-5)), 0)} MB at the end, ${f(Math.max(...usage.mem), 0)} MB at most\nPostgreSQL (this database): ${(100 * mean(usage.db)).toFixed(0)}% of one core on average, ${(100 * Math.max(...usage.db)).toFixed(0)}% at most\nThe whole computer: ${(100 * mean(usage.machine)).toFixed(0)}% busy on average (${execFileSync("nproc").toString().trim()} cores)`);
if (refused.size) console.log(`\nanswered with "no" (409):\n${[...refused].sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${v} × ${k}`).join("\n")}`);
console.log(bad.size ? `\nERRORS:\n${[...bad].sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${v} × ${k}`).join("\n")}` : "\nno errors");
let wrong = 0; const line = (what, k) => { if (k) wrong++; console.log(`${k ? "WRONG " : "ok    "} ${what}: ${k}`); };
console.log("\nthe books afterwards");
for (const [what, k] of await books(started)) line(what, k);
const gapAfter = await stockGap(); line("batches whose stock moved without the ledger", [...gapAfter].filter(([id, g]) => gapBefore.get(id) !== g).length);
const kept = new Map((await each("SELECT invoice_id, sum(amount_paise) AS s FROM hms.payments WHERE tenant_id = ANY($1) AND received_at >= $2 GROUP BY 1", [started])).map((r) => [r.invoice_id, Number(r.s)])), told = new Map(); for (const p of paid) told.set(p.id, (told.get(p.id) ?? 0) + p.amountPaise);
line(`payments the desk was told are saved and are not (of ${paid.length})`, [...told].filter(([id, s]) => (kept.get(id) ?? 0) < s).length); line("payments in the database that nobody was told about", [...kept].filter(([id, s]) => (told.get(id) ?? 0) !== s).length);
const units = new Map((await each("SELECT dispense_id, sum(qty) AS s FROM hms.dispense_lines l JOIN hms.dispenses d ON d.tenant_id = l.tenant_id AND d.id = l.dispense_id WHERE d.tenant_id = ANY($1) AND d.created_at >= $2 GROUP BY 1", [started])).map((r) => [r.dispense_id, Number(r.s)])); line(`sales with another quantity than was asked (of ${sold.length})`, sold.filter((s) => units.get(s.id) !== s.units).length);
await db.end(); agent.destroy(); process.exit(bad.size || wrong ? 1 : 0);

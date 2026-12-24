import { CHECKLIST, type Phase } from "@hms/clinical-safety/surgery";
import type { Patient, Stage } from "./hospital";
import { MEENA, PICTURES, RAMESH, type Role } from "./data";
import { specimen } from "./papers";
import { DAY, MIN } from "./world";

/** The people a salesperson talks about: who is in a bed, in the emergency department, in the queue, and what is waiting for whom. Times are counted back from "now". */
export async function story(s: Stage) {
  const { w, now, r, T, on, plan, visit, lab, pay, due, careful, backInTheQueue, byNo, take, weekdayNear, general, rooms, fee, test, med, refOf, kamala } = s, { send, staff, raw, upload } = w;
  const id = (k: Role) => staff[k].id, iso = (at: number) => new Date(at).toISOString(), picture = (k: string) => PICTURES.find((p) => p.key === k)!, ago = (m: number) => now - m * MIN;
  const paper = (at: number, who: () => Patient, kind: string, title: string, lines: string[], by: Role = "NISHA") => plan(at, async () => { const p = who(); return upload(by, p.id, { kind, title: `${title} (specimen)`, name: `${title.toLowerCase().replace(/[^a-z]+/g, "-")}.pdf`, bytes: await specimen(title, p.name, lines) }); });
  const billOf = async (admissionId: string) => (await raw((tx) => tx.admission.findUniqueOrThrow({ where: { id: admissionId } }))).invoiceId!;

  // ── stays ──
  interface Stay { n: number; doctor: Role; from: number; bed: string; reason: string; diagnosis: string; leaves?: number; expected?: string; deposit?: number; er?: () => Promise<string>; rounds: string[]; orders?: string[]; temp: number; bp: [number, number]; spo2: number; charges?: [string, number][]; bill?: "WAITS" | { settle: boolean }; summary?: { course: string; treatment: string; advice: string };
    /** What the ward gives: the medicine, the dose, and the times of day; without times it is given when needed, for what is said last. */ meds?: [string, string, string[], string?][] }
  const stays = new Map<number, string>();
  /** One set of readings, complete, so that it has a score. When the score calls somebody, the doctor comes within minutes and writes down what was done. */
  const observe = (x: Stay, at: number, who: Role, better: number) => {
    const temp = x.temp - (x.temp - 36.8) * better, spo2 = Math.min(99, Math.round(x.spo2 + (98 - x.spo2) * better)), oxygen = spo2 < 94;
    plan(at, async () => {
      const stayId = stays.get(x.n)!;
      await send(who, "POST", `/ipd/admissions/${stayId}/notes`, { kind: "VITALS", ...(byNo(x.n).gender === "FEMALE" && byNo(x.n).age < 56 ? { pregnant: false } : {}), vitals: { temperatureC: Number(temp.toFixed(1)), pulse: Math.round(74 + (temp - 36.8) * 12 + r.int(-3, 3)), systolic: x.bp[0] + r.int(-5, 5), diastolic: x.bp[1] + r.int(-4, 4), spo2, respRate: 16 + r.int(0, 3), oxygen, ...(oxygen ? { oxygenLitres: 2 } : {}), acvpu: "A", painScore: Math.round((1 - better) * 4) } });
      const alert = await raw((tx) => tx.deteriorationAlert.findFirst({ where: { admissionId: stayId, status: "OPEN" } }));
      if (alert) plan(at + 9 * MIN, () => send(x.doctor, "POST", `/ipd/alerts/${alert.id}/acknowledge`, { action: oxygen ? "Seen at the bedside. Oxygen at 2 litres, treatment goes on, readings again in an hour." : "Seen at the bedside. Fluids and fever medicine given, readings again in an hour." }));
    });
  };
  /** The medicine chart: what the doctor ordered, and each dose as the nurse on duty gave it. */
  const medicate = (x: Stay) => plan(x.from + 25 * MIN, async () => {
    for (const [key, dose, times, prn] of x.meds ?? []) {
      const m = med[key]!, o = await careful(x.doctor, `/ipd/admissions/${stays.get(x.n)}/medicines`, { medicineId: m.id, name: m.name, dose, route: "By mouth", ...(prn ? { kind: "PRN", prnReason: prn, prnMaxPerDay: 4, prnGapMinutes: 240 } : { kind: "REGULAR", times }) }, "overrides") as { id: string };
      for (let d = Math.floor((x.from - T(0, 0)) / DAY); d <= 0; d++) for (const t of times) {
        const due = T(d, Number(t.slice(0, 2)), Number(t.slice(3))), late = Date.now() + 5 * MIN;
        if (due > late && due + 12 * MIN < now) plan(due + r.int(2, 12) * MIN, () => send(t >= "08:00" && t < "20:00" ? "NISHA" : "NAVEEN", "POST", `/ipd/medicines/${o.id}/doses`, { outcome: "GIVEN", dueAt: iso(due) }));
      }
      if (prn && now - x.from > 9 * 60 * MIN) plan(x.from + 6 * 60 * MIN, () => send("NAVEEN", "POST", `/ipd/medicines/${o.id}/doses`, { outcome: "GIVEN" }));
    }
  });
  /** A stay from the bed to the final bill, with readings three times a day and a round every morning. Someone getting better shows it in the figures. */
  const stay = (x: Stay) => {
    plan(x.from, async () => {
      const p = byNo(x.n), a = await send("RAVI", "POST", "/ipd/admissions", { patientId: p.id, bedId: x.bed, doctorId: id(x.doctor), reason: x.reason, provisionalDiagnosis: x.diagnosis, ...(x.expected ? { expectedDischargeOn: x.expected } : {}) });
      stays.set(x.n, a.id);
      if (x.deposit) await send("RAVI", "POST", `/patients/${p.id}/advances`, { amountPaise: x.deposit, method: "UPI", ...refOf("UPI"), notes: "Deposit at admission" });
      await send(x.doctor, "POST", `/ipd/admissions/${a.id}/notes`, { kind: "ROUND", text: x.rounds[0] });
      for (const o of x.orders ?? []) await send(x.doctor, "POST", `/ipd/admissions/${a.id}/notes`, { kind: "ORDER", text: o });
    });
    const end = x.leaves ?? now, whole = Math.max(1, end - x.from);
    let round = 1;
    for (let d = Math.floor((x.from - T(0, 0)) / DAY); d <= 0; d++) {
      for (const [hh, who] of [[7, "NAVEEN"], [14, "NISHA"], [21, "NAVEEN"]] as const) {
        const at = T(d, hh, r.int(0, 25)); if (at <= x.from + 10 * MIN || at >= end) continue;
        observe(x, at, who, (at - x.from) / whole);
      }
      const at = T(d, 9, r.int(5, 40));
      if (at > x.from + 60 * MIN && at < end && round < x.rounds.length) { const text = x.rounds[round++]!; plan(at, () => send(x.doctor, "POST", `/ipd/admissions/${stays.get(x.n)}/notes`, { kind: "ROUND", text })); plan(at + 25 * MIN, () => send("RAVI", "POST", `/ipd/admissions/${stays.get(x.n)}/charges`, { items: [{ feeItemId: fee["IPD_VISIT"], quantity: 1 }] })); }
    }
    if (x.charges) plan(Math.min(x.from + 5 * 60 * MIN, end - 15 * MIN), () => send("RAVI", "POST", `/ipd/admissions/${stays.get(x.n)}/charges`, { items: x.charges!.map(([code, quantity]) => ({ feeItemId: fee[code], quantity })) }));
    medicate(x);
    if (!x.leaves) { if (now - x.from > 30 * MIN) observe(x, now - r.int(12, 28) * MIN, "NISHA", 1); return; }
    plan(x.leaves, () => send(x.doctor, "POST", `/ipd/admissions/${stays.get(x.n)}/discharge`, { type: "RECOVERED", billLater: true, summary: { diagnosis: x.diagnosis, condition: "Stable", ...x.summary, followUpOn: on(Math.round((x.leaves! - now) / DAY) + 7) } }));
    plan(x.leaves + 20 * MIN, async () => { const bed = (await raw((tx) => tx.bed.findFirst({ where: { id: x.bed } })))!; if (bed.status === "CLEANING") await send("NISHA", "PATCH", `/ipd/beds/${x.bed}`, { status: "AVAILABLE" }); });
    if (x.bill === "WAITS" || !x.bill) return;
    const { settle } = x.bill;
    plan(x.leaves + 40 * MIN, async () => { await send("RAVI", "POST", `/ipd/admissions/${stays.get(x.n)}/bill`, {}); const d = await due(await billOf(stays.get(x.n)!)); if (settle && d.duePaise > 0) await pay(d, "CARD"); });
  };

  // In a bed now
  stay({ n: 10, doctor: "DEV", from: T(-2, 11, 20), bed: general[0]!, reason: "Cough, fever and breathlessness", diagnosis: "Pneumonia", expected: on(2), temp: 39.1, bp: [132, 82], spo2: 92, rounds: ["Admitted from the clinic. Crepitations at the right base. Oxygen by mask, antibiotic by drip.", "Breathing easier. Fever lower. Continue.", "Eating well. Oxygen stopped this morning. Change to tablets tomorrow if the fever stays away."], orders: ["Oxygen to keep the reading above 94", "Chest physiotherapy twice a day"], charges: [["S_NEBULISATION", 3], ["S_INJECTION_GIVEN", 4]], meds: [["azith", "500 mg", ["10:00"]], ["para", "500 mg", ["08:00", "14:00", "20:00"]], ["cough", "10 ml", [], "Cough that keeps him awake"]] });
  stay({ n: 14, doctor: "SUREN", from: T(-1, 8, 10), bed: general[1]!, reason: "Planned hernia operation", diagnosis: "Inguinal hernia, right", expected: on(1), temp: 37.2, bp: [122, 78], spo2: 98, rounds: ["Seen before the operation. Fit for surgery. Consent signed.", "First day after the operation. Wound clean, walking in the ward, passing urine."], orders: ["Nothing by mouth until told"], meds: [["para", "500 mg", ["08:00", "14:00", "20:00"]], ["panto", "40 mg", ["07:00"]]] });
  stay({ n: 19, doctor: "DEV", from: T(-6, 16, 30), bed: general[2]!, reason: "Red, swollen leg with fever", diagnosis: "Cellulitis of the left leg, with diabetes", expected: on(2), deposit: 1_000_000, temp: 38.8, bp: [146, 88], spo2: 97, rounds: ["Redness up to mid-calf, marked with a pen. Antibiotic by drip, sugar checked before meals.", "Redness has not spread. Sugar still high.", "Swelling less. Moved to a private room at the family's request.", "Fever gone. Dressing daily.", "Redness halved. Walking to the bathroom.", "Continue two more days, then home."], orders: ["Leg raised on two pillows", "Sugar before breakfast, lunch and dinner"], charges: [["S_WOUND_DRESSING", 5], ["S_INJECTION_GIVEN", 10]], meds: [["azith", "500 mg", ["10:00"]], ["metf", "500 mg", ["08:00", "20:00"]], ["para", "500 mg", [], "Pain in the leg"]] });
  plan(T(-3, 17), () => send("NISHA", "POST", `/ipd/admissions/${stays.get(19)}/transfer`, { bedId: rooms[0], reason: "Family asked for a private room" }));
  plan(T(-3, 17, 20), () => send("NISHA", "PATCH", `/ipd/beds/${general[2]}`, { status: "AVAILABLE" }));
  stay({ n: 3, doctor: "DEV", from: T(-3, 13), bed: general[3]!, reason: "High fever and weakness", diagnosis: "Dengue fever, no warning signs", expected: on(1), deposit: 800_000, temp: 39.4, bp: [104, 68], spo2: 98, rounds: ["Fever for four days, no bleeding. Fluids by mouth and drip, counts every day.", "Counts steady. Fever coming down.", "Eating better, no pain in the stomach.", "Fever gone since yesterday. Home tomorrow if the count rises."], orders: ["Record what she drinks and passes"], meds: [["ors", "1 sachet in a litre of water", ["09:00", "13:00", "18:00"]], ["para", "500 mg", [], "Fever above 38.5 °C"]] });
  stay({ n: 34, doctor: "SUREN", from: T(-1, 18, 15), bed: rooms[1]!, reason: "Planned gall bladder operation", diagnosis: "Gall stones", expected: on(2), deposit: 2_000_000, temp: 36.9, bp: [134, 84], spo2: 98, rounds: ["Seen this evening. Operation tomorrow. Nothing by mouth after midnight."], meds: [["panto", "40 mg", ["07:00"]]] });
  stay({ n: 26, doctor: "DEV", from: ago(38), bed: general[4]!, reason: "Chest pain since this morning", diagnosis: "Chest pain, under observation", temp: 36.9, bp: [158, 96], spo2: 96, rounds: ["Pain settled. First ECG unchanged. Watch, repeat ECG and bloods in six hours."], orders: ["Monitor, repeat ECG after six hours"], charges: [["S_ECG", 1]] });
  for (const [hours, direction, kind, ml] of [[9, "IN", "ORAL", 300], [8, "OUT", "URINE", 250], [6, "IN", "ORAL", 400], [5, "OUT", "URINE", 350], [3, "IN", "ORAL", 250], [2, "OUT", "URINE", 300]] as const) plan(ago(hours * 60 - 7), () => send(ago(hours * 60 - 7) < T(0, 8) ? "NAVEEN" : "NISHA", "POST", `/ipd/admissions/${stays.get(3)}/fluids`, { direction, kind, ml }));
  for (const [n, situation, watchFor, toDo] of [[10, "Pneumonia, getting better. Off oxygen since the morning round, eating well.", "Fever, or saturation below 94", "Readings at 9 pm, tablets at 8 pm"], [19, "Leg infection, redness halved. Sugar before every meal.", "Redness past the pen mark", "Sugar before dinner"]] as const) plan(ago(65), () => send("NISHA", "POST", `/ipd/admissions/${stays.get(n)}/handovers`, { shift: "MORNING", situation, watchFor, toDo }));
  // Sent home this morning; the bill is still to be made
  stay({ n: 13, doctor: "DEV", from: T(-4, 10, 40), leaves: T(0, 9, 45), bed: general[5]!, reason: "Loose motions and weakness", diagnosis: "Gastroenteritis with dehydration, recovered", deposit: 500_000, temp: 38.1, bp: [106, 66], spo2: 98, rounds: ["Dry tongue, fast pulse. Fluids by drip.", "Passing urine, drinking well.", "Drip stopped.", "Eating normally."], charges: [["S_INJECTION_GIVEN", 3]], bill: "WAITS", summary: { course: "Improved with fluids over three days.", treatment: "Fluids by drip, then by mouth.", advice: "ORS after any loose motion, boiled water." } });
  // Gone home earlier
  stay({ n: 4, doctor: "DEV", from: T(-24, 12), leaves: T(-20, 11), bed: rooms[2]!, reason: "Breathlessness and cough", diagnosis: "Flare of chronic bronchitis", temp: 38, bp: [138, 84], spo2: 90, rounds: ["Wheeze on both sides. Nebuliser and oxygen.", "Better. Sleeping through the night.", "Off oxygen.", "Ready to go home."], charges: [["S_NEBULISATION", 9]], bill: { settle: false }, summary: { course: "Settled with nebulisers and antibiotics.", treatment: "Nebulisers, antibiotics, oxygen for two days.", advice: "No smoking. Inhaler as shown." } });
  stay({ n: 18, doctor: "SUREN", from: T(-13, 9), leaves: T(-10, 12), bed: general[0]!, reason: "Pain in the lower right side of the stomach", diagnosis: "Appendicitis, operated", temp: 38.3, bp: [126, 80], spo2: 98, rounds: ["Tender on the right. Operation today.", "Day one after the operation. Taking fluids.", "Eating. Wound clean."], charges: [["S_WOUND_DRESSING", 2]], bill: { settle: false }, summary: { course: "Uneventful recovery.", treatment: "Appendix removed.", advice: "Light work for three weeks. Stitches out after a week." } });
  stay({ n: 28, doctor: "DEV", from: T(-29, 15), leaves: T(-27, 11), bed: general[3]!, reason: "Giddiness and a fall", diagnosis: "Low blood pressure from medicines, corrected", temp: 36.8, bp: [98, 62], spo2: 97, rounds: ["No injury. Tablets reviewed.", "Steady on his feet."], bill: { settle: true }, summary: { course: "Settled after the tablets were changed.", treatment: "Tablets changed, fluids.", advice: "Rise slowly. Check the pressure weekly." } });
  stay({ n: 8, doctor: "DEV", from: T(-9, 14), leaves: T(-7, 11), bed: general[6]!, reason: "High fever", diagnosis: "Typhoid fever", temp: 39.6, bp: [116, 74], spo2: 98, rounds: ["Fever for a week. Cultures sent out.", "Fever lower."], charges: [["S_INJECTION_GIVEN", 4]], bill: { settle: false }, summary: { course: "Fever came down on the second day.", treatment: "Antibiotic by drip, then tablets.", advice: "Finish the tablets. Boiled water." } });

  // Ordinary stays of the past weeks, paid on the day they left
  for (const [n, from, days, bed, reason, diagnosis, temp, doctor] of [
    [5, -57, 3, 2, "Fever and body ache", "Viral fever", 38.9, "DEV"], [6, -51, 2, 4, "Stomach pain", "Gastritis", 37, "DEV"], [7, -45, 4, 1, "Breathlessness", "Asthma, flare", 37.4, "DEV"], [9, -38, 3, 5, "Fever with chills", "Malaria", 39.5, "DEV"],
    [11, -27, 4, 1, "Cough and fever", "Chest infection", 38.8, "DEV"], [12, -23, 3, 2, "Burning urine and fever", "Kidney infection", 39, "DEV"], [15, -19, 4, 4, "Loose motions", "Gastroenteritis", 38, "DEV"], [16, -16, 3, 1, "Swollen, painful knee", "Joint infection, drained", 38.4, "SUREN"],
    [17, -14, 5, 5, "Fever and weakness", "Dengue fever, no warning signs", 39.2, "DEV"], [20, -11, 3, 2, "High sugar and vomiting", "Diabetes out of control", 37.2, "DEV"], [22, -9, 4, 1, "Cough and breathlessness", "Pneumonia", 38.9, "DEV"], [23, -5, 3, 7, "Severe headache", "High blood pressure", 36.9, "DEV"],
  ] as const) {
    plan(T(from + days + 3, 7), async () => backInTheQueue(n));
    stay({ n, doctor, from: T(from, 11 + (n % 5), 10), leaves: T(from + days, 10, n * 2), bed: general[bed]!, reason, diagnosis, temp, bp: [118 + (n % 5) * 6, 74 + (n % 5) * 3], spo2: n % 2 ? 97 : 95, rounds: ["Seen on admission. Treatment started.", "Better than yesterday.", "Eating and walking.", "Ready to go home tomorrow."], charges: [["S_INJECTION_GIVEN", 3 + (n % 4)]], bill: { settle: true }, summary: { course: "Recovered as expected.", treatment: "As charted.", advice: "Rest for a week. Come back at once if the fever returns." } });
  }

  // ── insurance ──
  const claims = new Map<string, string>();
  const claim = (key: string, at: number, n: number, payerId: string, policyNo: string, ask: number, diagnosis: string, kind: "CASHLESS" | "REIMBURSEMENT" = "CASHLESS") => plan(at, async () => {
    const p = byNo(n), policy = await send("ISHA", "POST", `/patients/${p.id}/policies`, { payerId, policyNo, holderName: p.name, relationship: "SELF", validFrom: on(-200), validUntil: on(160), sumInsuredPaise: 50_000_000, roomRentLimitPaise: 400_000 });
    const card = await upload("ISHA", p.id, { kind: "INSURANCE", title: "Insurance card (specimen)", name: "insurance-card.pdf", bytes: await specimen("Insurance card", p.name, [`Policy ${policyNo}`, "Sum insured: Rs 5,00,000"]) });
    const c = await send("ISHA", "POST", "/insurance/claims", { patientId: p.id, payerId, policyId: policy.id, admissionId: stays.get(n), kind, diagnosis, ...(kind === "CASHLESS" ? { preauthRequestedPaise: ask } : { invoiceId: await billOf(stays.get(n)!) }) });
    claims.set(key, c.id);
    if (payerId === s.insurer) await send("ISHA", "POST", `/insurance/claims/${c.id}/documents`, { documentIds: [card.id], checklistKey: "insurance-card" });
  });
  const act = (key: string, at: number, body: (due: { totalPaise: number }) => object) => plan(at, async () => {
    const c = await raw((tx) => tx.claim.findUniqueOrThrow({ where: { id: claims.get(key)! }, include: { invoice: true, admission: true } })), bill = c.invoice ?? (c.admission?.invoiceId ? await raw((tx) => tx.invoice.findUniqueOrThrow({ where: { id: c.admission!.invoiceId! } })) : null);
    return send("ISHA", "POST", `/insurance/claims/${c.id}/act`, body({ totalPaise: bill?.totalPaise ?? 0 }));
  });
  claim("paid", T(-24, 13), 4, s.insurer, "DEMO-POL-0001", 3_000_000, "Flare of chronic bronchitis");
  act("paid", T(-24, 16), () => ({ action: "approve_preauth", amountPaise: 3_000_000, preauthNo: "DEMO-PA-101" }));
  act("paid", T(-19, 11), () => ({ action: "submit", payerClaimNo: "DEMO-CL-9001", missingReason: "Sent by courier" }));
  act("paid", T(-12, 12), (b) => ({ action: "approve", amountPaise: b.totalPaise }));
  act("paid", T(-5, 12), (b) => ({ action: "settle", amountPaise: b.totalPaise - Math.round(b.totalPaise * 0.1), tdsPaise: Math.round(b.totalPaise * 0.1), reference: "DEMOUTR0001", receivedOn: on(-5) }));
  claim("cut", T(-13, 10), 18, s.tpa, "DEMO-POL-0002", 4_000_000, "Appendicitis");
  act("cut", T(-13, 12), () => ({ action: "approve_preauth", amountPaise: 3_500_000, preauthNo: "DEMO-PA-102" }));
  act("cut", T(-9, 12), () => ({ action: "submit", payerClaimNo: "DEMO-CL-9002" }));
  act("cut", T(-4, 15), (b) => ({ action: "approve", amountPaise: b.totalPaise - 120_000, reasons: [{ amountPaise: 120_000, reason: "Dressing material not payable" }] }));
  claim("open", T(-2, 12), 10, s.insurer, "DEMO-POL-0003", 2_500_000, "Pneumonia");
  act("open", T(-2, 17), () => ({ action: "approve_preauth", amountPaise: 2_000_000, preauthNo: "DEMO-PA-103" }));
  claim("asked", T(-1, 12), 19, s.tpa, "DEMO-POL-0004", 3_000_000, "Cellulitis with diabetes");
  act("asked", T(-1, 16), () => ({ action: "query", note: "Please send the sugar chart of the last three days", dueOn: on(0), assignTo: id("ISHA") }));
  claim("refused", T(-26, 12), 28, s.insurer, "DEMO-POL-0005", 0, "Giddiness", "REIMBURSEMENT");
  act("refused", T(-25, 12), () => ({ action: "submit", missingReason: "Patient will bring it" }));
  act("refused", T(-15, 12), () => ({ action: "reject", note: "Stay shorter than the policy asks for" }));

  // ── a company that pays for its people ──
  plan(T(-20, 11), async () => {
    const mine = [byNo(8), ...s.others().filter((p) => !p.child).slice(0, 2)];
    const members = await send("ISHA", "POST", `/companies/${s.mill}/members`, { members: mine.map((p, i) => ({ employeeNo: `UM-${101 + i}`, fullName: p.name, patientId: p.id, entitlement: i ? "General ward" : "Private room" })) });
    for (const [i, p] of mine.slice(1).entries()) await send("RAVI", "POST", `/companies/${s.mill}/bills`, { patientId: p.id, memberId: members[i + 1].id, lines: [{ kind: "CONSULTATION", description: "Yearly check, consultation", unitPaise: 40_000 }, { feeItemId: fee["S_ECG"], description: "ECG" }], payment: { method: "CASH" } });
  });
  plan(T(-7, 13), async () => send("RAVI", "POST", `/invoices/${await billOf(stays.get(8)!)}/company`, { accountId: s.mill, memberId: (await raw((tx) => tx.companyMember.findFirstOrThrow({ where: { patientId: byNo(8).id } }))).id }));
  plan(T(-7, 13, 20), async () => { const d = await due(await billOf(stays.get(8)!)), c = await raw((tx) => tx.companyCharge.findFirstOrThrow({ where: { invoiceId: d.id } })); const own = d.duePaise - c.sharePaise; if (own > 0) await send("RAVI", "POST", `/invoices/${d.id}/payments`, { amountPaise: own, method: "UPI", ...refOf("UPI") }); });
  plan(T(-6, 12), () => send("ISHA", "POST", `/companies/${s.mill}/statements`, { from: on(-30), to: on(-7) }));
  plan(T(-2, 15), async () => { const st = await raw((tx) => tx.companyStatement.findFirstOrThrow({ include: { lines: true } })); const small = st.lines.map((l) => l.amountPaise).sort((a, b) => a - b)[0]!; await send("ISHA", "POST", `/companies/${s.mill}/receipts`, { amountPaise: small, method: "BANK_TRANSFER", reference: "DEMOUTR0002", receivedOn: on(-2) }); });

  // ── theatre ──
  const surgery = (o: { n?: number; who?: () => Patient; procedure: string; at: number; minutes: number; room: string; anaesthesia: string; outcome?: string; stop?: "BOOKED" | "IN_PROGRESS" | "POSTPONED"; charges?: boolean; paid?: boolean; booked?: number; onStay?: boolean }) => {
    let sid = "";
    plan(o.booked ?? o.at - 20 * 60 * MIN, async () => { const p = o.who ? o.who() : byNo(o.n!); sid = (await send("SUREN", "POST", "/ot/surgeries", { theatreId: o.room, patientId: p.id, procedure: o.procedure, surgeonId: id("SUREN"), anaesthetistId: id("ANIKA"), start: iso(o.at), end: iso(o.at + o.minutes * MIN), ...(o.onStay && stays.get(o.n!) ? { admissionId: stays.get(o.n!) } : {}) })).id; });
    if (o.stop === "POSTPONED") return plan(ago(95), () => send("SUREN", "POST", `/ot/surgeries/${sid}/act`, { action: "postpone", notes: "Fever this morning, new date to be fixed" }));
    if (o.stop === "BOOKED") return;
    // The nurse runs the safety checklist with the team: before anaesthesia, before the first cut, and before the patient leaves.
    const stop = (phase: Phase) => async () => { const allergic = (await raw((tx) => tx.surgery.findUniqueOrThrow({ where: { id: sid }, include: { patient: { select: { allergies: true } } } }))).patient.allergies.length > 0; return send("NISHA", "POST", `/ot/surgeries/${sid}/checks`, { phase, answers: Object.fromEntries(CHECKLIST[phase].items.map((i) => [i.key, i.key === "allergy" && allergic ? "YES" : (i.options?.[0]?.value ?? "YES")])) }); };
    plan(o.at - 6 * MIN, stop("SIGN_IN")); plan(o.at + 2 * MIN, stop("TIME_OUT")); if (o.stop !== "IN_PROGRESS") plan(o.at + (o.minutes - 8) * MIN, stop("SIGN_OUT"));
    plan(o.at + 4 * MIN, () => send("SUREN", "POST", `/ot/surgeries/${sid}/act`, { action: "start", anaesthesia: o.anaesthesia }));
    if (o.stop === "IN_PROGRESS") return;
    plan(o.at + (o.minutes - 5) * MIN, async () => { await send("SUREN", "POST", `/ot/surgeries/${sid}/act`, { action: "complete", outcome: o.outcome ?? "Uneventful. Bleeding minimal." }); if (o.charges) await send("ADMIN", "POST", `/ot/surgeries/${sid}/charges`, { items: ["OT_THEATRE", "OT_SURGEON", "OT_ANAESTHESIA"].map((c) => ({ feeItemId: fee[c], quantity: 1 })) }); });
    if (o.paid) plan(o.at + (o.minutes + 40) * MIN, async () => { const b = await send("RAVI", "POST", `/ot/surgeries/${sid}/bill`, {}); await pay(await due(b.id ?? b.invoice.id), "CARD"); });
  };
  // Small operations of the past weeks, home the same day
  for (const [i, [d, hh, procedure, minutes, anaesthesia]] of ([[-47, 12, "Removal of a cyst, neck", 40, "Local"], [-42, 11, "Ingrown toenail", 30, "Local"], [-37, 12, "Draining an abscess, back", 30, "Local"], [-27, 11, "Removal of a skin tag", 25, "Local"], [-24, 12, "Circumcision", 45, "General"], [-20, 11, "Removal of a cyst, wrist", 45, "Local"], [-17, 13, "Carpal tunnel release", 60, "Local"], [-10, 11, "Hydrocele repair", 75, "Spinal"], [-6, 12, "Breast lump removal", 70, "General"], [-4, 11, "Biopsy, skin", 25, "Local"]] as const).entries())
    surgery({ who: () => { const xs = s.others().filter((p) => !p.child); return xs[(i * 3 + 1) % xs.length]!; }, procedure, at: T(weekdayNear(d), hh, 15), minutes, room: i % 3 === 2 ? s.ot1 : s.ot2, anaesthesia, charges: true, paid: true });
  surgery({ n: 18, procedure: "Appendix removal, keyhole", at: T(-13, 13), minutes: 75, room: s.ot1, anaesthesia: "General", charges: true, booked: T(-13, 9, 20), onStay: true });
  surgery({ who: () => s.others()[4]!, procedure: "Removal of a small lump, back", at: T(-16, 12), minutes: 40, room: s.ot2, anaesthesia: "Local", charges: true, paid: true });
  // Done and never charged: it shows on the list of care not yet billed
  surgery({ who: () => s.others()[6]!, procedure: "Draining an abscess, arm", at: T(-2, 12), minutes: 30, room: s.ot2, anaesthesia: "Local" });
  surgery({ n: 14, procedure: "Hernia repair, right", at: T(-1, 11), minutes: 90, room: s.ot1, anaesthesia: "Spinal", booked: T(-1, 8, 40), onStay: true });
  surgery({ who: () => s.others()[7]!, procedure: "Ingrown toenail", at: T(0, 9), minutes: 40, room: s.ot2, anaesthesia: "Local", charges: true });
  surgery({ n: 34, procedure: "Gall bladder removal, keyhole", at: ago(40), minutes: 110, room: s.ot1, anaesthesia: "General", stop: "IN_PROGRESS", booked: T(-1, 18, 40), onStay: true });
  surgery({ who: () => s.others()[8]!, procedure: "Cyst removal, scalp", at: now + 100 * MIN, minutes: 40, room: s.ot2, anaesthesia: "Local", stop: "BOOKED", booked: T(-1, 17) });
  surgery({ who: () => s.others()[9]!, procedure: "Piles, banding", at: now + 160 * MIN, minutes: 45, room: s.ot2, anaesthesia: "Local", stop: "POSTPONED", booked: T(-1, 17, 10) });
  surgery({ who: () => s.others()[10]!, procedure: "Hernia repair, left", at: T(1, 10), minutes: 90, room: s.ot1, anaesthesia: "Spinal", stop: "BOOKED", booked: T(-1, 17, 20) });
  plan(T(-1, 8, 25), () => send("RAVI", "POST", `/patients/${byNo(14).id}/packages`, { packageId: s.hernia, billing: "AT_DISCHARGE", deposit: { amountPaise: 1_500_000, method: "CARD", ...refOf("CARD") } }));

  // ── emergency ──
  const er = (at: number, o: { n?: number; label?: string; complaint: string; triage: number; mode?: string; vitals?: object; seen?: number; doctor?: Role; then?: "discharge" | "refer" | "observe"; after?: number; charges?: string[]; admit?: number }) => {
    let vid = "";
    plan(at, async () => { vid = (await send("NISHA", "POST", "/er/visits", { ...(o.n ? { patientId: byNo(o.n).id } : { patientLabel: o.label }), complaint: o.complaint, triage: o.triage, arrivalMode: o.mode ?? "WALK_IN", ...(o.vitals ? { vitals: o.vitals } : {}) })).id; });
    if (o.seen === undefined) return;
    const doctor = o.doctor ?? "DEV", seen = at + o.seen * MIN;
    plan(seen, () => send(doctor, "POST", `/er/visits/${vid}/act`, { action: "see", doctorId: id(doctor) }));
    if (o.then) plan(seen + (o.after ?? 45) * MIN, () => send(doctor, "POST", `/er/visits/${vid}/act`, { action: o.then, charges: (o.charges ?? []).map((c) => ({ feeItemId: fee[c], quantity: 1 })) }));
    // Most pay at the desk before they leave.
    if (o.then && o.then !== "observe" && (o.charges ?? []).length !== 0 && r.chance(0.75)) plan(seen + (o.after ?? 45) * MIN + 6 * MIN, async () => { const c = await raw((tx) => tx.careCharge.findFirst({ where: { erVisitId: vid, invoiceId: { not: null } } })); if (c) { const d = await due(c.invoiceId!); if (d.duePaise > 0) await pay(d); } });
    if (o.admit) plan(o.admit, () => send("NISHA", "POST", `/er/visits/${vid}/act`, { action: "admit", admissionId: stays.get(o.n!) }));
  };
  for (const [i, [d, hh, label, complaint, triage]] of ([[-28, 19, "Adult, cut on the hand", "Cut from a kitchen knife", 4], [-23, 11, "Child, bead in the nose", "Bead in the left nostril", 4], [-19, 21, "Adult, burn on the arm", "Hot oil on the forearm", 3], [-15, 9, "Adult, stomach pain", "Severe stomach pain", 3], [-11, 17, "Adult, fell from a scooter", "Grazes and a painful wrist", 3], [-8, 20, "Elder, giddiness", "Giddiness and vomiting", 3], [-5, 10, "Child, fever fit", "Short fit with fever, awake now", 2], [-3, 18, "Adult, insect sting", "Swelling after a sting", 3], [-1, 13, "Adult, sprained ankle", "Twisted the ankle", 4]] as const).entries())
    er(T(d, hh, 10 + i), { label, complaint, triage, seen: triage * 4 + r.int(0, 6), then: i === 4 ? "refer" : "discharge", charges: i % 2 ? ["S_INJECTION_GIVEN"] : ["S_WOUND_DRESSING"] });
  er(ago(75), { n: 26, complaint: "Chest pain and sweating", triage: 2, mode: "REFERRED", vitals: { systolic: 160, diastolic: 98, pulse: 104, spo2: 95 }, seen: 6, admit: ago(35) });
  er(ago(150), { label: "Adult, dust in the eye", complaint: "Something in the right eye", triage: 5, seen: 32, then: "discharge", after: 20, charges: [] });
  er(ago(74), { n: 47, complaint: "Vomiting since morning", triage: 4 }); // past the hour that level 4 allows
  er(ago(4), { label: "Unidentified man, about 40", complaint: "Found drowsy on the road", triage: 2, mode: "POLICE", vitals: { systolic: 108, diastolic: 70, pulse: 98, spo2: 96 } });
  er(ago(48), { n: 50, complaint: "Fell from a swing, painful arm", triage: 3, vitals: { pulse: 106, spo2: 99, painScore: 6 }, seen: 11, doctor: "DIYA" });
  er(ago(130), { n: 55, complaint: "Wheezing after play", triage: 3, vitals: { pulse: 118, spo2: 93 }, seen: 9, doctor: "DIYA", then: "observe", after: 25 });

  // ── today's queue: the quarters of an hour q(2) and q(4) stay free, for the patient who is booked while people watch ──
  plan(T(0, 8, 45), () => s.openTill());
  const grid = Math.floor((now - T(0, 0)) / (15 * MIN)), q = (k: number) => T(0, 0) + (grid + k) * 15 * MIN, early = T(0, 8, 50), some = (i: number) => () => s.others().filter((p) => p.last < T(-3, 0) || p.last > T(0, 0))[i] ?? s.others()[i]!;
  const grown = (i: number) => () => s.others().filter((p) => !p.child)[i]!, small = (i: number) => () => s.others().filter((p) => p.child)[i]!;
  visit(grown(11), q(-6), { picture: picture("bp"), bookAt: early }); visit(grown(12), q(-5), { picture: picture("cold"), bookAt: early }); visit(grown(13), q(-4), { picture: picture("acid"), bookAt: early, unpaid: true });
  visit(small(1), q(-6), { picture: picture("childfever"), bookAt: early }); visit(small(2), q(-4), { picture: picture("growth"), bookAt: early });
  visit(grown(14), q(-5), { picture: picture("back"), walkOut: "NO_SHOW", bookAt: early }); visit(grown(15), T(0, 20), { picture: picture("cold"), stopAt: "SCHEDULED", bookAt: early });
  plan(ago(70), async () => { const a = await send("RAVI", "POST", "/appointments", { patientId: grown(16)().id, doctorId: id("DEV"), scheduledAt: iso(q(6)), channel: "IN_PERSON", reason: "Blood pressure check" }); await send("RAVI", "PATCH", `/appointments/${a.id}`, { status: "CANCELLED" }); });
  // Meena's blood count came back far too low and nobody has answered it. Ramesh has been seen up to the diagnosis, kept as a draft: penicillin again.
  visit(() => byNo(MEENA), q(-3), { picture: picture("tired"), text: { reason: "Tired and short of breath", complaints: "Very tired for two months, short of breath on one flight of stairs.", diagnosis: "Anaemia, cause to be found" }, tests: ["HB"], fixed: { HB: 6.3 }, labStop: "RESULTED", labSpeed: 0.2, bookAt: early });
  visit(() => byNo(RAMESH), q(-2), { picture: picture("cold"), text: { reason: "Cough with fever", complaints: "Cough with yellow phlegm and fever for four days.", diagnosis: "Chest infection" }, vitals: { bpSystolic: 134, bpDiastolic: 84, tempC: 38.2, pulse: 94, spo2: 97, weightKg: 72 }, stopAt: "DRAFT", bookAt: early });
  // Harish is with the doctor. He reacts to penicillin: add amoxicillin to his prescription and see what happens.
  visit(() => byNo(2), q(-1), { picture: picture("cold"), text: { reason: "Sore throat and fever", complaints: "Sore throat for three days, pain on swallowing, mild fever." }, vitals: { bpSystolic: 128, bpDiastolic: 82, tempC: 38.1, pulse: 90, spo2: 98, weightKg: 71 }, stopAt: "DRAFT", bookAt: early, arrives: 9 });
  // Kamala is next: her sugar over six months is on the screen.
  visit(() => kamala, q(0), { vitals: { bpSystolic: 132, bpDiastolic: 80, pulse: 78, spo2: 98, weightKg: 70.1 }, text: { reason: "Diabetes follow-up, reports to show" }, stopAt: "VITALS", bookAt: early, arrives: 14 });
  visit(grown(17), q(1), { picture: picture("tired"), stopAt: "CHECKED_IN", arrives: 19 });
  visit(small(3), q(0), { picture: picture("loose"), stopAt: "VITALS", bookAt: early, arrives: 13 }); visit(small(4), q(1), { picture: picture("wheeze"), stopAt: "CHECKED_IN", arrives: 18 });
  visit(grown(18), q(3), { picture: picture("cold"), stopAt: "SCHEDULED", bookAt: early }); visit(grown(19), q(5), { picture: picture("bp"), stopAt: "SCHEDULED", bookAt: early }); visit(small(5), q(4), { picture: picture("childfever"), stopAt: "SCHEDULED", bookAt: early });
  visit(grown(20), q(7), { picture: picture("bp"), text: { reason: "Video follow-up, blood pressure" }, tele: true, stopAt: "SCHEDULED", bookAt: early });
  for (const [i, d] of [1, 1, 1, 2, 3].entries()) plan(T(-1, 16, 5 * i), () => { const p = some(12 + i)(), doctor = p.child ? "DIYA" : p.picture.doctor; return send("RAVI", "POST", "/appointments", { patientId: p.id, doctorId: id(doctor), scheduledAt: iso(T(d, 10 + i, 15)), channel: "IN_PERSON", reason: p.picture.reason }); });
  plan(ago(55), async () => { await s.newcomer(ago(55)); });
  // Earlier visits of the people above, so that their records are not empty
  visit(() => byNo(2), take(weekdayNear(-34), "DEV", 12), { picture: picture("acid") }); visit(() => byNo(3), take(weekdayNear(-4), "DEV", 13), { picture: picture("fever"), tests: ["WBC"] }); visit(() => byNo(26), take(weekdayNear(-41), "DEV", 11, 30), { picture: picture("bp"), tests: ["CHOL", "CREAT"] }); visit(() => byNo(14), take(weekdayNear(-12), "SUREN", 12, 30), { picture: picture("swelling"), tests: ["HB", "FBS", "CREAT"] });

  // ── laboratory, one order at every step ──
  const order = (at: number, who: () => Patient, codes: string[], v: { stop?: "ORDERED" | "COLLECTED" | "RESULTED"; fixed?: Record<string, number>; speed?: number } = {}) => plan(at, async () => lab(await send("LATA", "POST", "/lab/orders", { patientId: who().id, testIds: codes.map((c) => test[c]) }), Date.now() + MIN, v));
  order(ago(9), grown(21), ["FBS", "HBA1C"], { stop: "ORDERED" });
  order(ago(22), grown(22), ["TSH"], { stop: "COLLECTED" });
  order(ago(66), grown(23), ["CHOL", "CREAT"], { stop: "RESULTED", speed: 0.6 });
  order(ago(58), () => byNo(28), ["HB", "WBC"], { stop: "RESULTED", fixed: { HB: 6.1, WBC: 7400 }, speed: 0.6 }); // far too low: answered soon, as it should be
  plan(ago(12), async () => { const p = byNo(28).id, a = ((await send("DEV", "GET", "/lab/alerts")) as { id: string; patient: { id: string } }[]).find((x) => x.patient.id === p)!; return send("DEV", "POST", `/lab/alerts/${a.id}/acknowledge`, { action: "Spoke to his son, coming in this afternoon for admission" }); });
  order(ago(100), grown(24), ["URINE"], { speed: 0.8 });
  plan(ago(85), async () => { const o = await send("LATA", "POST", "/lab/orders", { patientId: grown(25)().id, testIds: [test["WBC"]] }); await send("LATA", "POST", `/lab/orders/${o.id}/collect`, {}); await send("LATA", "POST", `/lab/orders/${o.id}/sample-reject`, { reason: "Sample had clotted, asked for a new one" }); });
  plan(ago(120), async () => { const o = await send("LATA", "POST", "/lab/orders", { patientId: grown(26)().id, testIds: [test["TSH"]] }); await send("LATA", "POST", `/lab/orders/${o.id}/cancel`, { reason: "Ordered twice by mistake" }); });

  // ── counter and stores ──
  plan(T(-40, 10), () => send("PRIYA", "POST", "/pharmacy/receipts", { medicineId: med["saline"]!.id, batchNo: "DMEXPIRED", expiryDate: on(-5), qty: 30, costPaise: 3_200 }));
  plan(T(-40, 10, 10), () => send("PRIYA", "POST", "/pharmacy/receipts", { medicineId: med["vitd"]!.id, batchNo: "DMSOON", expiryDate: on(21), qty: 160, costPaise: 2_100 }));
  const wantAt = (at: number, supplierId: string, lines: [string, number, number][]) => plan(at, async () => { const po = await send("PRIYA", "POST", "/purchase-orders", { supplierId, placeOrder: true, lines: lines.map(([k, qty, costPaise]) => ({ medicineId: med[k]!.id, qty, costPaise })) }); orders.push(po.id); });
  const orders: string[] = [];
  wantAt(T(-14, 11), s.supplier, [["para", 2000, 135], ["cet", 500, 165], ["amox", 600, 600]]);
  plan(T(-11, 12), () => send("PRIYA", "POST", "/goods-receipts", { supplierId: s.supplier, poId: orders[0], billNo: "DEMO-SUP-77", billDate: on(-11), lines: [["para", 2000, 135], ["cet", 500, 165], ["amox", 600, 600]].map(([k, qty, costPaise]) => ({ medicineId: med[k as string]!.id, batchNo: `DM${String(k).toUpperCase()}B`, expiryDate: on(500), qty, costPaise, gstPercent: 5, hsnCode: "3004" })), payment: { method: "BANK_TRANSFER", amountPaise: 300_000, reference: "DEMOUTR0003" } }));
  wantAt(T(-1, 15), s.second, [["cough", 60, 5_600], ["saline", 40, 3_200]]);
  plan(T(-4, 16), async () => { const p = grown(3)(); return careful("PRIYA", "/pos/sales", { patientId: p.id, prescriber: "Dr Outside Example", prescriberAddress: "4 Example Road, Demo Nagar", prescriberRegNo: "DEMO-OUT-1", items: [{ medicineId: med["ator"]!.id, qty: 30 }, { medicineId: med["cet"]!.id, qty: 10 }], payments: [{ method: "CASH", amountPaise: 10_000 }] }, "acknowledgements"); }); // the rest on credit
  plan(T(-3, 17, 30), async () => { const sale = await raw((tx) => tx.dispense.findFirst({ where: { patientId: { not: null }, voidedAt: null, invoice: { status: "PAID" }, createdAt: { gte: new Date(T(-10, 0)) } }, include: { lines: true }, orderBy: { createdAt: "desc" } })); if (sale) { const l = sale.lines[0]!, paid = await raw((tx) => tx.payment.findFirstOrThrow({ where: { invoiceId: sale.invoiceId! } })); await send("PRIYA", "POST", "/pos/returns", { dispenseId: sale.id, items: [{ dispenseLineId: l.id, qty: Math.max(1, Math.floor(l.qty / 3)) }], reason: "Doctor changed the medicine", refundMethod: paid.method }); } });

  // ── bills of every kind ──
  const oldBill = (d: number, status: "PAID" | "UNPAID", skip = 0) => raw((tx) => tx.invoice.findFirstOrThrow({ where: { source: "CONSULTATION", status, totalPaise: { gt: 0 }, createdAt: { gte: new Date(T(d, 0)), lt: new Date(T(d + 6, 0)) } }, include: { payments: true }, orderBy: { createdAt: "asc" }, skip }));
  plan(T(-6, 17), async () => { const b = await oldBill(-12, "PAID"); await send("ADMIN", "POST", `/invoices/${b.id}/refunds`, { amountPaise: b.paidPaise, method: b.payments[0]!.method, ...refOf(b.payments[0]!.method), reason: "Doctor was called away, patient could not wait" }); });
  plan(T(-5, 17), async () => { const b = await oldBill(-11, "PAID", 2); await send("ADMIN", "POST", `/invoices/${b.id}/refunds`, { amountPaise: Math.round(b.paidPaise / 2), method: b.payments[0]!.method, ...refOf(b.payments[0]!.method), reason: "Half the fee given back after a complaint" }); });
  plan(T(-8, 12), async () => { const b = await send("RAVI", "POST", "/invoices", { patientId: grown(2)().id, lines: [{ feeItemId: fee["S_WOUND_DRESSING"], description: "Wound dressing", unitPaise: 25_000 }] }); await send("ADMIN", "POST", `/invoices/${b.id}/void`, { reason: "Made for the wrong patient" }); });
  plan(T(-7, 12), () => send("RAVI", "POST", "/invoices", { patientId: grown(4)().id, lines: [{ feeItemId: fee["S_ECG"], description: "ECG", unitPaise: 30_000 }, { feeItemId: fee["S_NEBULISATION"], description: "Nebulisation", unitPaise: 15_000 }], discountPaise: 2_000, discountReason: "Senior citizen", payment: { method: "CASH" } }));
  plan(T(-5, 13), () => send("RAVI", "POST", "/invoices", { patientId: grown(5)().id, lines: [{ feeItemId: fee["S_WOUND_DRESSING"], description: "Wound dressing", quantity: 3, unitPaise: 25_000 }], payment: { method: "UPI", amountPaise: 40_000, ...refOf("UPI") } })); // part paid
  plan(ago(18), () => send("RAVI", "POST", "/billing/discount-approvals", { context: "BILL", patientId: byNo(3).id, subtotalPaise: 900_000, discountPaise: 180_000, reason: "Family has asked for help with the bill" }));
  plan(T(-9, 10), async () => send("RAVI", "POST", `/patients/${grown(6)().id}/packages`, { packageId: s.checkup, payment: { method: "UPI", ...refOf("UPI") } }).then((x) => lab(x.labOrder, T(-9, 10, 10), {})));
  plan(ago(105), async () => send("RAVI", "POST", `/patients/${grown(7)().id}/packages`, { packageId: s.checkup, payment: { method: "CARD", ...refOf("CARD") } }).then((x) => lab(x.labOrder, ago(100), { stop: "RESULTED" })));
  // Health cards
  plan(T(-25, 11), async () => {
    const plans = (await send("RAVI", "GET", "/card-plans")) as { id: string; type: string }[], kids = s.others().filter((p) => p.child);
    await send("RAVI", "POST", "/cards", { planId: plans.find((p) => p.type === "INDIVIDUAL")!.id, ownerPatientId: grown(1)().id, memberPatientIds: [], paymentMethod: "UPI" });
    await send("RAVI", "POST", "/cards", { planId: plans.find((p) => p.type === "FAMILY")!.id, ownerPatientId: grown(0)().id, memberPatientIds: kids.slice(0, 2).map((k) => k.id), paymentMethod: "CARD" });
  });
  for (const [i, d] of [-18, -5].entries()) plan(T(d, 12, 30), async () => { const plans = (await send("RAVI", "GET", "/card-plans")) as { id: string; type: string }[]; await send("RAVI", "POST", "/cards", { planId: plans.find((p) => p.type === "INDIVIDUAL")!.id, ownerPatientId: grown(8 + i)().id, memberPatientIds: [], paymentMethod: i ? "CASH" : "UPI" }); });

  // ── staff ──
  const HOURS: Partial<Record<Role, [string, string, string]>> = { NISHA: ["08:00", "16:00", "DAY"], NAVEEN: ["20:00", "08:00", "NIGHT"], RAVI: ["08:30", "18:30", "DAY"], PRIYA: ["08:30", "20:30", "DAY"], LATA: ["09:00", "18:00", "DAY"], DEV: ["09:00", "19:00", "DAY"], DIYA: ["09:00", "19:00", "DAY"], SUREN: ["09:00", "18:00", "DAY"], ANIKA: ["09:00", "17:00", "ON_CALL"] };
  const shifts = (from: number, to: number) => async () => { for (let d = from; d <= to; d++) for (const [k, [startTime, endTime, kind]] of Object.entries(HOURS) as [Role, [string, string, string]][]) if (!(k === "LATA" && d === -4) && !(new Date(`${on(d)}T00:00:00Z`).getUTCDay() === 0 && !["NISHA", "NAVEEN", "RAVI"].includes(k))) await send("ADMIN", "POST", "/roster/shifts", { identityId: id(k), date: on(d), startTime, endTime, kind }); };
  plan(T(-8, 18), shifts(-7, -1)); plan(T(-1, 19), shifts(0, 6));
  plan(T(-5, 19), async () => { const l = await send("LATA", "POST", "/leave", { fromDate: on(-4), toDate: on(-4), kind: "SICK", reason: "Fever" }); await send("ADMIN", "POST", `/leave/${l.id}/decide`, { approve: true }); });
  plan(T(-1, 12, 20), () => send("NISHA", "POST", "/leave", { fromDate: on(9), toDate: on(11), kind: "CASUAL", reason: "Family function" }));
  for (let d = -7; d <= 0; d++) for (const [k, [from, to]] of Object.entries(HOURS) as [Role, [string, string, string]][]) {
    if (k === "NAVEEN" || k === "ANIKA" || (k === "LATA" && d === -4) || (new Date(`${on(d)}T00:00:00Z`).getUTCDay() === 0 && !["NISHA", "RAVI"].includes(k))) continue;
    if (d === 0 && k === "DIYA") continue; // not signed in yet today
    const [fh, fm] = from.split(":").map(Number) as [number, number], [th, tm] = to.split(":").map(Number) as [number, number], late = d === -2 && k === "RAVI" ? 34 : r.int(-9, 6);
    plan(T(d, fh, fm) + late * MIN, () => send(k, "POST", "/attendance/punch", {}));
    if (d < 0) plan(T(d, th, tm) + r.int(1, 15) * MIN, () => send(k, "POST", "/attendance/punch", {}));
  }
  plan(T(-61, 19), async () => { for (const [k, source, percent] of [["DEV", "CONSULTATION", 60], ["DIYA", "CONSULTATION", 60], ["SUREN", "CONSULTATION", 55], ["DEV", "IPD", 20], ["SUREN", "IPD", 25]] as const) await send("OWNER", "PUT", "/payouts/shares", { doctorId: id(k), source, percent, effectiveFrom: on(-62) }); });
  plan(T(0, 9, 10), async () => { const period = new Date(Date.UTC(Number(on(0).slice(0, 4)), Number(on(0).slice(5, 7)) - 2, 1)).toISOString().slice(0, 7); for (const k of ["DEV", "DIYA"] as const) { const p = await send("OWNER", "POST", "/payouts/approve", { period, doctorId: id(k) }); if (k === "DEV") await send("OWNER", "POST", `/payouts/${p.id}/pay`, { reference: "DEMOUTR0004" }); } });
  for (const [title, k, priority, dueIn, n] of [["Call the family about tomorrow's discharge", "RAVI", "HIGH", 0, 3], ["Order new cuffs for the blood pressure machine", "PRIYA", "NORMAL", 3, 0], ["Repeat ECG at six hours", "NISHA", "URGENT", 0, 26], ["Send the sugar chart to the TPA", "ISHA", "HIGH", 0, 19], ["Check the generator with the service man", "ADMIN", "LOW", 5, 0]] as const)
    plan(ago(33) + r.int(0, 8) * MIN, () => send("ADMIN", "POST", "/tasks", { title, priority, dueAt: iso(T(dueIn, 18)), assignedTo: id(k), ...(n ? { patientId: byNo(n).id } : {}) }));
  plan(T(-1, 10), async () => { const t = await send("ADMIN", "POST", "/tasks", { title: "Call Kamala to bring her old reports", priority: "NORMAL", dueAt: iso(T(-1, 18)), assignedTo: id("RAVI"), patientId: kamala.id }); await send("RAVI", "PATCH", `/tasks/${t.id}`, { status: "DONE" }); });

  // ── what patients say ──
  const SAID: [number, string?][] = [[10, "Seen on time, doctor explained everything."], [9], [9, "Polite staff at the desk."], [10], [8, "Good. Parking is a problem."], [3, "Waited more than an hour past my time."], [9], [10, "Nurse was very kind to my mother."], [7, "Medicine counter was slow."], [9], [6, "Toilet near the laboratory was not clean."], [10], [9], [8], [5, "Had to come back twice for the report."], [10, "Thank you."], [9], [9]];
  SAID.forEach(([score, comment], i) => plan(T(-28 + Math.floor(i * 1.5), 18, 40 + (i % 3)), async () => {
    const c = await raw((tx) => tx.consultation.findFirst({ where: { completedAt: { not: null } }, orderBy: { completedAt: "desc" }, skip: i % 3 })); if (!c) return;
    const f = await send("RAVI", "POST", "/feedback/requests", { patientId: c.patientId, context: "VISIT", doctorId: c.doctorId, send: false }), [, tenant, token] = /\/f\/([^/]+)\/([^/]+)$/.exec(f.url)!;
    const res = await w.app.inject({ method: "POST", url: `/public/feedback/${tenant}/${token}`, payload: { score, comment } }); if (res.statusCode !== 200) throw new Error(`feedback: ${res.body}`);
  }));

  // ── papers ──
  paper(T(-60, 11), () => kamala, "LAB_REPORT", "Outside laboratory report", ["HbA1c 9.6 % (made up)", "From before the first visit here."]);
  paper(T(-60, 11, 5), () => kamala, "ID_PROOF", "Identity paper", ["Number left out on purpose."], "RAVI");
  paper(T(-1, 9), () => byNo(14), "CONSENT", "Consent for operation", ["Hernia repair, right side.", "Signed in the demonstration only."]);
  paper(T(-24, 14), () => byNo(4), "DISCHARGE_SUMMARY", "Discharge summary of another hospital", ["Stay of two days, last year (made up)."]);
  paper(T(-34, 12, 20), () => byNo(2), "PRESCRIPTION_SCAN", "Old prescription", ["Allergic to penicillin: noted by the family doctor."]);
  paper(T(-1, 19), () => byNo(34), "IMAGING", "Ultrasound report from outside", ["Gall stones seen (made up)."]);
}

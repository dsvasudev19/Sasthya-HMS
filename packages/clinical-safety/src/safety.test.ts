import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allergyTerms, checkPrescription, readAllergy, readMedicine, readSelector, reasonProblem, saysNoAllergies, type AllergyStatus, type CheckInput, type InteractionRule, type MedicineLine } from "./index";
import { CLASSES, COMBINATIONS, INGREDIENTS, RELATIONS } from "./reference";

const med = (name: string, genericName?: string, strength?: string): MedicineLine => ({ name: [name, strength].filter(Boolean).join(" "), medicine: { name, genericName, strength } });
const typed = (name: string): MedicineLine => ({ name });
const run = (allergies: string[], lines: MedicineLine[], extra: Partial<CheckInput> & { status?: AllergyStatus } = {}) =>
  checkPrescription({ stage: "PRESCRIBE", allergy: { status: extra.status ?? (allergies.length ? "RECORDED" : "NONE_KNOWN"), entries: allergies.map((text) => ({ text })) }, lines, ...extra });
const seen = (r: ReturnType<typeof run>) => r.map((a) => `${a.level} ${a.kind}`);

describe("reference table", () => {
  it("has well-formed codes, no spelling that means two things, and no dangling names", () => {
    const owner = new Map<string, string>();
    const ids = new Set(INGREDIENTS.map((i) => i.id));
    assert.equal(ids.size, INGREDIENTS.length, "an ingredient is listed twice");
    for (const i of INGREDIENTS) {
      for (const c of i.atc) assert.match(c, i.id.startsWith("penicillin (") ? /^J01C$/ : /^[A-Z]\d{2}[A-Z]{2}\d{2}$/, `${i.id}: ${c}`);
      for (const a of new Set(i.aliases)) { assert.ok(!owner.has(a), `"${a}" means ${owner.get(a)} and ${i.id}`); owner.set(a, i.id); }
    }
    const codes = INGREDIENTS.flatMap((i) => i.atc);
    assert.deepEqual(codes.filter((c, n) => codes.indexOf(c) !== n), [], "one code, one ingredient");
    for (const c of COMBINATIONS) for (const id of c.ingredients) assert.ok(ids.has(id), id);
    for (const r of RELATIONS) for (const s of [...r.from, ...r.to]) assert.ok(s.startsWith("=") ? ids.has(s.slice(1)) : CLASSES.some((c) => c.id === s), s);
  });
  it("reads every name it offers for picking", () => {
    for (const t of allergyTerms()) assert.notEqual(readAllergy(t.label).kind, "UNREADABLE", t.label);
    for (const t of allergyTerms()) { const r = readAllergy(t.label); assert.ok(r.kind !== "DRUG" || r.unread.length === 0, `${t.label}: ${JSON.stringify(r)}`); }
  });
  it("reads every ingredient as itself and nothing else", () => {
    for (const i of INGREDIENTS) for (const a of i.aliases) assert.deepEqual(readMedicine(typed(a)).ingredients.map((x) => x.id), [i.id], a);
  });
});

describe("allergy against medicine", () => {
  it("stops a penicillin for a penicillin allergy, by generic name, combination, spelling or brand with its generic filled in", () => {
    for (const l of [typed("Amoxicillin 500 mg"), typed("Tab. Amoxycillin 500mg + Clavulanate 125mg"), typed("Co-amoxiclav 625"), med("Brandclav", "Amoxicillin + Clavulanic Acid", "625"), med("Brandtaz", "Piperacillin/Tazobactam", "4.5 g"), typed("Inj Penicillin G 10 lac"), typed("Penicillin 250")]) {
      const r = run(["Penicillin"], [l]);
      assert.deepEqual(seen(r), ["STOP ALLERGY"], `${l.name}: ${JSON.stringify(r)}`);
      assert.match(r[0]!.title, /allergic to Penicillin/);
    }
  });
  it("stops one penicillin after a reaction to another, and one sulfonamide antibiotic after another", () => {
    assert.deepEqual(seen(run(["Amoxycillin - rash"], [typed("Ampicillin 500 mg")])), ["STOP ALLERGY"]);
    assert.deepEqual(seen(run(["Cotrimoxazole"], [typed("Silver sulfadiazine cream")])), ["STOP ALLERGY"]);
  });
  it("stops co-trimoxazole and sulfasalazine for a sulfa allergy, but not furosemide or trimethoprim alone", () => {
    for (const n of ["Cotrimoxazole DS", "Co-trimoxazole 960 mg", "Sulphamethoxazole + Trimethoprim", "Sulfasalazine 500 mg"]) assert.ok(seen(run(["Sulfa"], [typed(n)])).includes("STOP ALLERGY"), n);
    for (const n of ["Furosemide 40 mg", "Trimethoprim 100 mg", "Celecoxib 200 mg"]) assert.deepEqual(run(["sulfa drugs"], [typed(n)]), [], n);
  });
  it("stops NSAIDs for an NSAID allergy, asks about a selective COX-2 inhibitor, and leaves paracetamol alone", () => {
    for (const n of ["Ibuprofen 400 mg", "Aceclofenac 100", "Aspirin 75 mg", "Diclofenac gel"]) assert.deepEqual(seen(run(["NSAIDs"], [typed(n)])), ["STOP ALLERGY"], n);
    assert.deepEqual(seen(run(["NSAID"], [typed("Etoricoxib 90 mg")])), ["CHECK ALLERGY_RELATED"]);
    assert.deepEqual(run(["NSAID"], [typed("Paracetamol 650 mg")]), []);
  });
  it("stops the named ingredient and asks about its relatives", () => {
    assert.deepEqual(seen(run(["Aspirin"], [typed("Ecosprin"), typed("Acetylsalicylic acid 75 mg")])).sort(), ["CHECK MEDICINE_UNREADABLE", "STOP ALLERGY"]);
    assert.deepEqual(seen(run(["Aspirin"], [typed("Ibuprofen 400")])), ["CHECK ALLERGY_RELATED"]);
    assert.deepEqual(seen(run(["Azithromycin"], [typed("Clarithromycin 500 mg")])), ["CHECK ALLERGY_RELATED"]);
  });
  it("treats other beta-lactams as related, never as safe in silence, and cites where that comes from", () => {
    const c = run(["Penicillin"], [typed("Ceftriaxone 1 g")]);
    assert.deepEqual(seen(c), ["CHECK ALLERGY_RELATED"]);
    assert.match(c[0]!.source!, /10\.1016\/j\.jaci\.2022\.08\.028/);
    assert.deepEqual(seen(run(["Penicillin"], [typed("Meropenem 1 g")])), ["INFO ALLERGY_RELATED"]);
    assert.deepEqual(seen(run(["Penicillin"], [typed("Faropenem 200 mg")])), ["CHECK ALLERGY_RELATED"]);
    assert.deepEqual(seen(run(["Ceftazidime"], [typed("Aztreonam 1 g")])), ["CHECK ALLERGY_RELATED"]);
    assert.deepEqual(seen(run(["Beta-lactam"], [typed("Meropenem 1 g")])), ["STOP ALLERGY"]);
    for (const r of RELATIONS) assert.ok(r.source.length > 20);
  });
  it("lets an unrelated medicine through", () => {
    assert.deepEqual(run(["Penicillin", "Sulfa"], [typed("Paracetamol 650 mg"), typed("Azithromycin 500 mg")]), []);
  });
});

describe("what cannot be checked", () => {
  it("says so for an unknown medicine, an unknown part, and an unknown allergy", () => {
    assert.deepEqual(seen(run([], [typed("Zeptoril 20")])), ["CHECK MEDICINE_UNREADABLE"]);
    assert.deepEqual(seen(run([], [med("Zeptoril", undefined, "20 mg")])), ["CHECK MEDICINE_UNREADABLE"]);
    const part = run([], [typed("Paracetamol + Zeptoril")]);
    assert.deepEqual(seen(part), ["CHECK MEDICINE_UNREADABLE"]);
    assert.match(part[0]!.detail, /Only paracetamol was recognised, not "zeptoril"/);
    assert.deepEqual(seen(run(["Injection given in 2019"], [typed("Paracetamol 500 mg")])), ["CHECK ALLERGY_UNREADABLE"]);
    assert.deepEqual(seen(run(["पेनिसिलिन"], [typed("Paracetamol 500 mg")])), ["CHECK ALLERGY_UNREADABLE"]);
    assert.deepEqual(seen(run([], [typed("क्रोसिन")])), ["CHECK MEDICINE_UNREADABLE"]);
  });
  it("still compares the part it did understand", () => {
    assert.deepEqual(seen(run(["Penicillin and the pink syrup"], [typed("Amoxicillin")])).sort(), ["CHECK ALLERGY_UNREADABLE", "STOP ALLERGY"]);
    assert.deepEqual(seen(run(["Penicillin"], [med("Mixture", "Amoxicillin + Zeptoril")])).sort(), ["CHECK MEDICINE_UNREADABLE", "STOP ALLERGY"]);
  });
  it("does not let a clean catalogue record hide something else typed on the line", () => {
    const l: MedicineLine = { name: "Amoxicillin 500", medicine: { name: "Paracetamol", genericName: "Paracetamol", strength: "500 mg" } };
    assert.deepEqual(seen(run(["Penicillin"], [l])), ["STOP ALLERGY"]);
    assert.deepEqual(seen(run([], [{ ...l, name: "Zeptoril 500" }])), ["CHECK MEDICINE_UNREADABLE"]);
  });
  it("keeps not recorded apart from none known", () => {
    const l = [typed("Paracetamol 500 mg")];
    assert.deepEqual(run([], l, { status: "NONE_KNOWN" }), []);
    assert.deepEqual(seen(run([], l, { status: "NOT_RECORDED" })), ["STOP ALLERGY_STATUS"]);
    assert.deepEqual(seen(run([], l, { status: "NOT_RECORDED", stage: "DISPENSE" })), ["CHECK ALLERGY_STATUS"]);
    assert.deepEqual(seen(checkPrescription({ stage: "DISPENSE", allergy: null, lines: l })), ["INFO ALLERGY_STATUS"]);
    assert.deepEqual(run([], [], { status: "NOT_RECORDED" }), [], "nothing prescribed, nothing to ask");
  });
  it("does not take the word none as an answer", () => {
    for (const t of ["None", "NKDA", "No known allergies", "nil"]) { assert.ok(saysNoAllergies(t), t); assert.deepEqual(seen(run([t], [typed("Paracetamol 500 mg")])), ["CHECK ALLERGY_UNREADABLE"], t); }
    assert.ok(!saysNoAllergies("Novalgin"));
  });
  it("shows an allergy to something that is not a medicine without asking about it each time", () => {
    assert.deepEqual(seen(run(["Dust", "Peanut allergy"], [typed("Paracetamol 500 mg")])), ["INFO ALLERGY_NOT_COMPARED", "INFO ALLERGY_NOT_COMPARED"]);
  });
});

describe("the same medicine twice", () => {
  it("finds an ingredient repeated inside a combination", () => {
    const r = run([], [typed("Paracetamol 650 mg"), med("Acepara", "Aceclofenac 100 mg + Paracetamol 325 mg")]);
    assert.deepEqual(seen(r), ["STOP DUPLICATE_INGREDIENT"]);
    assert.deepEqual(r[0]!.lines, [0, 1]);
  });
  it("finds two of one kind, but not treatments meant to be combined", () => {
    assert.deepEqual(seen(run([], [typed("Pantoprazole 40"), typed("Rabeprazole 20")])), ["CHECK DUPLICATE_THERAPY"]);
    assert.deepEqual(seen(run([], [typed("Ibuprofen 400"), typed("Diclofenac 50")])), ["CHECK DUPLICATE_THERAPY"]);
    assert.deepEqual(run([], [typed("Pyrazinamide 750"), typed("Ethambutol 800"), typed("Metformin 500"), typed("Glimepiride 1"), typed("Vitamin D3"), typed("Folic acid 5 mg")]), []);
  });
  it("compares with prescriptions that are still running: asked of the prescriber, only shown at the counter", () => {
    const others = [{ ...typed("Warfarin 5 mg"), from: "RX-1" }];
    assert.deepEqual(seen(run([], [typed("Warfarin 2 mg")], { others })), ["CHECK DUPLICATE_INGREDIENT"]);
    assert.deepEqual(seen(run([], [typed("Warfarin 2 mg")], { others, stage: "DISPENSE" })), ["INFO DUPLICATE_INGREDIENT"]);
  });
});

describe("hospital rules", () => {
  const rule = (a: string, b: string, severity: InteractionRule["severity"] = "SERIOUS"): InteractionRule => ({ id: "r1", a: readSelector(a)!.value, b: readSelector(b)!.value, aLabel: a, bLabel: b, severity, advice: "Example advice", source: "Example source" });
  it("fires for an ingredient against a group, either way round, across running prescriptions, and by severity", () => {
    const rules = [rule("warfarin", "M01A")];
    assert.ok(seen(run([], [typed("Diclofenac 50 mg"), typed("Warfarin 5 mg")], { rules })).includes("STOP INTERACTION"));
    assert.deepEqual(seen(run([], [typed("Diclofenac 50 mg")], { rules, others: [{ ...typed("Warfarin 5 mg"), from: "RX-1" }] })), ["STOP INTERACTION"]);
    assert.deepEqual(seen(run([], [typed("Paracetamol 500 mg"), typed("Warfarin 5 mg")], { rules })), []);
    assert.deepEqual(seen(run([], [typed("Diclofenac"), typed("Warfarin")], { rules: [rule("warfarin", "M01A", "CAUTION")] })), ["CHECK INTERACTION"]);
  });
  it("refuses a rule that could never fire, and refuses to run with one it cannot read", () => {
    for (const bad of ["Z99", "Zeptoril", "amoxicillin clavulanic acid", ""]) assert.equal(readSelector(bad), null, bad);
    assert.throws(() => run([], [typed("Warfarin")], { rules: [{ ...rule("warfarin", "aspirin"), a: "garbage" }] }), /Unreadable/);
  });
});

describe("keys and reasons", () => {
  it("gives the same facts the same key and changed facts a new one", () => {
    const key = (allergy: { text: string; severity?: string }, l: MedicineLine) => checkPrescription({ stage: "PRESCRIBE", allergy: { status: "RECORDED", entries: [allergy] }, lines: [l] }).find((a) => a.kind === "ALLERGY")!.key;
    const base = key({ text: "Penicillin" }, typed("Amoxicillin 500 mg"));
    assert.equal(key({ text: "penicillin " }, med("Brandmox", "Amoxycillin", "250")), base, "another brand of the same ingredient is the same decision");
    assert.notEqual(key({ text: "Penicillin" }, typed("Ampicillin")), base);
    assert.notEqual(key({ text: "Penicillin", severity: "SEVERE" }, typed("Amoxicillin")), base, "a reaction recorded as severe since then needs a new decision");
  });
  it("wants real words", () => {
    for (const bad of [null, "", "ok", "ok ok", "..............", "aaaaaaaaaaaaaaa", "yes yes yes"]) assert.ok(reasonProblem(bad), String(bad));
    for (const good of ["Tolerated amoxicillin in 2024", "पहले भी यह दवा ली है"]) assert.equal(reasonProblem(good), null, good);
  });
});

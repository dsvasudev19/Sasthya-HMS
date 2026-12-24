import { BETA_LACTAM_OTHER, CLASSES, COMBINATIONS, COX2, INGREDIENTS, NEGATIVE, NON_DRUG, NSAID_CROSS, REFERENCE_VERSION, RELATIONS, type DrugClass, type Ingredient } from "./reference";

export { REFERENCE_VERSION } from "./reference";
export * from "./blood";

/**
 * Compares the medicines on a prescription (or in a sale) with what is recorded about the patient. A decision aid: it knows ingredients and
 * drug classes, not the patient. Pure functions, no database, so every rule can be tested on its own.
 *
 * STOP needs a written reason, CHECK an explicit acknowledgement, INFO is shown and blocks nothing. Anything the checker cannot read becomes
 * an alert that says so: silence always means "compared, nothing found", never "could not compare".
 */
export type Level = "STOP" | "CHECK" | "INFO";
export type AlertKind = "ALLERGY" | "ALLERGY_RELATED" | "ALLERGY_STATUS" | "ALLERGY_UNREADABLE" | "ALLERGY_NOT_COMPARED" | "MEDICINE_UNREADABLE" | "DUPLICATE_INGREDIENT" | "DUPLICATE_THERAPY" | "INTERACTION";
export type AllergyStatus = "NOT_RECORDED" | "NONE_KNOWN" | "RECORDED";
export type Severity = "CONTRAINDICATED" | "SERIOUS" | "CAUTION";

export interface AllergyEntry { text: string; reaction?: string | null; severity?: string | null }
export interface MedicineLine {
  /** What was typed or printed on the prescription. */
  name: string;
  /** The catalogue record behind it, when there is one. */
  medicine?: { name: string; genericName?: string | null; strength?: string | null } | null;
}
export interface OtherLine extends MedicineLine { from: string }
export interface InteractionRule { id: string; a: string; b: string; aLabel: string; bLabel: string; severity: Severity; advice: string; source: string }

export interface SafetyAlert {
  /** The same facts always give the same key, so a reason written for one alert can never be used for another. */
  key: string;
  kind: AlertKind;
  level: Level;
  title: string;
  detail: string;
  /** The lines of the prescription it is about (positions in the list that was checked); empty when it is about the patient. */
  lines: number[];
  medicine: string | null;
  allergy: string | null;
  source: string | null;
}

export interface CheckInput {
  stage: "PRESCRIBE" | "DISPENSE";
  /** Null for a walk-in customer nobody has been linked to. */
  allergy: { status: AllergyStatus; entries: AllergyEntry[] } | null;
  lines: MedicineLine[];
  /** Lines of the patient's other prescriptions that are still running. */
  others?: OtherLine[];
  rules?: InteractionRule[];
}

// ───────────── reading free text ─────────────

const FORMS = "tablet tablets tab tabs capsule capsules cap caps syrup syp suspension susp injection inj vial ampoule amp infusion solution soln drop drops ointment oint cream gel lotion powder sachet sachets spray inhaler inhalation rotacap rotacaps rotacaps respule respules suppository suppositories pessary patch lozenge paediatric pediatric adult dispersible chewable effervescent sustained extended prolonged modified delayed controlled release coated film enteric sr er xr xl cr mr pr dt md odt ec oral iv im sc eye ear nasal topical vaginal rectal";
const UNITS = "ip bp usp mg mcg ug g gm gms gram grams microgram micrograms ml l iu units unit w v lac lakh million mu percent each per contains containing equivalent eq to as of the for in x";
const SALTS = "sodium potassium calcium magnesium hydrochloride hcl dihydrochloride hydrobromide hbr maleate fumarate hemifumarate besylate besilate mesylate mesilate tosylate tartrate bitartrate succinate citrate phosphate sulfate sulphate acetate acetonide propionate dipropionate furoate valerate trihydrate dihydrate monohydrate hemihydrate anhydrous axetil proxetil medoxomil disoproxil etexilate cilexetil bromide chloride nitrate lysine tromethamine trometamol diethylamine arginine stearate estolate ethylsuccinate palmitate isethionate gluconate micronized micronised dried xinafoate furamide";
const REACTION_WORDS = "allergy allergies allergic hypersensitivity hypersensitive sensitivity reaction reactions reacts rash rashes itching itch hives urticaria swelling angioedema anaphylaxis anaphylactic shock breathlessness wheeze severe serious mild moderate drug drugs medicine medicines group class type to had has have after with a an s injection tablet tablets inj tab antibiotic antibiotics";
const NOISE = new Set(`${FORMS} ${UNITS}`.split(" "));
const SALT = new Set(SALTS.split(" "));
const ALLERGY_NOISE = new Set([...REACTION_WORDS.split(" "), ...NOISE]);

const words = (s: string): string[] => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
const isAmount = (w: string) => /^\d+(mg|mcg|ug|g|gm|ml|l|iu|k|mu|x|units?|percent)?$/.test(w);
const clean = (s: string) => words(s).join(" ");

const byId = new Map(INGREDIENTS.map((i) => [i.id, i]));
/** Every spelling, as words, longest first so "potassium chloride" is read before "potassium". */
const SPELLINGS: { words: string[]; ingredients: Ingredient[] }[] = [
  ...INGREDIENTS.flatMap((i) => i.aliases.map((a) => ({ words: words(a), ingredients: [i] }))),
  ...COMBINATIONS.map((c) => ({ words: words(c.alias), ingredients: c.ingredients.map((id) => byId.get(id)!) })),
].sort((a, b) => b.words.length - a.words.length);
const SPELLING_INDEX = new Map<string, typeof SPELLINGS>();
for (const s of SPELLINGS) SPELLING_INDEX.set(s.words[0]!, [...(SPELLING_INDEX.get(s.words[0]!) ?? []), s]);

interface Reading { ingredients: Ingredient[]; unread: string[] }

/** Pulls the ingredients out of one piece of text and keeps every word it could not account for. */
function readText(text: string, noise: Set<string> = NOISE): Reading {
  const found = new Map<string, Ingredient>();
  const unread: string[] = [];
  // "A + B", "A/B" and "A and B" are separate ingredients: a salt name on its own in one of the parts is then not a salt but something missed.
  for (const part of text.split(/[+/,;&()]|\band\b|\bwith\b/i)) {
    const ws = words(part);
    let hits = 0;
    const left: string[] = [];
    for (let i = 0; i < ws.length; ) {
      const hit = SPELLING_INDEX.get(ws[i]!)?.find((s) => s.words.every((w, k) => ws[i + k] === w));
      if (hit) { for (const g of hit.ingredients) found.set(g.id, g); hits++; i += hit.words.length; } else { left.push(ws[i]!); i++; }
    }
    unread.push(...left.filter((w) => !isAmount(w) && !noise.has(w) && !(hits > 0 && SALT.has(w))));
  }
  return { ingredients: [...found.values()], unread };
}

export interface MedicineReading { label: string; ingredients: Ingredient[]; /** False when any part of the medicine could not be read. */ complete: boolean; unread: string[] }

/**
 * Works out what is in a medicine. The generic name decides when it reads cleanly (the brand name beside it then does not matter), but an
 * ingredient named anywhere counts: two texts that disagree are compared on everything either of them says.
 */
export function readMedicine(line: MedicineLine): MedicineReading {
  const m = line.medicine;
  const label = m ? [m.name, m.strength].filter(Boolean).join(" ") : line.name;
  const generic = m?.genericName?.trim() ? readText(m.genericName) : null;
  const named = m ? readText(m.name) : null;
  const typed = readText(line.name);
  const ingredients = [...new Map([generic, named, typed].flatMap((r) => r?.ingredients ?? []).map((i) => [i.id, i])).values()];
  const reads = (r: Reading | null) => !!r && r.ingredients.length > 0 && r.unread.length === 0;
  // Words typed on the prescription that the catalogue record does not contain might be another medicine altogether.
  const known = new Set(m ? words(`${m.name} ${m.strength ?? ""} ${m.genericName ?? ""}`) : []);
  const extra = m ? typed.unread.filter((w) => !known.has(w)) : [];
  const complete = m ? (reads(generic) || reads(named)) && extra.length === 0 && !(generic && generic.unread.length > 0) : reads(typed);
  const unread = complete ? [] : [...new Set([...(generic ?? named ?? typed).unread, ...extra])];
  return { label, ingredients, complete, unread };
}

const codeIn = (code: string, c: Pick<DrugClass, "atc" | "except">) => c.atc.some((p) => code.startsWith(p)) && !c.except?.some((p) => code.startsWith(p));
const inClass = (i: Ingredient, c: Pick<DrugClass, "atc" | "except">) => i.atc.some((code) => codeIn(code, c));
const classById = new Map(CLASSES.map((c) => [c.id, c]));

export type AllergyReading =
  | { kind: "DRUG"; classes: DrugClass[]; ingredients: Ingredient[]; unread: string[] }
  | { kind: "NON_DRUG" }
  | { kind: "NEGATIVE" }
  | { kind: "UNREADABLE" };

const NEGATIVE_SET = new Set(NEGATIVE);
const NON_DRUG_SET = new Set(NON_DRUG);

/** Understands one recorded allergy: a class ("sulfa"), an ingredient ("amoxycillin"), something that is not a medicine ("dust"), or none of these. */
export function readAllergy(text: string): AllergyReading {
  const whole = clean(text);
  if (NEGATIVE_SET.has(whole)) return { kind: "NEGATIVE" };
  const bare = words(text).filter((w) => !ALLERGY_NOISE.has(w)).join(" ");
  if (NON_DRUG_SET.has(whole) || NON_DRUG_SET.has(bare)) return { kind: "NON_DRUG" };
  // Classes first: a "tetracycline allergy" is an allergy to the tetracyclines.
  const classes: DrugClass[] = [];
  let rest = ` ${whole} `;
  const aliases = CLASSES.flatMap((c) => c.aliases.map((a) => ({ c, a: ` ${clean(a)} ` }))).sort((x, y) => y.a.length - x.a.length);
  // "penicillin v" and "benzathine penicillin" name an ingredient; leave those words for the ingredient reader.
  const named = readText(whole, ALLERGY_NOISE);
  for (const { c, a } of aliases) if (rest.includes(a)) { if (!classes.includes(c)) classes.push(c); rest = rest.replaceAll(a, "  "); }
  const own = classes.length ? readText(rest, ALLERGY_NOISE) : named;
  const ingredients = [...new Map([...named.ingredients, ...own.ingredients].filter((i) => !classes.some((c) => inClass(i, c))).map((i) => [i.id, i])).values()];
  if (!classes.length && !ingredients.length) return { kind: "UNREADABLE" };
  return { kind: "DRUG", classes, ingredients, unread: own.unread };
}

/** What an allergy covers in one word per term, for showing next to a typed entry. */
export function describeAllergy(text: string): { recognised: boolean; note: string } {
  const r = readAllergy(text);
  if (r.kind === "DRUG") {
    const covers = [...r.classes.map((c) => c.label), ...r.ingredients.map((i) => i.id)].join(", ");
    return { recognised: r.unread.length === 0, note: r.unread.length ? `Checked as ${covers}. Not understood: ${r.unread.join(" ")}` : `Checked as ${covers}` };
  }
  if (r.kind === "NON_DRUG") return { recognised: true, note: "Not a medicine: shown, not checked" };
  return { recognised: false, note: "Not recognised: every prescription will ask for a check by hand" };
}
export const saysNoAllergies = (text: string) => readAllergy(text).kind === "NEGATIVE";

/** The names staff can pick from, so that what they record can be checked. */
export const allergyTerms = (): { label: string; group: "class" | "ingredient" | "other" }[] => [
  ...CLASSES.map((c) => ({ label: c.id === "nsaids" ? "NSAIDs" : c.label.replace(/ \(.*\)/, "").replace(/^Sulfa.*$/, "Sulfa antibiotics"), group: "class" as const })),
  ...INGREDIENTS.filter((i) => i.id !== "penicillin (type not stated)").map((i) => { const n = i.id === "acetylsalicylic acid" ? "aspirin" : i.id; return { label: n.charAt(0).toUpperCase() + n.slice(1), group: "ingredient" as const }; }),
  ...["Latex", "Peanuts", "Egg", "Milk", "Shellfish", "Dust", "Pollen"].map((label) => ({ label, group: "other" as const })),
];

// ───────────── contrast ─────────────

/** Contrast media by the names they are recorded under: the generic names in ATC group V08 (https://atcddd.fhi.no/atc_ddd_index/?code=V08) and everyday words. */
const CONTRAST = /\b(contrast|dye|iohexol|iopamidol|iopromide|iodixanol|ioversol|iomeprol|iobitridol|ioxaglate|ioxitalamic|diatrizoate|amidotrizoate|gadolinium|gadobutrol|gadoter\w*|gadopentet\w*|gadodiamide|gadoxet\w*|gadobenic|omnipaque|visipaque|ultravist|urografin|gadovist|magnevist|dotarem)\b/i;
export interface ContrastConcern { allergy: string | null; level: "STOP" | "CHECK"; text: string }
/** What the recorded allergies say about giving contrast. Anything that cannot be read is named, never passed over. */
export function contrastConcerns(status: AllergyStatus, entries: AllergyEntry[]): ContrastConcern[] {
  if (!entries.length) return status === "NONE_KNOWN" ? [] : [{ allergy: null, level: "CHECK", text: "Nobody has recorded whether this patient has allergies. Ask before contrast is given." }];
  return entries.flatMap((e): ContrastConcern[] => {
    const said = [e.reaction, e.severity?.toLowerCase()].filter(Boolean).join(", ");
    if (CONTRAST.test(e.text)) return [{ allergy: e.text, level: "STOP", text: `Recorded allergy to contrast: ${e.text}${said ? ` (${said})` : ""}.` }];
    if (/\biod/i.test(e.text)) return [{ allergy: e.text, level: "CHECK", text: `Recorded allergy: ${e.text}. Ask whether it was to contrast or to something put on the skin.` }];
    return readAllergy(e.text).kind === "UNREADABLE" ? [{ allergy: e.text, level: "CHECK", text: `Recorded allergy "${e.text}" is not recognised. Ask whether it was to contrast.` }] : [];
  });
}

// ───────────── hospital rules ─────────────

/** A rule names an ingredient ("warfarin") or an ATC group ("M01A"). Returns how it was understood, or null when it could never match anything. */
export function readSelector(raw: string): { value: string; label: string } | null {
  const t = raw.trim();
  if (/^[A-Za-z]\d{2}([A-Za-z]([A-Za-z](\d{2})?)?)?$/.test(t)) {
    const code = t.toUpperCase();
    const members = INGREDIENTS.filter((i) => i.atc.some((c) => c.startsWith(code)));
    return members.length ? { value: `atc:${code}`, label: `ATC ${code} (${members.slice(0, 3).map((i) => i.id).join(", ")}${members.length > 3 ? ` and ${members.length - 3} more` : ""})` } : null;
  }
  if (byId.has(t.toLowerCase())) return { value: `ingredient:${t.toLowerCase()}`, label: t.toLowerCase() };
  const r = readText(t);
  return r.ingredients.length === 1 && r.unread.length === 0 ? { value: `ingredient:${r.ingredients[0]!.id}`, label: r.ingredients[0]!.id } : null;
}

function selects(selector: string, i: Ingredient): boolean {
  if (selector.startsWith("atc:")) return i.atc.some((c) => c.startsWith(selector.slice(4)));
  if (selector.startsWith("ingredient:") && byId.has(selector.slice(11))) return i.id === selector.slice(11);
  // A rule that cannot be read must stop the check, not be skipped.
  throw new Error(`Unreadable interaction rule "${selector}"`);
}

// ───────────── the check ─────────────

/** Groups where two members together are usual (tuberculosis and HIV treatment, vitamins and minerals), or that only mean "others". */
const isTherapyGroup = (g: string) => !(/X$/.test(g) && g !== "R06AX") && !/^(J04|J05AF|A11|A12|B03|A02A)/.test(g);
const NSAID_GROUP: Pick<DrugClass, "atc" | "except"> = { atc: ["M01A"], except: ["M01AX05", "M01AX21", "M01AX25"] };
const groupsOf = (i: Ingredient) => new Set(i.atc.map((c) => c.slice(0, 5)).filter((g) => g.length === 5 && isTherapyGroup(g)));
/** The group two different ingredients share, if taking both would usually mean the same treatment twice. */
function sharedTherapy(a: Ingredient, b: Ingredient): string | null {
  if (inClass(a, NSAID_GROUP) && inClass(b, NSAID_GROUP)) return "M01A, anti-inflammatory painkillers";
  const gb = groupsOf(b);
  for (const g of groupsOf(a)) if (gb.has(g)) return g;
  return null;
}

const RANK: Record<Level, number> = { STOP: 2, CHECK: 1, INFO: 0 };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Hit = { kind: "ALLERGY" | "ALLERGY_RELATED"; level: Level; detail: string; source: string | null };

/** The strongest thing that links one recorded allergy to one ingredient. */
function allergyHit(a: Extract<AllergyReading, { kind: "DRUG" }>, i: Ingredient): Hit | null {
  const hits: Hit[] = [];
  const betaLactams = classById.get("beta-lactams")!;
  if (a.ingredients.some((x) => x.id === i.id)) hits.push({ kind: "ALLERGY", level: "STOP", detail: `Contains ${i.id}, which the patient is recorded as allergic to.`, source: null });
  for (const c of a.classes) {
    if (!inClass(i, c)) continue;
    if (c.id === "nsaids" && inClass(i, COX2)) hits.push({ kind: "ALLERGY_RELATED", level: "CHECK", detail: `${cap(i.id)}: ${COX2.advice}`, source: COX2.source });
    else hits.push({ kind: "ALLERGY", level: "STOP", detail: `Contains ${i.id}, which belongs to: ${c.label}.`, source: null });
  }
  // The recorded allergy is to one member of a class and this is another member.
  for (const x of a.ingredients) {
    if (x.id === i.id) continue;
    for (const c of CLASSES) {
      if (c.id === "beta-lactams" || !inClass(x, c) || !inClass(i, c)) continue;
      if (c.id === "nsaids") hits.push(inClass(i, COX2) ? { kind: "ALLERGY_RELATED", level: "CHECK", detail: `${cap(i.id)}: ${COX2.advice}`, source: COX2.source } : { kind: "ALLERGY_RELATED", level: "CHECK", detail: `${cap(i.id)} and ${x.id} are both NSAIDs. ${NSAID_CROSS.advice}`, source: NSAID_CROSS.source });
      else hits.push(c.strict ? { kind: "ALLERGY", level: "STOP", detail: `Contains ${i.id}, in the same class as ${x.id}: ${c.label}.`, source: null } : { kind: "ALLERGY_RELATED", level: "CHECK", detail: `${cap(i.id)} is in the same class as ${x.id}: ${c.label}. Ask what the reaction was.`, source: null });
    }
  }
  const covers = (sel: string, classes: DrugClass[], ings: Ingredient[]) => (sel.startsWith("=") ? ings.some((x) => x.id === sel.slice(1)) : classes.some((c) => c.id === sel) || ings.some((x) => inClass(x, classById.get(sel)!)));
  for (const r of RELATIONS) {
    if (r.from.some((f) => covers(f, a.classes, a.ingredients)) && r.to.some((t) => covers(t, [], [i]))) hits.push({ kind: "ALLERGY_RELATED", level: r.level, detail: `${cap(i.id)}: ${r.advice}`, source: r.source });
  }
  if (!hits.length && inClass(i, betaLactams) && (a.classes.some((c) => c.atc.some((p) => p.startsWith("J01C") || p.startsWith("J01D"))) || a.ingredients.some((x) => inClass(x, betaLactams)))) {
    hits.push({ kind: "ALLERGY_RELATED", level: "CHECK", detail: `${cap(i.id)}: ${BETA_LACTAM_OTHER.advice}`, source: BETA_LACTAM_OTHER.source });
  }
  return hits.sort((x, y) => RANK[y.level] - RANK[x.level])[0] ?? null;
}

export function checkPrescription(input: CheckInput): SafetyAlert[] {
  if (input.lines.length === 0) return [];
  const alerts = new Map<string, SafetyAlert>();
  const add = (parts: (string | null | undefined)[], a: Omit<SafetyAlert, "key">) => {
    const key = [a.kind, ...parts.map((p) => clean(p ?? ""))].join("|").slice(0, 400);
    const had = alerts.get(key);
    if (had) { had.lines = [...new Set([...had.lines, ...a.lines])]; if (a.medicine && had.medicine !== a.medicine) had.medicine = [...new Set([had.medicine, a.medicine].filter(Boolean))].join(", "); if (RANK[a.level] > RANK[had.level]) had.level = a.level; } else alerts.set(key, { key, ...a });
  };
  const read = input.lines.map(readMedicine);
  const others = (input.others ?? []).map((o) => ({ ...readMedicine(o), from: o.from }));

  // Medicines that could not be read, or only in part. What was read is still compared below.
  read.forEach((r, i) => {
    if (r.complete) return;
    const part = r.ingredients.length > 0;
    add([r.label, r.unread.join(" ")], {
      kind: "MEDICINE_UNREADABLE", level: "CHECK", lines: [i], medicine: r.label, allergy: null, source: null,
      title: `${r.label}: could not be checked automatically`,
      detail: `${part ? `Only ${r.ingredients.map((x) => x.id).join(", ")} was recognised${r.unread.length ? `, not "${r.unread.join(" ")}"` : ""}.` : "Its ingredients are not recognised."} Check it by hand. Filling in its generic name in the medicine list lets it be checked next time.`,
    });
  });

  // Allergies.
  if (!input.allergy) {
    // At the counter somebody buys for themselves. At the bedside of an unknown patient somebody has to have asked, or looked, before a medicine goes in.
    add([], { kind: "ALLERGY_STATUS", lines: [], medicine: null, allergy: null, source: null, ...(input.stage === "PRESCRIBE"
      ? { level: "CHECK", title: "Allergies are not known", detail: "This patient has no record. Ask the patient or the family, and look for a card or a bracelet." }
      : { level: "INFO", title: "Allergies not checked: no patient linked", detail: "Ask the customer about allergies, or link a registered patient." }) });
  } else if (input.allergy.entries.length === 0) {
    if (input.allergy.status !== "NONE_KNOWN") {
      add([], { kind: "ALLERGY_STATUS", level: input.stage === "PRESCRIBE" ? "STOP" : "CHECK", lines: [], medicine: null, allergy: null, source: null, title: "Allergy status not recorded", detail: input.stage === "PRESCRIBE" ? "Nobody has recorded whether this patient has allergies. Ask, then record them or confirm there are none known." : "Nobody has recorded whether this patient has allergies. Ask the patient before handing over." });
    }
  } else {
    for (const e of input.allergy.entries) {
      const a = readAllergy(e.text);
      const said = [e.reaction, e.severity?.toLowerCase()].filter(Boolean).join(", ");
      const recorded = `Recorded allergy: ${e.text}${said ? ` (${said})` : ""}.`;
      if (a.kind === "NON_DRUG") {
        add([e.text], { kind: "ALLERGY_NOT_COMPARED", level: "INFO", lines: [], medicine: null, allergy: e.text, source: null, title: `Allergic to ${e.text}`, detail: "Not a medicine. Only active ingredients are compared, not what else a tablet or injection contains." });
        continue;
      }
      if (a.kind !== "DRUG" || a.unread.length > 0) {
        add([e.text, e.reaction, e.severity], {
          kind: "ALLERGY_UNREADABLE", level: "CHECK", lines: [], medicine: null, allergy: e.text, source: null, title: `Allergy "${e.text}" could not be checked automatically`,
          detail: a.kind === "NEGATIVE" ? "The allergy list holds words that mean none, but nobody has confirmed it. Ask the patient, then record \"No known allergies\"." : a.kind === "DRUG" ? `Only part of it was understood, not "${a.unread.join(" ")}". Compare it with every medicine here by hand.` : "It is not recognised. Compare it with every medicine here by hand.",
        });
      }
      if (a.kind !== "DRUG") continue;
      read.forEach((r, i) => {
        for (const ing of r.ingredients) {
          const hit = allergyHit(a, ing);
          if (hit) add([e.text, e.reaction, e.severity, ing.id], { kind: hit.kind, level: hit.level, lines: [i], medicine: r.label, allergy: e.text, source: hit.source, title: hit.kind === "ALLERGY" ? `${r.label}: patient is allergic to ${e.text}` : `${r.label}: related to recorded allergy ${e.text}`, detail: `${hit.detail} ${recorded}` });
        }
      });
    }
  }

  // The same ingredient, or the same kind of medicine, more than once.
  for (let i = 0; i < read.length; i++) {
    for (let j = i + 1; j < read.length; j++) {
      for (const x of read[i]!.ingredients) for (const y of read[j]!.ingredients) {
        if (x.id === y.id) add([x.id], { kind: "DUPLICATE_INGREDIENT", level: "STOP", lines: [i, j], medicine: `${read[i]!.label}, ${read[j]!.label}`, allergy: null, source: null, title: `${cap(x.id)} is in more than one medicine here`, detail: `${read[i]!.label} and ${read[j]!.label} both contain ${x.id}. Together they may exceed the intended dose.` });
        else {
          const g = sharedTherapy(x, y);
          const already = read[i]!.ingredients.some((q) => q.id === y.id) || read[j]!.ingredients.some((q) => q.id === x.id);
          if (g && !already) add([...[x.id, y.id].sort()], { kind: "DUPLICATE_THERAPY", level: "CHECK", lines: [i, j], medicine: `${read[i]!.label}, ${read[j]!.label}`, allergy: null, source: null, title: `${cap(x.id)} and ${y.id} are the same kind of medicine`, detail: `Both are in ATC group ${g}. Check that both are intended.` });
        }
      }
    }
    for (const o of others) {
      for (const x of read[i]!.ingredients) for (const y of o.ingredients) {
        // At the counter this is the prescriber's decision, already made: shown, not asked again.
        const level: Level = input.stage === "PRESCRIBE" ? "CHECK" : "INFO";
        if (x.id === y.id) add([x.id, "other", o.from], { kind: "DUPLICATE_INGREDIENT", level, lines: [i], medicine: read[i]!.label, allergy: null, source: null, title: `${cap(x.id)} is already on another prescription`, detail: `${o.label} on ${o.from} is still running and contains ${x.id}.` });
        else {
          const g = sharedTherapy(x, y);
          if (g) add([...[x.id, y.id].sort(), "other", o.from], { kind: "DUPLICATE_THERAPY", level, lines: [i], medicine: read[i]!.label, allergy: null, source: null, title: `${cap(x.id)}: a similar medicine is already running`, detail: `${o.label} on ${o.from} is still running. Both are in ATC group ${g}.` });
        }
      }
    }
  }

  // What this hospital has entered as rules, across everything the patient would be taking together.
  const all = [...read.map((r, i) => ({ r, i, from: null as string | null })), ...others.map((r) => ({ r, i: -1, from: r.from as string | null }))];
  for (const rule of input.rules ?? []) {
    const side = (sel: string) => all.flatMap((m) => m.r.ingredients.filter((x) => selects(sel, x)).map((x) => ({ m, x })));
    const as = side(rule.a), bs = side(rule.b);
    for (const a of as) for (const b of bs) {
      if (a.x.id === b.x.id || (a.m.from && b.m.from)) continue;
      const label = (z: typeof a) => `${z.m.r.label}${z.m.from ? ` (${z.m.from})` : ""}`;
      add([rule.id, ...[a.x.id, b.x.id].sort(), rule.severity, rule.advice], {
        kind: "INTERACTION", level: rule.severity === "CAUTION" ? "CHECK" : "STOP", lines: [a.m.i, b.m.i].filter((n) => n >= 0), medicine: [...new Set([label(a), label(b)])].join(", "), allergy: null, source: rule.source,
        title: `${cap(a.x.id)} with ${b.x.id}: ${rule.severity.toLowerCase()} (your hospital's rule)`, detail: rule.advice,
      });
    }
  }

  return [...alerts.values()].sort((a, b) => RANK[b.level] - RANK[a.level]);
}

// ───────────── reasons ─────────────

/** Why a written reason is not good enough, or null. Counted in letters and digits of any script, so dots and spaces do not help. */
export function reasonProblem(text: string | null | undefined): string | null {
  const chars = [...(text ?? "").toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
  if (chars.length < 10 || new Set(chars).size < 5) return "Write the clinical reason in a few words (at least 10 letters)";
  return null;
}

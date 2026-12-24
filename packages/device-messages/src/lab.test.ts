import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AstmError, ordersFor, parseAstm } from "./astm";
import { Hl7Error } from "./hl7";
import { labFromAstm, labFromHl7 } from "./lab";

const short = (m: { readings: { label: string; control: boolean; code: string; value: string; unit: string; status: string }[] }) => m.readings.map((r) => [r.label, r.control, r.code, r.value, r.unit, r.status]);
const H = "H|\\^&|||Analyser^1|||||||P|1|20261224100000";

describe("ASTM records", () => {
  it("reads samples, values, comments and controls", () => {
    const m = labFromAstm([H, "P|1|||PAT-9|Somebody^Real", "O|1|LAB-2026-00001^12||^^^GLU\\^^^CREA|R||||||N||||S", "R|1|^^^GLU^1|5.4|mmol/L|3.9^6.1|N||F||||20261224095500", "C|1|I|12^Sample short|I", "R|2|^^^CREA|<0.2|mg/dL||L\\A||F", "O|2|QC1||^^^GLU|R||||||X\\Q", "R|1|^^^GLU|7.1|mmol/L||||F", "L|1|N"].join("\r"));
    assert.deepEqual(short(m), [["LAB-2026-00001", false, "GLU", "5.4", "mmol/L", "F"], ["LAB-2026-00001", false, "CREA", "<0.2", "mg/dL", "F"], ["QC1", true, "GLU", "7.1", "mmol/L", "F"]]);
    assert.deepEqual([m.readings[0]!.at?.toISOString(), m.readings[0]!.note, m.readings[1]!.at, m.readings[1]!.flags], ["2026-12-24T04:25:00.000Z", "12 Sample short", null, "L, A"]);
    assert.ok(!JSON.stringify(m).includes("Somebody") && !JSON.stringify(m).includes("PAT-9"), "no patient is taken over");
  });
  it("uses the separators of the header and undoes the escapes", () => assert.deepEqual(short(labFromAstm(["H!~*%", "P!1", "O!1!A%F%1!!***K", "R!1!***K!4!mmol/L!!!!F", "L!1"].join("\n"))), [["A!1", false, "K", "4", "mmol/L", "F"]]));
  it("refuses what is cut off, joined, out of order or something else", () => { for (const t of ["", "hello", "H", "H||||", H, `${H}\rO|1|A`, `${H}\rL|1\r${H}\rL|1`, `${H}\rR|1|^^^K|4\rL|1`, `${H}\rO|1|A\rP|2\rR|1|^^^K|4\rL|1`]) assert.throws(() => labFromAstm(t), AstmError, t); });
  it("reads a question about one sample, not about everything, nor one that is withdrawn", () => { const q = (r: string) => labFromAstm(`${H}\r${r}\rL|1`).questions; assert.deepEqual([q("Q|1|^S-1||ALL||||||||O"), q("Q|1|S-2"), q("Q|1|ALL"), q("Q|1|^S-1||ALL||||||||A")], [["S-1"], ["S-2"], [], []]); });
  it("answers with tests and labels only, readable by itself", () => {
    const t = ordersFor([{ label: "S|1", codes: ["GLU", "A^B"] }, { label: "none", codes: [] }], new Date("2026-12-24T04:30:00Z")), r = parseAstm(t);
    assert.deepEqual(r.map((x) => x.type).join(""), "HPOL"); assert.deepEqual([r[2]!.part(3), r[2]!.part(5, 4), r[2]!.at(5), r[2]!.part(12), r[2]!.part(26), r[3]!.part(3)], ["S|1", "GLU", "^^^GLU\\^^^A&S&B", "N", "Q", "F"]); assert.match(t, /20261224100000/);
    assert.equal(parseAstm(ordersFor([{ label: "x", codes: [] }])).at(-1)!.part(3), "I");
  });
});

describe("HL7 of analysers", () => {
  const head = (t: string) => `MSH|^~\\&|AN|LAB|||20261224100000||${t}|1|P|2.5.1||||||UNICODE UTF-8`;
  const oru = [head("ORU^R01"), "PID|1||PAT^^^X||Real^Somebody", "OBR|1|PL-1|LAB-1^X|CBC|||20261224095000", "OBX|1|NM|HGB^Haemoglobin^LN||13.2|g/dL^x|12-16|N|||F", "NTE|1||Clumps", "OBX|2|SN|CRP^C-reactive||<^0.5|mg/L|||||F|||20261224095500", "OBX|3|ED|HIST||base64", "OBX|4|SN|TIT||^1^:^80||||||F", "OBX|5|CWE|HBSAG||NEG^Negative||||||F", "SPM|1|SP-1&A^SP-2&B|||||||||P", "OBR|2|PL-2|LAB-2", "OBX|1|NM|WBC||7|10*3/uL|||||C"].join("\r");
  it("reads ORU^R01, where the specimen follows its results", () => {
    assert.deepEqual(short(labFromHl7(oru, "OBR-3")), [["LAB-1", false, "HGB", "13.2", "g/dL", "F"], ["LAB-1", false, "CRP", "<0.5", "mg/L", "F"], ["LAB-1", false, "TIT", "1 : 80", "", "F"], ["LAB-1", false, "HBSAG", "Negative", "", "F"], ["LAB-2", false, "WBC", "7", "10*3/uL", "C"]]);
    assert.deepEqual(labFromHl7(oru, "OBR-2").readings.map((r) => r.label), ["PL-1", "PL-1", "PL-1", "PL-1", "PL-2"]); assert.deepEqual(labFromHl7(oru, "SPM-2").readings.map((r) => r.label), ["SP-1", "SP-1", "SP-1", "SP-1", ""]);
    const [a, b] = labFromHl7(oru, "OBR-3").readings; assert.deepEqual([a!.note, a!.at?.toISOString(), b!.at?.toISOString()], ["Clumps", "2026-12-24T04:20:00.000Z", "2026-12-24T04:25:00.000Z"]); assert.ok(!JSON.stringify(labFromHl7(oru, "OBR-3").readings).includes("Somebody"));
  });
  it("reads OUL^R22, where the specimen comes first, and its controls", () => {
    const m = labFromHl7([head("OUL^R22^OUL_R22"), "SPM|1|^F-9|||||||||P", "SAC|||TUBE-9", "OBR|1||X", "OBX|1|NM|GLU||5|mmol/L|||||F", "SPM|2|QC-1|||||||||Q", "OBR|1||Y", "OBX|1|NM|GLU||7|mmol/L|||||F"].join("\r"), "SPM-2");
    assert.deepEqual([m.event, short(m)], ["R22", [["F-9", false, "GLU", "5", "mmol/L", "F"], ["QC-1", true, "GLU", "7", "mmol/L", "F"]]]);
    assert.deepEqual(labFromHl7([head("OUL^R22"), "SPM|1|A", "SAC|||T-1", "OBX|1|NM|K||4||||||F", "SPM|2|B", "OBX|1|NM|K||5||||||F"].join("\r"), "SAC-3").readings.map((r) => r.label), ["T-1", ""], "a label is never carried over to the next tube");
  });
  it("refuses other messages", () => { for (const t of [head("ADT^A01"), head("ORU^R30"), "", oru.replace("|1|P|", "||P|")]) assert.throws(() => labFromHl7(t, "OBR-3"), Hl7Error); });
});

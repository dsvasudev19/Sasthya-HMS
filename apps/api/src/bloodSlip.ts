import { BLOOD_COMPONENTS, groupText, type BloodComponent } from "@hms/clinical-safety";
import type { BloodCentre, BloodCrossmatch, BloodIssue, BloodOverride, BloodRequest, BloodUnit } from "@hms/db";
import { Paper } from "./paper";
import type { Seller } from "./tax";

type Row = BloodIssue & { unit: BloodUnit; crossmatch: BloodCrossmatch | null; override: BloodOverride | null; request: BloodRequest; patient: { fullName: string; patientNo: string; gender: string | null; dateOfBirth: Date | null } };
const at = (d: Date) => d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** One A5 page: whose blood this is, what was tested, and room for the two people at the bedside to sign if the screen cannot be used. */
export function compatibilityPdf(x: Row, centre: BloodCentre | null, seller: Seller, who: (id: string | null | undefined) => string | null): Promise<Buffer> {
  const p = new Paper("A5", `Compatibility report ${x.unit.unitNo}`), L = 32, W = 356;
  let y = 28;
  y += p.text(seller.name, L, y, { width: W, size: 13, bold: true, color: "#0f5a5b" });
  y += p.text([centre?.name, centre?.licenceNo ? `${centre.kind === "LICENSED" ? "Licence" : "Approval"} ${centre.licenceNo}` : "", seller.address].filter(Boolean).join(" · "), L, y, { width: W, size: 8 }) + 6;
  p.line(L, y, L + W); y += 8;
  y += p.text("Compatibility report", L, y, { size: 12, bold: true }) + 6;
  const matched = x.crossmatch?.result === "COMPATIBLE", need = ["RED_CELLS", "WHOLE_BLOOD"].includes(x.component);
  if (need && !matched) { p.box(L, y, W, 34, "#fee2e2"); p.text("NOT CROSS-MATCHED. Given on a doctor's written word:", L + 8, y + 5, { size: 9.5, bold: true, color: "#991b1b" }); p.text(`${who(x.override?.doctorId) ?? ""}: ${x.override?.reason ?? ""}`.slice(0, 95), L + 8, y + 18, { width: W - 16, size: 8, color: "#991b1b" }); y += 42; }
  const row = (label: string, value: string, bold = false) => { p.text(label, L, y, { size: 8.5, color: "#5b6470" }); y += Math.max(12, p.text(value, L + 120, y, { width: W - 120, size: bold ? 11 : 9, bold })) + 5; };
  row("Patient", x.patient.fullName, true); row("Patient number", x.patient.patientNo, true); row("Patient's group", groupText(x.recipientAbo, x.recipientRh));
  p.line(L, y, L + W); y += 7;
  row("Bag number", x.unit.unitNo, true); row("Component", `${BLOOD_COMPONENTS[x.component as BloodComponent]}, ${x.unit.volumeMl} ml`); row("Bag's group", groupText(x.unitAbo, x.unitRh), true); row("Use before", at(x.unit.expiresAt));
  row("Cross-match", matched ? `Compatible (${x.crossmatch!.method === "AHG" ? "anti-human globulin" : "immediate spin"}), ${who(x.crossmatch!.testedBy) ?? ""}, ${at(x.crossmatch!.testedAt)}` : need ? "Not done before issue" : "Not needed for this component");
  row("Request", `${x.request.requestNo}, ${who(x.request.requestedBy) ?? ""}`); row("Issued", `${at(x.issuedAt)}, ${who(x.issuedBy) ?? ""} to ${x.takenBy}`);
  y += 4; p.line(L, y, L + W); y += 8;
  y += p.text("At the bedside, before it starts: two people read the wristband and the bag aloud and compare them with this report. If anything differs, do not start. Look at the bag for leaks, clots and colour.", L, y, { width: W, size: 8.5 }) + 26;
  for (const [i, t] of ["First check, name and time", "Second check, name and time"].entries()) { const X = L + i * 188; p.line(X, y, X + 168, "#6b7280"); p.text(t, X, y + 3, { size: 8, color: "#5b6470" }); }
  p.text("Stop the transfusion at the first sign of a reaction, keep the bag and the set, and call the blood bank.", L, 560, { width: W, size: 8, bold: true });
  return p.finish();
}

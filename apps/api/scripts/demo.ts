// `pnpm db:seed:demo` makes a hospital with 60 days of made-up work in it; `pnpm db:reset:demo` removes it again. docs/DEMO.md says how to show it.
import { createAdminDb } from "@hms/db";
import { createBlobs } from "../src/storage";
import { realHospitals, whyNot } from "./demo/allowed";
import { loadDemo } from "./demo/hospital";
import { resetDemo } from "./demo/reset";

const what = process.argv[2], refused = whyNot(process.env), say = (s: string) => console.log(s), stop = (s: string): never => { console.error(s); process.exit(1); };
if (refused) stop(refused);
const admin = createAdminDb();
try {
  if (what === "reset") {
    const gone = await resetDemo(admin, createBlobs());
    say(gone.length ? `Removed: ${gone.join(", ")}. No other hospital was touched.` : "There is no demonstration hospital here.");
  } else if (what === "load") {
    if (process.env["ALLOW_DEMO"] === "yes" && (await realHospitals(admin))) stop("There is a hospital with patients on this server that is not a demonstration. Nothing was loaded.");
    say("Making the demonstration hospital. This takes a few minutes.");
    const d = await loadDemo({ password: process.env["DEMO_PASSWORD"] || undefined, log: say }).catch(async (e) => { await resetDemo(admin, createBlobs()); throw e; }); // never leave half a hospital
    say(`\n${d.name} is ready: ${Object.entries(d.counts).map(([k, n]) => `${n} ${k}`).join(", ")}.\n\nSign in with (shown once):`);
    for (const s of d.staff) say(`  ${s.login.padEnd(24)} ${s.password.padEnd(18)} ${s.shows}`);
    say("\nIt shows today's queue as it stands now. Load it again on the day you show it: pnpm db:reset:demo, then pnpm db:seed:demo.");
  } else stop("Use: demo.ts load | reset");
} catch (e) { stop(e instanceof Error ? e.message : String(e)); } finally { await admin.$disconnect(); }
process.exit(0);

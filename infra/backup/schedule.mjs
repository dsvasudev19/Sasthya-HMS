// Stays running in the backup container: a backup every night, and a restore test after Sunday's. A failed one is tried again after an hour, three times.
import { spawn } from "node:child_process";
import path from "node:path";
import { log } from "./lib.mjs";

const at = process.env.BACKUP_AT ?? "01:30"; // India's time
if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) { console.error("BACKUP_AT must be a time like 01:30"); process.exit(1); }
const IST = 19_800_000, DAY = 86_400_000;
const untilNext = () => { const now = Date.now() + IST, [h, m] = at.split(":").map(Number), day = Math.floor(now / DAY) * DAY, t = day + (h * 60 + m) * 60_000; return (t > now ? t : t + DAY) - now; };
const run = (file) => new Promise((r) => { child = spawn(process.execPath, [path.join(import.meta.dirname, file)], { stdio: "inherit" }); child.on("close", (code) => { child = null; r(code === 0); }); });
let child = null, timer = null, stopping = false;
const sleep = (ms) => new Promise((r) => { timer = setTimeout(r, ms); });
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => { stopping = true; clearTimeout(timer); if (child) child.kill(s); else process.exit(0); });
const steadily = async (file) => { for (let i = 0; i < 4 && !stopping; i++) { if (await run(file)) return true; if (i < 3) await sleep(3_600_000); } return false; };
if (process.argv.includes("--now")) await steadily("backup.mjs");
while (!stopping) {
  const wait = untilNext(); log({ level: "info", msg: "next backup", inHours: Math.round(wait / 360_000) / 10 });
  await sleep(wait); if (stopping) break;
  const sunday = new Date(Date.now() + IST).getUTCDay() === 0;
  if ((await steadily("backup.mjs")) && sunday && process.env.RESTORE_DATABASE_URL) await steadily("rehearse.mjs");
}

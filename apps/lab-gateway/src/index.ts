// Takes results from laboratory analysers on the hospital's network and passes them on to Swasthya:   node dist/gateway.js gateway.json
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkConfig, Machine, type Log } from "./gateway";

const file = process.argv[2];
if (!file) { console.error("usage: node gateway.js <settings file>   (see gateway.example.json)"); process.exit(2); }
let c; try { c = checkConfig(JSON.parse(readFileSync(file, "utf8"))); } catch (e) { console.error(e instanceof SyntaxError ? "Settings: the file is not valid JSON" : (e as Error).message); process.exit(2); }
const log: Log = (machine, words) => console.log(`${new Date().toISOString()} ${machine}: ${words}`), folder = path.resolve(path.dirname(file), c.folder);
const machines = c.machines.map((m) => new Machine(m, { server: c.server, folder, host: c.host, log }));
try { for (const m of machines) await m.start(); } catch (e) { console.error(`Cannot listen: ${(e as Error).message}`); process.exit(1); }
const tidy = () => { for (const m of machines) try { m.queue.tidy(c.keepRefusedDays ?? 14); } catch { /* tried again tomorrow */ } };
tidy(); setInterval(tidy, 86_400_000).unref();
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => void Promise.all(machines.map((m) => m.stop())).then(() => process.exit(0)));

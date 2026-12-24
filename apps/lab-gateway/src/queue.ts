import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";

/**
 * Messages on their way to Swasthya, kept on this computer's disk until the server has taken them. A message is acknowledged to the machine only after it is here, so
 * neither a power cut nor a lost connection loses one. They hold patients' results: only the account that runs the gateway may read the folder.
 */
export class Queue {
  private n = 0;
  readonly waiting: string; readonly refused: string;
  constructor(folder: string) {
    this.waiting = path.join(folder, "waiting"); this.refused = path.join(folder, "refused");
    for (const d of [this.waiting, this.refused]) mkdirSync(d, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(this.waiting)) if (f.endsWith(".part")) rmSync(path.join(this.waiting, f), { force: true }); // cut off while being written, and never acknowledged
  }
  add(text: string): string {
    const name = `${String(Date.now()).padStart(14, "0")}-${String(process.pid).padStart(7, "0")}-${String(this.n++).padStart(8, "0")}.msg`, to = path.join(this.waiting, name), fd = openSync(`${to}.part`, "wx", 0o600);
    try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(`${to}.part`, to);
    try { const d = openSync(this.waiting, "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* Windows cannot do this for a folder */ }
    return name;
  }
  /** The oldest first: what was measured earlier arrives earlier. */
  list() { return readdirSync(this.waiting).filter((f) => f.endsWith(".msg")).sort(); }
  read(name: string) { return readFileSync(path.join(this.waiting, name), "utf8"); }
  done(name: string) { rmSync(path.join(this.waiting, name), { force: true }); }
  /** Not a message the server can read. Kept for a while, so that somebody can find out why; sending it again would not help. */
  refuse(name: string) { renameSync(path.join(this.waiting, name), path.join(this.refused, name)); }
  tidy(days: number, now = Date.now()) { for (const f of readdirSync(this.refused)) { const p = path.join(this.refused, f); if (now - statSync(p).mtimeMs > days * 86_400_000) rmSync(p, { force: true }); } }
}

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_SECRET } from "./helpers";

// Real processes for the tests that are about running several of them.
export const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
const docs = mkdtempSync(path.join(tmpdir(), "hms-servers-"));

export interface Server { url: string; port: number; process: ChildProcess; output: () => string; exited: Promise<number | null>; stop(signal?: NodeJS.Signals): Promise<number | null> }
export async function startApi(extra: Record<string, string> = {}): Promise<Server> {
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: path.join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env["PATH"], DATABASE_URL: process.env["DATABASE_URL"], NODE_ENV: "test", JWT_SECRET: APP_SECRET, PORT: String(port), HOST: "127.0.0.1", TRUST_PROXY: "1", DOCUMENTS_KEY: "cd".repeat(32), DOCUMENTS_DIR: docs, DB_POOL_MAX: "5", MESSAGING_PROVIDER: "console", ...extra },
  });
  let out = "";
  child.stdout!.on("data", (d) => { out += d; }); child.stderr!.on("data", (d) => { out += d; });
  const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || i > 300) throw new Error(`the server did not start:\n${out}`);
    if (await fetch(`${url}/ready`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { url, port, process: child, output: () => out, exited, stop: (signal = "SIGTERM") => { child.kill(signal); return exited; } };
}

/** Sends each request to the next server in turn and adds the visitor's address, as nginx, Caddy or a load balancer does. `from` stands for where the visitor is. */
export async function roundRobin(servers: () => Server[]): Promise<{ url: string; close(): void }> {
  let n = 0;
  const proxy = http.createServer((req, res) => {
    const to = servers()[n++ % servers().length]!, { "x-test-from": from, ...headers } = req.headers;
    const seen = req.headers["x-forwarded-for"];
    const up = http.request({ host: "127.0.0.1", port: to.port, method: req.method, path: req.url, headers: { ...headers, "x-forwarded-for": [seen, from ?? "192.0.2.1"].filter(Boolean).join(", ") } }, (r) => { res.writeHead(r.statusCode!, { ...r.headers, "x-served-by": String(to.port) }); r.pipe(res); });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  const port = await new Promise<number>((r) => proxy.listen(0, "127.0.0.1", () => r((proxy.address() as { port: number }).port)));
  return { url: `http://127.0.0.1:${port}`, close: () => { proxy.close(); proxy.closeAllConnections(); } };
}

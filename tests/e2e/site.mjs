// Serves a built web app the way it is served to hospitals: files, the app for every other address, /api passed on, and the same security headers.
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { root } from "../../scripts/testdb.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json" };
/** The headers of infra/nginx/site.conf.template, so that something the real server would block is blocked here too. */
const headers = (camera) => Object.fromEntries([...readFileSync(path.join(root, "infra/nginx/site.conf.template"), "utf8").split("location / {")[1].matchAll(/add_header (\S+) (?:"([^"]*)"|'([^']*)'|(\S+)) always/g)].map((m) => [m[1], (m[2] ?? m[3] ?? m[4]).replaceAll("${FRAME_ORIGIN}", "https://meet.jit.si").replaceAll("${CAMERA}", camera ? "(self)" : "()")]));

export function site(dir, port, api, camera) {
  const app = headers(camera), target = new URL(api);
  return new Promise((ready) => http.createServer((req, res) => {
    const url = req.url.split("?")[0];
    if (url.startsWith("/api/")) {
      const on = http.request({ hostname: target.hostname, port: target.port, path: req.url.slice(4), method: req.method, headers: { ...req.headers, "x-forwarded-for": req.socket.remoteAddress } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      on.on("error", () => { res.writeHead(502, { "content-type": "application/json" }).end('{"error":"The server cannot be reached"}'); }); req.pipe(on); return;
    }
    let file = path.join(dir, path.normalize(decodeURIComponent(url)));
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) { if (url.startsWith("/assets/")) { res.writeHead(404).end(); return; } file = path.join(dir, "index.html"); }
    res.writeHead(200, { ...app, "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  }).listen(port, "127.0.0.1", () => ready()));
}

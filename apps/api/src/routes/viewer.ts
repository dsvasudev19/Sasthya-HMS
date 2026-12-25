/**
 * A page that draws one of a patient's files. Android's web view cannot show a PDF by itself, and the app keeps documents inside itself, so it loads
 * this page instead. The drawing library comes from this server: no file and no address goes to anyone else.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

const pdfjs = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const DIRS = { build: "legacy/build", cmaps: "cmaps", standard_fonts: "standard_fonts", wasm: "wasm" } as const;

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5"><title>Document</title>
<style>body{margin:0;background:#6b7280;padding:8px}canvas,img{display:block;width:100%;height:auto;margin:0 auto 8px;background:#fff;max-width:900px}</style>
<body><script type="module" src="/dl/_viewer/viewer.mjs"></script>`;

// Says "shown" or "failed" to the app around it. A file link lasts two minutes; this reads the file straight away.
const SCRIPT = `
const tell = (m) => window.ReactNativeWebView?.postMessage(m)
try {
  const res = await fetch(location.pathname.replace(/\\/view\\/?$/, ''))
  if (!res.ok) throw new Error(String(res.status))
  if ((res.headers.get('content-type') || '').startsWith('image/')) {
    const img = new Image(); img.alt = ''; img.src = URL.createObjectURL(await res.blob()); document.body.append(img); await img.decode()
  } else {
    const lib = await import('/dl/_viewer/build/pdf.min.mjs')
    lib.GlobalWorkerOptions.workerSrc = '/dl/_viewer/build/pdf.worker.min.mjs'
    const pdf = await lib.getDocument({ data: await res.arrayBuffer(), cMapUrl: '/dl/_viewer/cmaps/', cMapPacked: true, standardFontDataUrl: '/dl/_viewer/standard_fonts/', wasmUrl: '/dl/_viewer/wasm/' }).promise
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n), scale = Math.min(3, (innerWidth * devicePixelRatio) / page.getViewport({ scale: 1 }).width)
      const viewport = page.getViewport({ scale }), canvas = document.createElement('canvas')
      canvas.width = viewport.width; canvas.height = viewport.height; document.body.append(canvas)
      await page.render({ canvas, viewport }).promise
      if (n === 1) tell('shown')
    }
  }
  tell('shown')
} catch (e) { console.error(e); tell('failed') }
`;

export function viewerRoutes(app: FastifyInstance) {
  // Its own rules: helmet's would also turn a developer's http addresses into https ones.
  const rules = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' blob: data:; font-src 'self' data: blob:; style-src 'unsafe-inline'; frame-ancestors 'none'";
  const page = (reply: import("fastify").FastifyReply, type: string, body: string | Buffer, cache: string) => reply.header("content-type", type).header("content-security-policy", rules).header("cache-control", cache).send(body);
  app.get("/dl/:token/view", async (_req, reply) => page(reply, "text/html; charset=utf-8", PAGE, "no-store"));
  app.get("/dl/_viewer/viewer.mjs", async (_req, reply) => page(reply, "text/javascript; charset=utf-8", SCRIPT, "no-cache"));
  app.get("/dl/_viewer/:dir/:file", async (req, reply) => {
    const { dir, file } = z.object({ dir: z.enum(["build", "cmaps", "standard_fonts", "wasm"]), file: z.string().regex(/^[\w-]+(\.[\w-]+)*$/) }).parse(req.params);
    const bytes = await readFile(join(pdfjs, DIRS[dir], file)).catch(() => null);
    if (!bytes) return reply.code(404).send({ error: "Not found" });
    const type = /\.m?js$/.test(file) ? "text/javascript" : file.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
    return page(reply, type, bytes, "public, max-age=86400");
  });
}

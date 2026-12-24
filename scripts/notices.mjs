// Lists the packages and fonts of others that we hand on, with their licences and copyright lines, as those licences ask.
//   pnpm notices           writes THIRD-PARTY-NOTICES.md, and the browser's part into the public folder of both web apps
//   pnpm notices --check   says whether they are up to date
// Fails when something that is served to customers has a licence that would put conditions on our own code (GPL, AGPL, SSPL and the like).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, ".."), check = process.argv.includes("--check");
/** Licences that ask only for their notice to be kept. "A OR B" is free when one of them is, "A AND B" when both are. */
const NAMES = new Set(["MIT", "MIT-0", "ISC", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "OFL-1.1", "Unlicense", "CC0-1.0", "CC-BY-4.0", "BlueOak-1.0.0", "Python-2.0", "Zlib", "WTFPL"]);
const free = (l) => { const x = l.replace(/[()]/g, ""); return / OR /.test(x) ? x.split(" OR ").some(free) : x.split(" AND ").every((n) => NAMES.has(n.trim())); };
const COPY = /^\s*(portions? )?(copyright|\(c\)|©)/i;

function packages(...apps) {
  const r = spawnSync("pnpm", [...apps.flatMap((a) => ["--filter", `@hms/${a}`]), "licenses", "list", "--prod", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, shell: process.platform === "win32" });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
  const out = new Map();
  for (const [licence, list] of Object.entries(JSON.parse(r.stdout))) for (const p of list) p.paths.forEach((dir, i) => {
    const about = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    if (about.os || about.cpu) return; // the same package once more for one kind of computer; which one is installed differs
    const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying)/i.test(f) && !/\.(js|ts)$/.test(f)), text = file ? readFileSync(path.join(dir, file), "utf8").replace(/\r/g, "").trim() : "", version = p.versions[i] ?? p.versions[0];
    const notice = readdirSync(dir).find((f) => /^notice/i.test(f));
    out.set(`${p.name}@${version}`, { name: p.name, version, licence, text, notice: notice ? readFileSync(path.join(dir, notice), "utf8").trim() : "", author: p.author ?? "", home: p.homepage ?? "" });
  });
  return [...out.values()].sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1));
}

/** Packages under the same words are listed together, each with its own copyright line. */
function texts(list) {
  const groups = new Map();
  for (const p of list) {
    const lines = p.text.split("\n"), own = lines.filter((l) => COPY.test(l) && l.length < 200 && !/copyright (notice|holder|owner|and|or|license|interest|laws)/i.test(l)).map((l) => l.trim()), body = lines.filter((l) => !own.includes(l.trim())).join("\n").trim();
    const key = p.text ? body.replace(/[\s*#>"'`“”-]+/g, " ").toLowerCase() : `none:${p.licence}`, g = groups.get(key) ?? { licence: p.licence, body, list: [] };
    g.list.push(`- ${p.name} ${p.version}${own.length ? `: ${own.join("; ")}` : p.author ? `: ${p.author}` : ""}`); if (p.notice) g.list.push(...p.notice.split("\n").map((l) => `  > ${l}`)); groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.list.length - a.list.length || (a.list[0] < b.list[0] ? -1 : 1)).map((g) => `### ${g.licence}\n\n${g.list.join("\n")}\n\n${g.body ? `\`\`\`text\n${g.body}\n\`\`\`` : "The package names this licence but brings no text of its own."}`).join("\n\n");
}
const count = (list) => Object.entries(Object.groupBy(list, (p) => p.licence)).sort((a, b) => b[1].length - a[1].length).map(([l, x]) => `| ${l} | ${x.length} |`).join("\n");

const server = packages("api", "worker"), browser = packages("web-admin", "web-platform"), phone = packages("mobile-staff", "mobile-patient"), served = [...server, ...browser];
const strange = (list) => list.filter((p) => !free(p.licence)), wrong = strange(served), odd = strange(phone);
const table = (l) => `| Licence | Packages |\n|---|---|\n${count(l)}`;
const doc = `# Third-party notices

Made by \`pnpm notices\`. Do not edit by hand.

Our own code uses the work of others, listed here with their licences. Nothing in the server or browser programs has a copyleft licence (GPL, LGPL, AGPL, MPL, SSPL)${wrong.length ? ", **except those marked below**" : ""}.${odd.length ? ` Among the packages of the phone apps, ${odd.map((p) => `${p.name} is under ${p.licence}`).join(", ")}: a tool that Expo uses while building, not part of the app.` : " The same holds for the phone apps."}

**Fonts.** Inter and Plus Jakarta Sans (screens) and Noto Sans (printed papers) are under the SIL Open Font License 1.1. They may be used and handed on with the program, with their notice, but not sold by themselves.

**Programs beside ours** that \`infra/compose\` downloads unchanged, each under its own licence: PostgreSQL (PostgreSQL License), Caddy and Prometheus (Apache-2.0), and, only with \`--profile monitoring\`, Grafana, which is under **AGPL-3.0**: use it unchanged, or publish your changes. Redis is optional and not included; its licence depends on the version.

## On the server

${table(server)}

${texts(server)}

## In the browser

${table(browser)}

${texts(browser)}

## In the phone apps

Expo's own building tools are in this list too, because Expo ships them in one package.

${table(phone)}

${texts(phone)}
`;
const page = `The hospital and operator screens contain these packages and fonts of others.\n\n${texts(browser)}\n`.replace(/^```(text)?$/gm, "").replace(/^### /gm, "== ");
const files = { "THIRD-PARTY-NOTICES.md": doc, "apps/web-admin/public/third-party-notices.txt": page, "apps/web-platform/public/third-party-notices.txt": page };
if (wrong.length) { console.error(`Not allowed in what we serve: ${wrong.map((p) => `${p.name} ${p.version} (${p.licence})`).join(", ")}`); process.exitCode = 1; }
for (const [f, text] of Object.entries(files)) {
  const at = path.join(root, f), had = existsSync(at) ? readFileSync(at, "utf8").replace(/\r\n/g, "\n") : "";
  if (check && had !== text) { console.error(`${f} is out of date. Run: pnpm notices`); process.exitCode = 1; }
  if (!check) writeFileSync(at, text);
}
console.log(`${server.length} packages on the server, ${browser.length} in the browser, ${phone.length} in the phone apps${odd.length ? `; look at ${odd.map((p) => `${p.name} (${p.licence})`).join(", ")}` : ""}`);

/** Settings are checked once, at the start, and every problem is named at once: a server that starts with a hole in its settings fails later, on a patient. */
export interface Rule {
  name: string;
  /** Always needed, needed only with NODE_ENV=production, or needed when another setting asks for it. */
  need?: "always" | "production" | ((env: Env) => boolean);
  test?: (v: string, env: Env) => string | null;
  hint?: string;
}
export type Env = Record<string, string | undefined>;

const url = (...schemes: string[]) => (v: string) => { try { return schemes.includes(new URL(v).protocol.slice(0, -1)) ? null : `must start with ${schemes.join(" or ")}://`; } catch { return "is not a complete address"; } };
export const is = {
  url,
  webUrl: (v: string, env: Env) => url("http", "https")(v) ?? (env["NODE_ENV"] === "production" && !v.startsWith("https://") && !/^http:\/\/(localhost|127\.)/.test(v) ? "must be https:// in production" : null),
  origins: (v: string) => v.split(",").map((o) => (o.trim() === "*" ? "must list each address, not *" : /\/$/.test(o.trim()) ? `${o.trim()} must not end with a slash` : url("http", "https")(o.trim()))).find(Boolean) ?? null,
  port: (v: string) => (/^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536 ? null : "must be a port number"),
  whole: (min: number, max: number) => (v: string) => (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max ? null : `must be a whole number from ${min} to ${max}`),
  oneOf: (...xs: string[]) => (v: string) => (xs.includes(v) ? null : `must be one of ${xs.join(", ")}`),
  hex64: (v: string) => (/^[0-9a-f]{64}$/i.test(v) ? null : "must be 64 hex characters (openssl rand -hex 32)"),
  secret: (min: number) => (v: string) => (v.length < min ? `must be at least ${min} characters` : /CHANGE_ME|^secret|example/i.test(v) ? "still holds the example value" : new Set(v).size < 10 ? "is too simple; use openssl rand -hex 32" : null),
  appRole: (v: string) => { const bad = url("postgresql", "postgres")(v); return bad ?? (/CHANGE_ME/.test(v) ? "still holds the example password" : /^postgres(ql)?:\/\/hms_migrator[:@]/.test(v) ? "must use the application role (hms_app), never the owner role" : null); },
};

export function checkEnv(rules: Rule[], env: Env = process.env): string[] {
  const problems: string[] = [];
  for (const r of rules) {
    const v = env[r.name];
    const needed = r.need === "always" || (r.need === "production" && env["NODE_ENV"] === "production") || (typeof r.need === "function" && r.need(env));
    if (!v) { if (needed) problems.push(`${r.name} is not set${r.hint ? `: ${r.hint}` : ""}`); continue; }
    const wrong = r.test?.(v, env);
    if (wrong) problems.push(`${r.name} ${wrong}`); // never the value: it may be a password
  }
  return problems;
}
export function requireEnv(service: string, rules: Rule[], env: Env = process.env): void {
  const p = checkEnv(rules, env);
  if (p.length === 0) return;
  console.error(`${service} cannot start. Fix ${p.length === 1 ? "this setting" : `these ${p.length} settings`}:\n${p.map((x) => ` - ${x}`).join("\n")}`);
  process.exit(1);
}

const s3 = (env: Env) => env["DOCUMENTS_STORE"] === "s3";
export const DATABASE_RULES: Rule[] = [
  { name: "DATABASE_URL", need: "always", test: is.appRole, hint: "the hms_app connection address" },
  { name: "DATABASE_DIRECT_URL", test: is.appRole },
  { name: "NODE_ENV", test: is.oneOf("production", "development", "test") },
  { name: "DB_POOL_MAX", test: is.whole(1, 200) }, { name: "DB_STATEMENT_TIMEOUT_MS", test: is.whole(0, 3_600_000) }, { name: "DB_LOCK_TIMEOUT_MS", test: is.whole(0, 3_600_000) },
  { name: "DB_TRANSACTION_MS", test: is.whole(1_000, 600_000) }, { name: "LOG_LEVEL", test: is.oneOf("trace", "debug", "info", "warn", "error", "fatal", "silent") },
];
export const MESSAGING_RULES: Rule[] = [
  { name: "MESSAGING_PROVIDER", need: "production", test: (v, env) => is.oneOf("console", "webhook", "gupshup")(v) ?? (v === "console" && env["NODE_ENV"] === "production" ? "must not be console in production: it sends nothing" : null), hint: "gupshup, or webhook for a gateway of your own" },
  { name: "MESSAGING_WEBHOOK_URL", need: (e) => e["MESSAGING_PROVIDER"] === "webhook", test: is.webUrl }, { name: "MESSAGING_WEBHOOK_TOKEN", need: (e) => e["MESSAGING_PROVIDER"] === "webhook" },
  { name: "GUPSHUP_USER_ID", need: (e) => e["MESSAGING_PROVIDER"] === "gupshup", test: (v) => (/^\d+$/.test(v) ? null : "must be digits only") }, { name: "GUPSHUP_PASSWORD", need: (e) => e["MESSAGING_PROVIDER"] === "gupshup" },
  { name: "SMS_SENDER_ID", need: (e) => e["MESSAGING_PROVIDER"] === "gupshup", test: (v) => (/^[A-Za-z]{6}$/.test(v) ? null : "must be the 6-letter header registered with DLT") },
  { name: "SMS_DLT_ENTITY_ID", need: (e) => e["MESSAGING_PROVIDER"] === "gupshup", test: (v) => (/^\d{10,25}$/.test(v) ? null : "must be the entity number from the DLT portal") },
  { name: "SMS_DLT_TEMPLATES", need: (e) => e["MESSAGING_PROVIDER"] === "gupshup", hint: "the file that lists the approved template ids" },
  { name: "MESSAGE_REPORTS_TOKEN", need: (e) => e["MESSAGING_PROVIDER"] === "gupshup" && e["NODE_ENV"] === "production", test: is.secret(24), hint: "a long random value the gateway repeats with each delivery report" },
  { name: "WHATSAPP_PHONE_NUMBER_ID", need: (e) => !!e["WHATSAPP_ACCESS_TOKEN"], test: (v) => (/^\d{5,20}$/.test(v) ? null : "must be the phone number id from Meta, digits only (not the phone number)") },
  { name: "WHATSAPP_ACCESS_TOKEN", need: (e) => !!e["WHATSAPP_PHONE_NUMBER_ID"] }, { name: "WHATSAPP_API_VERSION", test: (v) => (/^v\d+\.\d+$/.test(v) ? null : "must look like v24.0") }, { name: "WHATSAPP_API_URL", test: is.webUrl },
  { name: "SMTP_URL", test: is.url("smtp", "smtps") }, { name: "SMTP_FROM", need: (e) => !!e["SMTP_URL"], test: (v) => (/@/.test(v) ? null : "must be an email address") },
  { name: "PUSH_PROVIDER", test: is.oneOf("console", "expo", "off") },
];
export const DOCUMENT_RULES: Rule[] = [
  { name: "DOCUMENTS_STORE", test: is.oneOf("disk", "s3") },
  { name: "DOCUMENTS_KEY", need: (e) => e["NODE_ENV"] === "production" && !e["DOCUMENTS_KEYS"], test: is.hex64, hint: "patient files are always encrypted; make one with openssl rand -hex 32 and keep a copy outside this server" },
  { name: "DOCUMENTS_DIR", need: (e) => e["NODE_ENV"] === "production" && !s3(e), hint: "a folder on a disk that is backed up" },
  { name: "S3_ENDPOINT", need: s3, test: is.webUrl }, { name: "S3_BUCKET", need: s3 }, { name: "S3_REGION", need: s3 }, { name: "S3_ACCESS_KEY_ID", need: s3 }, { name: "S3_SECRET_ACCESS_KEY", need: s3 },
];

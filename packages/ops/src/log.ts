import pino, { type Logger } from "pino";
import { scrub } from "./scrub";

export type { Logger } from "pino";

const clean = (v: unknown, depth = 0): unknown => {
  if (typeof v === "string") return scrub(v);
  if (v instanceof Error) return errorOf(v);
  if (depth < 4 && Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
  if (depth < 4 && v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, depth + 1)]));
  return v;
};
export const errorOf = (e: Error & { code?: unknown }) => ({ type: e.name, message: scrub(e.message ?? ""), ...(e.code ? { code: String(e.code) } : {}), stack: e.stack ? scrub(e.stack.split("\n").slice(0, 12).join("\n")) : undefined });

/** One JSON object a line on standard output: time, level, service, and whatever the event adds. Every string is scrubbed, whoever wrote it. */
export function createLogger(service: string, opts: { level?: string; destination?: { write(line: string): void } } = {}): Logger {
  return pino({
    level: opts.level ?? process.env["LOG_LEVEL"] ?? "info",
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }), log: (o) => clean(o) as Record<string, unknown> },
    serializers: { err: (e: unknown) => (e instanceof Error ? errorOf(e) : clean(e)), req: () => undefined, res: () => undefined },
    hooks: { logMethod(args, method) { method.apply(this, args.map((a) => (typeof a === "string" ? scrub(a) : a)) as Parameters<typeof method>); } },
  }, opts.destination as never);
}

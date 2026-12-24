import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * Sending to an address another system chose. A hospital's own network must not be reachable through it: https only, no credentials in the address, every
 * address the name resolves to must be public, and the connection goes to exactly the address that was checked. Redirects are not followed.
 */
const inside = new BlockList();
// IANA special-purpose registries: https://www.iana.org/assignments/iana-ipv4-special-registry and iana-ipv6-special-registry
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) inside.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20], ["5f00::", 16]] as const) inside.addSubnet(net, bits, "ipv6");
const outside = new BlockList(); outside.addSubnet("2000::", 3, "ipv6"); // the only range of IPv6 given out for public use
/** The IPv4 address hidden in ::ffff:a.b.c.d or its hexadecimal form. */
const mapped = (ip: string) => { const m = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(ip); return !m ? null : m[1] ?? [m[2]!, m[3]!].flatMap((h) => { const n = parseInt(h, 16); return [n >> 8, n & 255]; }).join("."); };
export function isPublicAddress(ip: string): boolean {
  const v4 = isIP(ip) === 4 ? ip : mapped(ip);
  if (v4) return !inside.check(v4, "ipv4");
  return isIP(ip) === 6 && outside.check(ip, "ipv6") && !inside.check(ip, "ipv6");
}

export class UnsafeAddress extends Error {}
/** Whether an address may be stored as somewhere to send to. The names are looked up again, and checked again, when something is sent. */
export function checkedUrl(raw: string, allowPrivate = false): URL {
  const u = URL.canParse(raw) ? new URL(raw) : null;
  if (!u || u.username || u.password || (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:"))) throw new UnsafeAddress("The address must be https, without a user name");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && isIP(host) && !isPublicAddress(host)) throw new UnsafeAddress("The address is not on the public internet");
  return u;
}

const MAX_ANSWER = 64 * 1024;
export async function postJson(raw: string, body: unknown, headers: Record<string, string>, o: { allowPrivate: boolean; timeoutMs?: number }): Promise<{ status: number }> {
  const u = checkedUrl(raw, o.allowPrivate), host = u.hostname.replace(/^\[|\]$/g, ""), timeoutMs = o.timeoutMs ?? 20_000;
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  const to = found[0];
  if (!to || (!o.allowPrivate && !found.every((f) => isPublicAddress(f.address)))) throw new UnsafeAddress("The address is not on the public internet");
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    // `lookup` hands back the address checked above, so the name cannot mean something else a moment later. TLS still checks the certificate against the name.
    const pinned = ((_h: string, opt: { all?: boolean }, done: (e: null, a: unknown, f?: number) => void) => (opt.all ? done(null, [to]) : done(null, to.address, to.family))) as never;
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, { method: "POST", lookup: pinned, agent: false, headers: { ...headers, "content-type": "application/json", "content-length": data.length } }, (res) => {
      let size = 0;
      res.on("data", (c: Buffer) => { if ((size += c.length) > MAX_ANSWER) req.destroy(new Error("The answer is too long")); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
      res.on("error", reject);
    });
    const timer = setTimeout(() => req.destroy(new Error("No answer in time")), timeoutMs);
    req.on("error", reject); req.on("close", () => clearTimeout(timer));
    req.end(data);
  });
}

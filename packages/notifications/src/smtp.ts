import { createTransport, type TransportOptions, type Transporter } from "nodemailer";
import { ProviderError, type MessageProvider, type OutgoingMessage } from "./provider";

/**
 * Email over SMTP (smtps://user:password@host:465, or smtp:// with STARTTLS on 587). Plain text only: these mails carry a code or a link, and plain
 * text cannot hide where a link goes.
 */
export class SmtpProvider implements MessageProvider {
  readonly name = "smtp";
  readonly email = true;
  readonly idempotent = false;
  private mail: Transporter;
  constructor(url: string, private from: string, o: { timeoutMs?: number; requireTls?: boolean } = {}) {
    if (!from) throw new Error("SMTP_FROM is required with SMTP_URL");
    const u = new URL(url), secure = u.protocol === "smtps:", t = o.timeoutMs ?? 10_000;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    this.mail = createTransport({
      host: u.hostname, port: Number(u.port) || (secure ? 465 : 587), secure, requireTLS: o.requireTls ?? (!secure && !local), // a password must not cross the network in the clear
      ...(u.username ? { auth: { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } } : {}),
      pool: true, maxConnections: 3, connectionTimeout: t, greetingTimeout: t, socketTimeout: t, disableFileAccess: true, disableUrlAccess: true,
    } as TransportOptions);
  }
  async send(m: OutgoingMessage) {
    if (m.channel !== "EMAIL") throw new ProviderError("this sends email only", false);
    try {
      const host = this.from.split("@")[1]?.replace(/>.*$/, "") ?? "localhost";
      const r = await this.mail.sendMail({ from: this.from, to: { name: "", address: m.to }, subject: (m.subject ?? "Swasthya").replace(/[\r\n]+/g, " "), text: m.body, messageId: `<${m.reference}@${host}>`, headers: { "auto-submitted": "auto-generated" } });
      return { providerRef: r.messageId };
    } catch (e) {
      const err = e as Error & { code?: string; responseCode?: number; command?: string };
      if (err.code === "EAUTH" || err.code === "ETLS") throw new ProviderError("the mail server refused our sign-in", false, "account");
      if (err.responseCode && err.responseCode >= 500) throw new ProviderError(`the mail server refused it (${err.responseCode})`, false);
      if (err.responseCode) throw new ProviderError(`the mail server is not ready (${err.responseCode})`, true);
      if (["ECONNECTION", "EDNS", "ECONNREFUSED"].includes(err.code ?? "") || err.command === "CONN") throw new ProviderError(`the mail server cannot be reached (${err.code})`, true);
      throw new ProviderError(`the mail server did not answer (${err.code ?? err.name})`, false, "uncertain");
    }
  }
  async close() { this.mail.close(); }
}

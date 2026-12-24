import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { GupshupProvider, readDltTemplates } from "./gupshup";
import { SmtpProvider } from "./smtp";
import { SECRET_TEMPLATES } from "./templates";
import { WhatsappProvider } from "./whatsapp";

export interface OutgoingMessage {
  to: string; // E.164, e.g. +919876543210, or an email address when the channel is EMAIL
  body: string;
  channel: "SMS" | "WHATSAPP" | "EMAIL";
  /** Email only. */
  subject?: string;
  template: string;
  /** What the template's blanks were filled with. SMS gateways in India check the text against the approved template. */
  vars?: Record<string, string | number>;
  language?: string;
  /** Our message id: the same for every try of one message, and echoed back in delivery reports. */
  reference: string;
  /** The PDF that goes with it on WhatsApp: its bytes, or an address where Meta may fetch it. */
  document?: { filename: string } & ({ bytes: Uint8Array } | { link: string });
}

/**
 *  message    this message will never go (a wrong number, a text that was not approved)
 *  temporary  worth trying again in a while
 *  uncertain  the gateway was asked and did not answer: it may or may not have gone out
 *  account    nothing will go until someone fixes the account (a wrong password, no balance)
 */
export type FailureKind = "message" | "temporary" | "uncertain" | "account";
export class ProviderError extends Error {
  retryable: boolean;
  kind: FailureKind;
  /** WhatsApp cannot reach this person (or cannot be used at all just now), but a text message can. */
  useSms?: boolean;
  constructor(message: string, retryable: boolean, kind: FailureKind = retryable ? "temporary" : "message") {
    super(message);
    this.retryable = retryable;
    this.kind = kind;
  }
}

export interface MessageProvider {
  readonly name: string;
  /** Whether email can be sent too. Sign-in codes and invitations use it when a person has no mobile number. */
  readonly email?: boolean;
  /** Asked twice with the same reference, it sends once. Without this, a send whose answer was lost is never repeated by itself. */
  readonly idempotent?: boolean;
  /** The same for one channel, where a connection is made of several services. */
  repeatsSafely?(channel: OutgoingMessage["channel"]): boolean;
  /** WhatsApp is connected. */
  readonly whatsapp?: boolean;
  /** False when only approved texts may be sent, so staff cannot write a message of their own. */
  readonly freeText?: boolean;
  /** Resolves with the provider's message id; throws ProviderError. */
  send(m: OutgoingMessage): Promise<{ providerRef: string; /** Which gateway took it, when there are several. */ provider?: string }>;
}

/** A failed call to another service, sorted by whether the request can have arrived there. */
export function networkError(e: unknown): ProviderError {
  const err = e as Error & { code?: string; cause?: { code?: string } };
  const code = err.cause?.code ?? err.code ?? err.name;
  const neverArrived = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(code);
  return new ProviderError(neverArrived ? `gateway unreachable (${code})` : `gateway did not answer (${code})`, neverArrived, neverArrived ? "temporary" : "uncertain");
}

/**
 * Development provider: prints the message and remembers it. It refuses to work in production. Codes and links that open an account are
 * printed only when the developer asked for them with AUTH_DEV_CODES=true.
 */
export class ConsoleProvider implements MessageProvider {
  readonly name = "console";
  readonly email = true;
  readonly idempotent = true;
  readonly sent: OutgoingMessage[] = [];
  async send(m: OutgoingMessage) {
    if (process.env["NODE_ENV"] === "production") throw new ProviderError("no message provider is connected", false, "account");
    this.sent.push(m);
    const hide = SECRET_TEMPLATES.includes(m.template) && process.env["AUTH_DEV_CODES"] !== "true";
    if (process.env["NODE_ENV"] !== "test") console.log(`[sms:${m.channel}] to ${hide ? `...${m.to.slice(-4)}` : m.to}: ${hide ? `(${m.template}, hidden; set AUTH_DEV_CODES=true to see it)` : m.body}`);
    return { providerRef: `console-${randomUUID()}` };
  }
}

/**
 * Posts every message as JSON to a gateway you control, for WhatsApp or an SMS service that has no adapter here. It must treat the `reference`
 * (also sent as the Idempotency-Key header) as the message's identity: the same one twice is sent once. Its delivery reports come back to
 * POST /webhooks/messages/webhook, signed as described there.
 */
export class WebhookProvider implements MessageProvider {
  readonly name = "webhook";
  readonly idempotent = true;
  constructor(private url: string, private token: string, private timeoutMs = 10_000, readonly email = false) {}
  async send(m: OutgoingMessage) {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.token}`, "idempotency-key": m.reference },
        body: JSON.stringify(m), redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) { throw networkError(e); }
    if (!res.ok) throw new ProviderError(`gateway answered ${res.status}`, res.status === 429 || res.status >= 500, res.status === 401 || res.status === 403 ? "account" : undefined);
    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return { providerRef: body.id ?? `webhook-${m.reference}` };
  }
}

/** Sends each channel through the service that handles it. */
class Router implements MessageProvider {
  readonly name: string; readonly email: boolean; readonly idempotent: boolean; readonly freeText: boolean; readonly whatsapp: boolean;
  constructor(private by: Partial<Record<OutgoingMessage["channel"], MessageProvider>>) {
    const all = [...new Set(Object.values(by))];
    this.name = all.map((p) => p.name).join("+"); this.email = !!by.EMAIL; this.idempotent = all.every((p) => p.idempotent); this.freeText = by.SMS?.freeText !== false; this.whatsapp = !!by.WHATSAPP?.whatsapp;
  }
  repeatsSafely(channel: OutgoingMessage["channel"]) { return !!this.by[channel]?.idempotent; }
  async send(m: OutgoingMessage) {
    const p = this.by[m.channel];
    if (!p) throw new ProviderError(`${m.channel === "WHATSAPP" ? "WhatsApp" : m.channel === "EMAIL" ? "Email" : "SMS"} is not connected on this installation`, false);
    return { provider: p.name, ...(await p.send(m)) };
  }
}

/** SMS by MESSAGING_PROVIDER, email by SMTP, and WhatsApp by Meta's Cloud API: each as soon as its own settings are there. */
export function createProvider(env: Record<string, string | undefined> = process.env): MessageProvider {
  const kind = env["MESSAGING_PROVIDER"] ?? "console";
  const smtp = env["SMTP_URL"] ? new SmtpProvider(env["SMTP_URL"], env["SMTP_FROM"] ?? "") : undefined;
  const url = env["MESSAGING_WEBHOOK_URL"], token = env["MESSAGING_WEBHOOK_TOKEN"];
  const hook = url && token ? new WebhookProvider(url, token, undefined, env["MESSAGING_EMAIL"] === "true") : undefined; // set it when your gateway also accepts channel EMAIL
  const need = (k: string, by: string) => { const v = env[k]; if (!v) throw new Error(`${k} is required for ${by}`); return v; };
  const whatsapp = env["WHATSAPP_PHONE_NUMBER_ID"] ? new WhatsappProvider({ phoneNumberId: env["WHATSAPP_PHONE_NUMBER_ID"], token: need("WHATSAPP_ACCESS_TOKEN", "WhatsApp"), version: env["WHATSAPP_API_VERSION"], url: env["WHATSAPP_API_URL"] }) : undefined;
  if (kind === "webhook") {
    if (!hook) throw new Error("MESSAGING_WEBHOOK_URL and MESSAGING_WEBHOOK_TOKEN are required for the webhook provider");
    return smtp || whatsapp ? new Router({ SMS: hook, WHATSAPP: whatsapp ?? hook, ...(smtp ? { EMAIL: smtp } : hook.email ? { EMAIL: hook } : {}) }) : hook;
  }
  if (kind === "gupshup") {
    const by = "the gupshup provider";
    const sms = new GupshupProvider({ userId: need("GUPSHUP_USER_ID", by), password: need("GUPSHUP_PASSWORD", by), sender: need("SMS_SENDER_ID", by), entityId: need("SMS_DLT_ENTITY_ID", by), templates: readDltTemplates(readFileSync(need("SMS_DLT_TEMPLATES", by), "utf8")), url: env["GUPSHUP_URL"] });
    return new Router({ SMS: sms, ...(whatsapp ? { WHATSAPP: whatsapp } : hook ? { WHATSAPP: hook } : {}), ...(smtp ? { EMAIL: smtp } : hook?.email ? { EMAIL: hook } : {}) });
  }
  if (kind !== "console") throw new Error(`MESSAGING_PROVIDER must be gupshup, webhook or console, not ${kind}`);
  if (env["NODE_ENV"] === "production") throw new Error("MESSAGING_PROVIDER=gupshup or webhook is required in production (the console provider sends nothing)");
  const dev = new ConsoleProvider();
  return smtp || whatsapp ? new Router({ SMS: dev, WHATSAPP: whatsapp ?? dev, EMAIL: smtp ?? dev }) : dev;
}

/** Indian mobile numbers are stored as 10 digits; providers want +91. */
export const toE164India = (phone: string) => `+91${phone.replace(/\D/g, "").slice(-10)}`;

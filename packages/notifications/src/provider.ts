import { randomUUID } from "node:crypto";
import { SECRET_TEMPLATES } from "./templates";

export interface OutgoingMessage {
  to: string; // E.164, e.g. +919876543210, or an email address when the channel is EMAIL
  body: string;
  channel: "SMS" | "WHATSAPP" | "EMAIL";
  /** Email only. */
  subject?: string;
  template: string;
  /** Our message id, so the provider can echo it back in delivery receipts. */
  reference: string;
}

export class ProviderError extends Error {
  retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export interface MessageProvider {
  readonly name: string;
  /** Whether email can be sent too. Sign-in codes and invitations use it when a person has no mobile number. */
  readonly email?: boolean;
  /** Resolves with the provider's message id; throws ProviderError (retryable or not). */
  send(m: OutgoingMessage): Promise<{ providerRef: string }>;
}

/**
 * Development provider: prints the message and remembers it. It refuses to work in production. Codes and links that open an account are
 * printed only when the developer asked for them with AUTH_DEV_CODES=true.
 */
export class ConsoleProvider implements MessageProvider {
  readonly name = "console";
  readonly email = true;
  readonly sent: OutgoingMessage[] = [];
  async send(m: OutgoingMessage) {
    if (process.env["NODE_ENV"] === "production") throw new ProviderError("no message provider is connected", false);
    this.sent.push(m);
    const hide = SECRET_TEMPLATES.includes(m.template) && process.env["AUTH_DEV_CODES"] !== "true";
    if (process.env["NODE_ENV"] !== "test") console.log(`[sms:${m.channel}] to ${hide ? `...${m.to.slice(-4)}` : m.to}: ${hide ? `(${m.template}, hidden; set AUTH_DEV_CODES=true to see it)` : m.body}`);
    return { providerRef: `console-${randomUUID()}` };
  }
}

/**
 * Posts every message as JSON to a gateway you control (an adapter for MSG91, Gupshup, Twilio and so on, which hold the DLT
 * template ids and credentials). A 429 or 5xx is retried later; any other error fails the message.
 */
export class WebhookProvider implements MessageProvider {
  readonly name = "webhook";
  constructor(private url: string, private token: string, private timeoutMs = 10_000, readonly email = false) {}
  async send(m: OutgoingMessage) {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
        body: JSON.stringify(m),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new ProviderError(`gateway unreachable: ${(e as Error).message}`, true);
    }
    if (!res.ok) throw new ProviderError(`gateway answered ${res.status}`, res.status === 429 || res.status >= 500);
    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return { providerRef: body.id ?? `webhook-${randomUUID()}` };
  }
}

export function createProvider(env: Record<string, string | undefined> = process.env): MessageProvider {
  const kind = env["MESSAGING_PROVIDER"] ?? "console";
  if (kind === "webhook") {
    const url = env["MESSAGING_WEBHOOK_URL"];
    const token = env["MESSAGING_WEBHOOK_TOKEN"];
    if (!url || !token) throw new Error("MESSAGING_WEBHOOK_URL and MESSAGING_WEBHOOK_TOKEN are required for the webhook provider");
    return new WebhookProvider(url, token, undefined, env["MESSAGING_EMAIL"] === "true"); // set it when your gateway also accepts channel EMAIL
  }
  if (env["NODE_ENV"] === "production") throw new Error("MESSAGING_PROVIDER=webhook is required in production (the console provider sends nothing)");
  return new ConsoleProvider();
}

/** Indian mobile numbers are stored as 10 digits; providers want +91. */
export const toE164India = (phone: string) => `+91${phone.replace(/\D/g, "").slice(-10)}`;

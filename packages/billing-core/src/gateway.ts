import { createHmac, timingSafeEqual } from "node:crypto";

export interface PaymentLinkRequest {
  amountPaise: number;
  /** Our own id for this charge (the invoice id), echoed back by the gateway. */
  reference: string;
  description: string;
  customerName?: string;
  /** E.164, e.g. +919876543210 */
  customerPhone?: string;
  notes: Record<string, string>;
}
export interface PaymentLink { gatewayRef: string; url: string }

/** An order for a payment taken inside our own app by the gateway's native checkout. */
export interface OrderRequest { amountPaise: number; reference: string; customerId: string; customerName?: string; customerPhone?: string; notes: Record<string, string> }
/** What the app needs to open the checkout. Nothing secret: a key id or a one-order session. */
export interface GatewayOrder { orderId: string; keyId?: string; paymentSessionId?: string; environment: "sandbox" | "production" }
/** Money the gateway says it has taken for an order. */
export interface OrderPayment { id: string; amountPaise: number; method: "UPI" | "CARD" }

export interface PaymentGateway {
  readonly name: string;
  createPaymentLink(r: PaymentLinkRequest): Promise<PaymentLink>;
  createOrder(r: OrderRequest): Promise<GatewayOrder>;
  /** Only payments that went through. Asked of the gateway itself: what a phone says about a payment is never believed. */
  orderPayments(orderId: string): Promise<OrderPayment[]>;
  /** True when the signature header matches the raw request body. Cashfree signs a timestamp with it. */
  verifyWebhook(rawBody: string, signature: string | undefined, timestamp?: string): boolean;
}

export class GatewayError extends Error {}

/**
 * Razorpay Payment Links (https://razorpay.com/docs/api/payments/payment-links/). Built from the documented API:
 * check it against your Razorpay sandbox before going live.
 */
export class RazorpayGateway implements PaymentGateway {
  readonly name = "razorpay";
  constructor(private keyId: string, private keySecret: string, private webhookSecret: string, private baseUrl = "https://api.razorpay.com") {}

  async createPaymentLink(r: PaymentLinkRequest): Promise<PaymentLink> {
    const res = await fetch(`${this.baseUrl}/v1/payment_links`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString("base64")}` },
      body: JSON.stringify({
        amount: r.amountPaise, currency: "INR", accept_partial: false, reference_id: r.reference, description: r.description,
        customer: { name: r.customerName, contact: r.customerPhone }, notify: { sms: false, email: false }, reminder_enable: false, notes: r.notes,
      }),
      signal: AbortSignal.timeout(15_000),
    }).catch((e: Error) => { throw new GatewayError(`gateway unreachable: ${e.message}`); });
    if (!res.ok) throw new GatewayError(`gateway answered ${res.status}`);
    const body = (await res.json()) as { id?: string; short_url?: string };
    if (!body.id || !body.short_url) throw new GatewayError("gateway returned no link");
    return { gatewayRef: body.id, url: body.short_url };
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    return call<T>(`${this.baseUrl}${path}`, { authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString("base64")}` }, body);
  }

  async createOrder(r: OrderRequest): Promise<GatewayOrder> {
    const o = await this.call<{ id?: string }>("/v1/orders", { amount: r.amountPaise, currency: "INR", receipt: r.reference.slice(-40), notes: r.notes });
    if (!o.id) throw new GatewayError("gateway returned no order");
    return { orderId: o.id, keyId: this.keyId, environment: this.keyId.startsWith("rzp_live_") ? "production" : "sandbox" };
  }

  async orderPayments(orderId: string): Promise<OrderPayment[]> {
    const r = await this.call<{ items?: { id: string; amount: number; status: string; method?: string }[] }>(`/v1/orders/${encodeURIComponent(orderId)}/payments`);
    return (r.items ?? []).filter((p) => p.status === "captured").map((p) => ({ id: p.id, amountPaise: p.amount, method: p.method === "card" ? "CARD" : "UPI" }));
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    return verifyHmac(rawBody, signature, this.webhookSecret);
  }
}

async function call<T>(url: string, headers: Record<string, string>, body?: unknown): Promise<T> {
  const res = await fetch(url, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
    .catch((e: Error) => { throw new GatewayError(`gateway unreachable: ${e.message}`); });
  if (!res.ok) throw new GatewayError(`gateway answered ${res.status}`);
  return (await res.json()) as T;
}

/** Cashfree counts in rupees with two decimals; we count in paise. */
const rupees = (paise: number) => Number((paise / 100).toFixed(2));
const tenDigits = (phone?: string) => phone?.replace(/\D/g, "").slice(-10);
const safeId = (s: string, max: number) => s.replace(/[^A-Za-z0-9_-]/g, "-").slice(-max);

/**
 * Cashfree Payment Gateway (https://www.cashfree.com/docs/api-reference/payments/latest/orders/create). Built from the documented API:
 * check it against your Cashfree sandbox before going live.
 */
export class CashfreeGateway implements PaymentGateway {
  readonly name = "cashfree";
  private baseUrl: string;
  constructor(private appId: string, private secret: string, private environment: "sandbox" | "production", baseUrl?: string) {
    this.baseUrl = baseUrl ?? (environment === "production" ? "https://api.cashfree.com/pg" : "https://sandbox.cashfree.com/pg");
  }

  private call<T>(path: string, body?: unknown): Promise<T> {
    return call<T>(`${this.baseUrl}${path}`, { "x-client-id": this.appId, "x-client-secret": this.secret, "x-api-version": "2026-01-01" }, body);
  }

  async createPaymentLink(r: PaymentLinkRequest): Promise<PaymentLink> {
    const phone = tenDigits(r.customerPhone);
    if (!phone) throw new GatewayError("Cashfree needs the customer's mobile number");
    const l = await this.call<{ link_url?: string }>("/links", {
      link_id: safeId(r.reference, 50), link_amount: rupees(r.amountPaise), link_currency: "INR", link_purpose: r.description.slice(0, 500),
      customer_details: { customer_phone: phone, customer_name: r.customerName }, link_notify: { send_sms: false, send_email: false }, link_notes: r.notes,
    });
    if (!l.link_url) throw new GatewayError("gateway returned no link");
    return { gatewayRef: safeId(r.reference, 50), url: l.link_url };
  }

  async createOrder(r: OrderRequest): Promise<GatewayOrder> {
    const phone = tenDigits(r.customerPhone);
    if (!phone) throw new GatewayError("Cashfree needs the customer's mobile number");
    const orderId = safeId(r.reference, 45);
    const o = await this.call<{ payment_session_id?: string }>("/orders", {
      order_id: orderId, order_amount: rupees(r.amountPaise), order_currency: "INR", order_tags: r.notes,
      customer_details: { customer_id: safeId(r.customerId, 50), customer_phone: phone, customer_name: r.customerName },
    });
    if (!o.payment_session_id) throw new GatewayError("gateway returned no payment session");
    return { orderId, paymentSessionId: o.payment_session_id, environment: this.environment };
  }

  async orderPayments(orderId: string): Promise<OrderPayment[]> {
    const list = await this.call<{ cf_payment_id: string | number; payment_amount: number; payment_status: string; payment_group?: string }[]>(`/orders/${encodeURIComponent(orderId)}/payments`);
    return list.filter((p) => p.payment_status === "SUCCESS").map((p) => ({ id: String(p.cf_payment_id), amountPaise: Math.round(p.payment_amount * 100), method: /card/.test(p.payment_group ?? "") ? "CARD" : "UPI" }));
  }

  verifyWebhook(rawBody: string, signature: string | undefined, timestamp?: string): boolean {
    if (!signature || !timestamp) return false;
    const a = Buffer.from(createHmac("sha256", this.secret).update(timestamp + rawBody).digest("base64")), b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

export function verifyHmac(rawBody: string, signature: string | undefined, secret: string): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const signHmac = (rawBody: string, secret: string) => createHmac("sha256", secret).update(rawBody).digest("hex");

/** Every gateway whose keys are given. A payment started before a switch can still report back. */
export function configuredGateways(env: Record<string, string | undefined> = process.env): PaymentGateway[] {
  const [id, secret, hook] = [env["RAZORPAY_KEY_ID"], env["RAZORPAY_KEY_SECRET"], env["RAZORPAY_WEBHOOK_SECRET"]];
  const [app, key] = [env["CASHFREE_APP_ID"], env["CASHFREE_SECRET_KEY"]];
  return [
    ...(id && secret && hook ? [new RazorpayGateway(id, secret, hook)] : []),
    ...(app && key ? [new CashfreeGateway(app, key, env["CASHFREE_ENV"] === "production" ? "production" : "sandbox")] : []),
  ];
}

/**
 * For trying payments on a developer's computer: no company, no keys, no money. The server's own page has a button that says the order was paid. It
 * remembers that only while the server runs, and it can never be chosen in production.
 */
export class TestGateway implements PaymentGateway {
  readonly name = "test";
  private orders = new Map<string, { amountPaise: number; paid?: OrderPayment }>();
  createPaymentLink(): Promise<PaymentLink> { return Promise.reject(new GatewayError("The test gateway has no payment links. Pay from the patient app.")); }
  async createOrder(r: OrderRequest): Promise<GatewayOrder> {
    const orderId = `test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    this.orders.set(orderId, { amountPaise: r.amountPaise });
    return { orderId, environment: "sandbox" };
  }
  async orderPayments(orderId: string): Promise<OrderPayment[]> { const o = this.orders.get(orderId); return o?.paid ? [o.paid] : []; }
  pay(orderId: string): boolean {
    const o = this.orders.get(orderId);
    if (o) o.paid ??= { id: `pay_${orderId}`, amountPaise: o.amountPaise, method: "UPI" };
    return !!o;
  }
  verifyWebhook(): boolean { return false; }
}

/** The one gateway new payments go through: `PAYMENT_PROVIDER`, "razorpay" (the default) or "cashfree". Null when its keys are not given. */
export function createGateway(env: Record<string, string | undefined> = process.env): PaymentGateway | null {
  const want = env["PAYMENT_PROVIDER"] || "razorpay";
  if (want === "test") return env["NODE_ENV"] === "production" ? null : new TestGateway();
  return configuredGateways(env).find((g) => g.name === want) ?? null;
}

/** A UPI deep link / QR payload that works with any UPI app, no gateway needed. The cashier confirms the payment by reference. */
export function upiUri(o: { vpa: string; payeeName: string; amountPaise: number; note: string }): string {
  const q = new URLSearchParams({ pa: o.vpa, pn: o.payeeName, am: (o.amountPaise / 100).toFixed(2), cu: "INR", tn: o.note });
  return `upi://pay?${q.toString()}`;
}

/**
 * The checkout as a page of this server, shown inside the app where the gateway's own screens are not built in. The link carries the order, signed, and
 * lasts twenty minutes. The page only starts the payment: whether money moved is asked of the gateway by the app's next call.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { TestGateway, type PaymentGateway } from "@hms/billing-core";
import { takesText } from "../deviceDoor";
import { HOLD_MINUTES } from "../holds";
import { httpError } from "../util";

interface Order { kind?: string; provider?: string; orderId?: string; keyId?: string; paymentSessionId?: string; environment?: string; amountPaise?: number; name?: string; phone?: string; description?: string }

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#f4f7f5;color:#10221b;padding:24px;text-align:center}main{max-width:420px;margin:0 auto}h1{font-size:40px;margin:8px 0}button{display:block;width:100%;min-height:52px;margin-top:12px;border:0;border-radius:16px;background:#12684a;color:#fff;font-size:17px;font-weight:700}button.q{background:#e4ece8;color:#10221b}p{color:#5b6b64}.tag{display:inline-block;background:#fdf0d8;color:#92400e;border-radius:12px;padding:6px 12px;font-weight:700}</style>
<body><main id="m"><p>Opening the payment…</p></main><script src="/public/pay-page.js"></script>`;

const SCRIPT = `
(async () => {
  const tell = (m) => { window.ReactNativeWebView ? window.ReactNativeWebView.postMessage(m) : (document.getElementById('m').textContent = m === 'paid' ? 'Paid. You can close this page.' : 'Not paid.') }
  const at = location.pathname, main = document.getElementById('m')
  const el = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; main.append(e); return e }
  const load = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s) })
  try {
    const res = await fetch(at + '/order'); if (!res.ok) throw new Error(res.status)
    const o = await res.json(), money = '₹' + (o.amountPaise / 100).toLocaleString('en-IN')
    main.textContent = ''
    if (o.provider === 'test') {
      el('span', 'TEST PAYMENT · no money moves', 'tag'); el('h1', money); el('p', o.description)
      el('button', 'Pay ' + money + ' (test)').onclick = async () => { const r = await fetch(at + '/test', { method: 'POST' }); tell(r.ok ? 'paid' : 'closed') }
      el('button', 'Cancel', 'q').onclick = () => tell('closed')
    } else if (o.provider === 'razorpay') {
      await load('https://checkout.razorpay.com/v1/checkout.js')
      // Redirect mode: the bank's pages load in this same view. A popup, the other way, does not open reliably inside an app.
      const open = () => new window.Razorpay({ redirect: true, callback_url: location.origin + at + '/done', key: o.keyId, order_id: o.orderId, amount: o.amountPaise, currency: 'INR', name: 'Swasthya', description: o.description, prefill: { contact: o.phone, name: o.name }, theme: { color: '#12684a' }, modal: { ondismiss: () => tell('closed') } }).open()
      el('h1', money); el('button', 'Pay ' + money).onclick = open; open()
    } else {
      await load('https://sdk.cashfree.com/js/v3/cashfree.js')
      const open = () => window.Cashfree({ mode: o.environment === 'production' ? 'production' : 'sandbox' }).checkout({ paymentSessionId: o.paymentSessionId, redirectTarget: '_modal' }).then((r) => tell(r && r.error ? 'closed' : 'paid'))
      el('h1', money); el('button', 'Pay ' + money).onclick = open; open()
    }
  } catch (e) { main.textContent = 'This payment page could not open. Go back and try again.' }
})()
`;

// Where the bank sends the person back. It only tells the app to go and ask the gateway.
const DONE = `
(() => {
  const said = document.body.dataset.said
  window.ReactNativeWebView ? window.ReactNativeWebView.postMessage(said) : (document.getElementById('m').textContent = said === 'paid' ? 'Payment made. You can close this page.' : 'Not paid. Go back and try again.')
})()
`;

/**
 * The address of the payment page for one order. A phone has to be able to open it, so where the staff screen and the patient reach this server differently,
 * PUBLIC_API_URL says how the patient does.
 */
export function payPageUrl(app: FastifyInstance, req: FastifyRequest, order: Omit<Order, "kind">): string {
  const base = (process.env["PUBLIC_API_URL"] || `${req.protocol}://${String(req.headers["host"])}`).replace(/\/$/, "");
  return `${base}/public/pay/${app.jwt.sign({ kind: "pay", ...order } as never, { expiresIn: `${HOLD_MINUTES}m` })}`;
}

export function payPageRoutes(app: FastifyInstance, gateway: PaymentGateway | null) {
  // The gateways' checkouts load their own scripts and frames; nothing else may.
  const theirs = "https://*.razorpay.com https://*.cashfree.com";
  const rules = `default-src 'none'; script-src 'self' ${theirs}; connect-src 'self' ${theirs}; frame-src ${theirs}; img-src 'self' data: ${theirs}; style-src 'unsafe-inline'; frame-ancestors 'none'`;
  const page = (reply: FastifyReply, type: string, body: string) => reply.header("content-type", type).header("content-security-policy", rules).header("cache-control", "no-store").send(body);
  const read = (params: unknown): Order => {
    const { token } = z.object({ token: z.string().min(20).max(4000) }).parse(params);
    let o: Order;
    try { o = app.jwt.verify(token); } catch { throw httpError(410, "This payment page has expired. Start again from the app."); }
    if (o.kind !== "pay" || !o.orderId) throw httpError(403, "Not allowed");
    return o;
  };
  app.get("/public/pay/:token", async (req, reply) => { read(req.params); return page(reply, "text/html; charset=utf-8", PAGE); });
  app.get("/public/pay-page.js", async (_req, reply) => page(reply, "text/javascript; charset=utf-8", SCRIPT));
  app.get("/public/pay/:token/order", async (req, reply) => { const { kind: _kind, ...o } = read(req.params); return reply.header("cache-control", "no-store").send(o); });
  app.get("/public/pay-done.js", async (_req, reply) => page(reply, "text/javascript; charset=utf-8", DONE));
  void app.register(async (back) => {
    takesText(back, 20_000, ["application/x-www-form-urlencoded"]);
    back.post("/public/pay/:token/done", { config: { care: "open", rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      read(req.params);
      const said = new URLSearchParams(String(req.body ?? "")).has("razorpay_payment_id") ? "paid" : "closed";
      return page(reply, "text/html; charset=utf-8", `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment</title><body data-said="${said}" style="font-family:system-ui,sans-serif;padding:24px;text-align:center"><p id="m">One moment…</p><script src="/public/pay-done.js"></script>`);
    });
  });
  app.post("/public/pay/:token/test", { config: { care: "open", rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const o = read(req.params);
    if (!(gateway instanceof TestGateway) || o.provider !== "test" || !gateway.pay(o.orderId!)) throw httpError(404, "This test payment is gone. Start again from the app.");
    return { paid: true };
  });
}

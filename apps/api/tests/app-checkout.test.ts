import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createHmac } from "node:crypto";
import { CashfreeGateway, createGateway, type OrderPayment, type PaymentGateway } from "@hms/billing-core";
import { buildApp } from "../src/app";
import { appDb, APP_SECRET, auth, patientToken, provider } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("checkout"); });
after(async () => { await h.done(); });

describe("paying inside the patient app", () => {
  it("records only what the gateway itself says was paid, and only once", async () => {
    const paid: OrderPayment[] = [];
    let asked = 0;
    const gateway: PaymentGateway = {
      name: "razorpay", verifyWebhook: () => true, createPaymentLink: async () => ({ gatewayRef: `plink_${Date.now()}`, url: "https://pay.example/l" }),
      createOrder: async (r) => { assert.equal(r.notes["kind"], "app_order"); return { orderId: `order_${Date.now()}`, keyId: "rzp_test_x", environment: "sandbox" }; },
      orderPayments: async () => { asked++; return paid; },
    };
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway });
    try {
      const p = await h.patient("App Payer"), inv = await h.bill(p.id, 300), headers = auth(await patientToken(app, p.phone));
      const url = `/patient/invoices/${h.T.tenantId}/${inv.id}`;
      const joined = await app.inject({ method: "POST", url: `/patient/hospitals/${h.T.tenantId}/join`, headers, payload: {} });
      assert.ok(joined.statusCode < 300, joined.body);
      const made = await app.inject({ method: "POST", url: `${url}/checkout`, headers });
      assert.equal(made.statusCode, 201, made.body);
      const order = made.json();
      assert.deepEqual([order.provider, order.amountPaise], ["razorpay", 30_000]);
      // The phone saying "done" is not money.
      const early = await app.inject({ method: "POST", url: `${url}/checkout/${order.orderId}/confirm`, headers });
      assert.deepEqual(early.json(), { paid: false });
      paid.push({ id: `pay_${Date.now()}`, amountPaise: 30_000, method: "UPI" });
      for (let i = 0; i < 2; i++) assert.deepEqual((await app.inject({ method: "POST", url: `${url}/checkout/${order.orderId}/confirm`, headers })).json(), { paid: true });
      const bill = (await app.inject({ method: "GET", url, headers })).json();
      assert.deepEqual([bill.status, bill.paidPaise, bill.payments.length, asked], ["PAID", 30_000, 1, 3]);
      const other = await app.inject({ method: "POST", url: `${url}/checkout/order_not_mine/confirm`, headers });
      assert.equal(other.statusCode, 404);
      // An order has no page, so a payment link asked for afterwards is a real one.
      const q = await h.bill(p.id, 100), u2 = `/patient/invoices/${h.T.tenantId}/${q.id}`;
      await app.inject({ method: "POST", url: `${u2}/checkout`, headers });
      assert.equal((await app.inject({ method: "POST", url: `${u2}/payment-link`, headers })).json().url, "https://pay.example/l");
    } finally { await app.close(); }
  });

  it("goes through the gateway the server is set to", () => {
    const env = { RAZORPAY_KEY_ID: "a", RAZORPAY_KEY_SECRET: "b", RAZORPAY_WEBHOOK_SECRET: "c", CASHFREE_APP_ID: "d", CASHFREE_SECRET_KEY: "e" };
    assert.equal(createGateway(env)?.name, "razorpay");
    assert.equal(createGateway({ ...env, PAYMENT_PROVIDER: "cashfree" })?.name, "cashfree");
    assert.equal(createGateway({ PAYMENT_PROVIDER: "cashfree" }), null);
  });

  it("takes a Cashfree callback only with its signature", () => {
    const g = new CashfreeGateway("app", "secret", "sandbox"), body = '{"type":"PAYMENT_SUCCESS"}', at = "1700000000";
    const sign = createHmac("sha256", "secret").update(at + body).digest("base64");
    assert.equal(g.verifyWebhook(body, sign, at), true);
    assert.equal(g.verifyWebhook(body, sign, "1700000001"), false);
    assert.equal(g.verifyWebhook(body, undefined, at), false);
  });
});

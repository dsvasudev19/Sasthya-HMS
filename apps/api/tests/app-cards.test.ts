import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createGateway, TestGateway } from "@hms/billing-core";
import { buildApp } from "../src/app";
import { appDb, APP_SECRET, auth, patientToken, provider } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("appcards"); });
after(async () => { await h.done(); });

describe("a health card bought in the app", () => {
  it("has no test gateway in production", () => {
    assert.equal(createGateway({ PAYMENT_PROVIDER: "test", NODE_ENV: "production" }), null);
    assert.equal(createGateway({ PAYMENT_PROVIDER: "test" })?.name, "test");
  });
  it("covers visits only once its bill is paid", async () => {
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway: new TestGateway() });
    try {
      const plan = await h.ok(h.call(h.adm, "POST", "/card-plans", { name: "Care Card", type: "INDIVIDUAL", issueFeePaise: 10_000, planPricePaise: 90_000, durationMonths: 6, maxMembers: 1, inPersonVisits: 3, teleVisits: 1 }));
      const p = await h.patient("Card Buyer"), headers = auth(await patientToken(app, p.phone)), tid = h.T.tenantId;
      assert.ok((await app.inject({ method: "POST", url: `/patient/hospitals/${tid}/join`, headers, payload: {} })).statusCode < 300);
      const get = async (url: string) => (await app.inject({ method: "GET", url, headers })).json();
      const offered = await get("/patient/card-plans");
      assert.ok(offered[0].plans.some((x: { id: string }) => x.id === plan.id));
      const buy = () => app.inject({ method: "POST", url: "/patient/cards/buy", headers, payload: { tenantId: tid, planId: plan.id } });
      const first = await buy(); assert.equal(first.statusCode, 201, first.body);
      // Chosen again before paying: the first bill is cancelled, and there is one card.
      const second = await buy(); assert.equal(second.statusCode, 201, second.body);
      const { invoiceId } = second.json();
      let cards = await get("/patient/cards");
      assert.deepEqual([cards.length, cards[0].payBillId, cards[0].coverage.subscriptionId], [1, invoiceId, null]);
      const cover = () => get(`/patient/hospitals/${tid}/cover?patientId=${p.id}`);
      assert.deepEqual(await cover(), { card: null });

      const url = `/patient/invoices/${tid}/${invoiceId}`;
      const order = (await app.inject({ method: "POST", url: `${url}/checkout`, headers, payload: {} })).json();
      const page = new URL(order.pageUrl).pathname;
      assert.equal((await app.inject({ method: "GET", url: page })).statusCode, 200);
      assert.equal((await app.inject({ method: "GET", url: `${page}/order` })).json().amountPaise, 100_000);
      const confirm = async () => (await app.inject({ method: "POST", url: `${url}/checkout/${order.orderId}/confirm`, headers })).json();
      assert.deepEqual(await confirm(), { paid: false });
      // Where a bank sends the person back to: a form post, which by itself marks nothing as paid.
      const back = await app.inject({ method: "POST", url: `${page}/done`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "razorpay_payment_id=pay_made_up" });
      assert.equal(back.statusCode, 200, back.body);
      assert.match(back.body, /data-said="paid"/);
      assert.deepEqual(await confirm(), { paid: false });
      assert.equal((await app.inject({ method: "POST", url: `${page}/test` })).statusCode, 200);
      assert.deepEqual(await confirm(), { paid: true });

      assert.deepEqual(await cover(), { card: { planName: "Care Card", inPerson: 3, tele: 1 } });
      cards = await get("/patient/cards");
      assert.equal(cards[0].payBillId, null);
      assert.equal((await buy()).statusCode, 409);
    } finally { await app.close(); }
  });
});

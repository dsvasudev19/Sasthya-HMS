import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { OrderPayment, PaymentGateway } from "@hms/billing-core";
import { buildApp } from "../src/app";
import { bookingCharge } from "../src/bookingCharge";
import { withTenant } from "@hms/db";
import { istDateOf } from "../src/booking";
import { appDb, APP_SECRET, auth, patientToken, provider } from "./helpers";
import { caller, hospital, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("booking"); });
after(async () => { await h.done(); });

describe("paying part of the fee when booking", () => {
  it("is a tenth unless set otherwise, in whole rupees", () => {
    assert.deepEqual([bookingCharge(50_000, {}), bookingCharge(45_000, { BOOKING_CHARGE_PERCENT: "20" }), bookingCharge(50_000, { BOOKING_CHARGE_PERCENT: "0" }), bookingCharge(0, {})], [5_000, 9_000, 0, 0]);
  });
  it("goes on the visit's own bill, leaves the rest for the desk, and has a receipt", async () => {
    const paid: OrderPayment[] = [];
    let asked = 0;
    const gateway: PaymentGateway = {
      name: "razorpay", verifyWebhook: () => true, createPaymentLink: async () => ({ gatewayRef: "plink_b", url: "https://pay.example/b" }),
      createOrder: async (r) => { asked = r.amountPaise; return { orderId: `order_b_${Date.now()}`, keyId: "k", environment: "sandbox" }; },
      orderPayments: async () => paid,
    };
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway });
    try {
      await h.ok(h.call(h.adm, "PUT", `/doctor-profiles/${h.T.doctor.id}`, { displayName: "Dr Booking", feeInPersonPaise: 50_000 }), 200);
      const p = await h.patient("Early Payer"), headers = auth(await patientToken(app, p.phone));
      assert.ok((await app.inject({ method: "POST", url: `/patient/hospitals/${h.T.tenantId}/join`, headers, payload: {} })).statusCode < 300);
      const visit = await h.ok(h.call(h.adm, "POST", "/appointments", { patientId: p.id, doctorId: h.T.doctor.id, scheduledAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }));
      const listed = async () => (await app.inject({ method: "GET", url: "/patient/appointments?view=upcoming", headers })).json().find((a: { id: string }) => a.id === visit.id);
      assert.deepEqual((await listed()).booking, { chargePaise: 5_000, paidPaise: 0, laterPaise: 45_000, invoiceId: null });
      const start = await app.inject({ method: "POST", url: `/patient/appointments/${h.T.tenantId}/${visit.id}/booking-charge`, headers });
      assert.equal(start.statusCode, 200, start.body);
      const { invoiceId, amountPaise, totalPaise } = start.json();
      assert.deepEqual([amountPaise, totalPaise], [5_000, 50_000]);
      const url = `/patient/invoices/${h.T.tenantId}/${invoiceId}`;
      const order = (await app.inject({ method: "POST", url: `${url}/checkout`, headers, payload: { booking: true } })).json();
      assert.equal(asked, 5_000);
      paid.push({ id: `pay_b_${Date.now()}`, amountPaise: 5_000, method: "UPI" });
      assert.deepEqual((await app.inject({ method: "POST", url: `${url}/checkout/${order.orderId}/confirm`, headers })).json(), { paid: true });
      const bill = (await app.inject({ method: "GET", url, headers })).json();
      assert.deepEqual([bill.status, bill.paidPaise, bill.duePaise], ["PARTIAL", 5_000, 45_000]);
      assert.deepEqual((await listed()).booking, { chargePaise: 0, paidPaise: 5_000, laterPaise: 45_000, invoiceId });
      assert.equal((await app.inject({ method: "POST", url: `/patient/appointments/${h.T.tenantId}/${visit.id}/booking-charge`, headers })).statusCode, 409);
      const link = await app.inject({ method: "POST", url: `/patient/payments/${h.T.tenantId}/${bill.payments[0].id}/link`, headers });
      assert.equal(link.statusCode, 200, link.body);
      const pdf = await app.inject({ method: "GET", url: new URL(link.json().url).pathname });
      assert.equal(pdf.statusCode, 200, pdf.body); assert.equal(pdf.rawPayload.subarray(0, 4).toString(), "%PDF");
      // Somebody else finds no receipt.
      const other = await h.patient("Somebody Else"), theirs = auth(await patientToken(app, other.phone));
      await app.inject({ method: "POST", url: `/patient/hospitals/${h.T.tenantId}/join`, headers: theirs, payload: {} });
      assert.equal((await app.inject({ method: "POST", url: `/patient/payments/${h.T.tenantId}/${bill.payments[0].id}/link`, headers: theirs })).statusCode, 404);
    } finally { await app.close(); }
  });
});

describe("a booking made in the app", () => {
  it("is one only once paid, is let go when nobody pays, and the desk takes the rest by QR code", async () => {
    const orders = new Map<string, OrderPayment[]>();
    let n = 0, amount = 0;
    const gateway: PaymentGateway = {
      name: "razorpay", verifyWebhook: () => true, createPaymentLink: async () => ({ gatewayRef: "plink_c", url: "https://pay.example/c" }),
      createOrder: async (r) => { amount = r.amountPaise; const orderId = `order_c${++n}_${Date.now()}`; orders.set(orderId, []); return { orderId, keyId: "k", environment: "sandbox" }; },
      orderPayments: async (id) => orders.get(id) ?? [],
    };
    const pay = (id: string) => orders.set(id, [{ id: `pay_${id}`, amountPaise: amount, method: "UPI" }]);
    const last = () => [...orders.keys()].at(-1)!;
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway });
    try {
      const call = caller(app);
      await h.ok(h.call(h.adm, "PUT", `/doctor-profiles/${h.T.doctor.id}`, { displayName: "Dr Booking", feeInPersonPaise: 50_000 }), 200);
      await withTenant(appDb, h.T.tenantId, async (tx) => {
        const profile = await tx.doctorProfile.findFirstOrThrow({ where: { identityId: h.T.doctor.id } }), branch = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
        await tx.doctorSchedule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ tenantId: h.T.tenantId, doctorId: profile.id, branchId: branch.id, weekday, startMinute: 600, endMinute: 720 })) });
      });
      const day = istDateOf(new Date(Date.now() + 3 * 86_400_000)), at = `${day}T10:00:00+05:30`;
      const someone = async (name: string) => {
        const p = await h.patient(name), headers = auth(await patientToken(app, p.phone));
        await app.inject({ method: "POST", url: `/patient/hospitals/${h.T.tenantId}/join`, headers, payload: {} });
        return { p, headers, book: () => app.inject({ method: "POST", url: "/patient/appointments", headers, payload: { tenantId: h.T.tenantId, doctorId: h.T.doctor.id, scheduledAt: at, channel: "IN_PERSON", patientId: p.id } }) };
      };
      const first = await someone("Books And Leaves"), second = await someone("Books And Pays");
      const onDesk = async (q: string) => (await h.ok(call(h.adm, "GET", `/appointments/booked?page=1&q=${encodeURIComponent(q)}`), 200)).rows.map((r: { id: string }) => r.id);

      const held = await first.book();
      assert.equal(held.statusCode, 201, held.body);
      assert.deepEqual([held.json().status, held.json().payment.amountPaise], ["PENDING_PAYMENT", 5_000]);
      assert.deepEqual(await onDesk("Books And"), [], "an unpaid booking is not on the desk");
      assert.equal((await second.book()).statusCode, 409, "but its time is held");
      // Nobody paid in time: the time is free again.
      await withTenant(appDb, h.T.tenantId, (tx) => tx.appointment.update({ where: { id: held.json().id }, data: { createdAt: new Date(Date.now() - 3600_000) } }));
      const made = await second.book();
      assert.equal(made.statusCode, 201, made.body);
      await app.inject({ method: "GET", url: "/patient/appointments?view=recent", headers: first.headers });
      const gone = await withTenant(appDb, h.T.tenantId, (tx) => tx.appointment.findUniqueOrThrow({ where: { id: held.json().id }, include: { invoice: true } }));
      assert.deepEqual([gone.status, gone.invoice?.status], ["CANCELLED", "VOID"]);

      const { id, payment } = made.json(), bill = `/patient/invoices/${h.T.tenantId}/${payment.invoiceId}`;
      const order = (await app.inject({ method: "POST", url: `${bill}/checkout`, headers: second.headers, payload: { booking: true } })).json();
      pay(order.orderId);
      await app.inject({ method: "POST", url: `${bill}/checkout/${order.orderId}/confirm`, headers: second.headers });
      const mine = (await app.inject({ method: "GET", url: "/patient/appointments?view=upcoming", headers: second.headers })).json().find((a: { id: string }) => a.id === id);
      assert.deepEqual([mine.status, mine.booking.paidPaise], ["SCHEDULED", 5_000]);
      assert.deepEqual(await onDesk("Books And Pays"), [id]);

      // At the desk: a code for less than all that is due, then one for the rest.
      const qr = `/invoices/${payment.invoiceId}/pay-qr`;
      assert.equal((await call(h.adm, "POST", qr, { amountPaise: 45_100 })).status, 400, "no more than is due");
      const code = await h.ok(call(h.adm, "POST", qr, { amountPaise: 20_000 }), 201);
      assert.match(code.url, /\/public\/pay\//);
      assert.equal(amount, 20_000);
      assert.deepEqual(await h.ok(call(h.adm, "POST", `${qr}/check`), 200), { online: true, takenPaise: 0, duePaise: 45_000 });
      pay(last());
      assert.deepEqual(await h.ok(call(h.adm, "POST", `${qr}/check`), 200), { online: true, takenPaise: 20_000, duePaise: 25_000 });
      assert.deepEqual(await h.ok(call(h.adm, "POST", `${qr}/check`), 200), { online: true, takenPaise: 0, duePaise: 25_000 });
    } finally { await app.close(); }
  });
});

// @vitest-environment node
import { toMoney } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderModel } from "../commerce/order.schema";
import { PaymentProofModel } from "../commerce/payment-proof.schema";
import { outboundNotifier } from "../core/notifications";
import { connectToDatabase } from "../core/db/connect";
import { NotificationSettingsModel } from "../fulfilment/notification-settings.schema";
import { StoreProfileModel } from "../content/store-profile.schema";
import { recordPayment } from "../admin/payments/record-payment";
import { verifyPayment } from "../admin/payments/verify-payment";
import { transitionOrderStatus } from "../admin/orders/transition-order-status";
import { settleBackgroundWork } from "./after-response";
import { notifyOrderLifecycle } from "./order-lifecycle";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";

/**
 * The customer emails of a payment-policy order, end to end: placement says how to pay (no deposit); a verification states what
 * was verified and what is still owed; confirmation says the payment was verified. Never "paid in full" while a balance
 * remains, never cash. A legacy order's emails are untouched (templates.test.ts proves the wording; this proves it is
 * the stamp that selects it).
 */
const sendSpy = vi.spyOn(outboundNotifier, "send");
const staffId = new mongoose.Types.ObjectId().toString();

beforeAll(async () => {
  await connectToDatabase();
});
beforeEach(async () => {
  sendSpy.mockReset();
  sendSpy.mockResolvedValue(undefined);
  await StoreProfileModel.deleteMany({});
  // The message language is the STORE's default locale (an order carries none for a signed-in customer); money is formatted in the store currency.
  await StoreProfileModel.create({
    name: { en: "Mimora", ar: "ميمورا" }, tagline: { en: "x", ar: "x" }, description: { en: "x", ar: "x" },
    contact: { phone: "+201000000000", email: "hi@mimora.example" }, currency: "EGP", defaultLocale: "en", supportedLocales: ["en", "ar"],
  });
});
afterEach(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({}), NotificationSettingsModel.deleteMany({}), StoreProfileModel.deleteMany({})]);
});
afterAll(async () => {
  await mongoose.disconnect();
});

const enable = (...events: string[]) => NotificationSettingsModel.create({ events: events.map((event) => ({ event, channels: ["EMAIL"], recipientRoles: [] })) });

type PaymentStatus = "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";

async function seedOrder(options: { stamped?: boolean; paymentStatus?: PaymentStatus; received?: string } = {}) {
  const stamped = options.stamped ?? true;
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId()}`,
    guestPhone: "+201000000000",
    guestEmail: "buyer@example.com",
    guestName: "Buyer",
    checkoutLocale: "en",
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    fulfilment: { mode: "PICKUP", fee: toMoney("0.00") },
    subtotal: toMoney("210.00"),
    discount: toMoney("0.00"),
    tax: toMoney("0.00"),
    total: toMoney("210.00"),
    payment: {
      method: stamped ? "INSTAPAY" : "WALLET_TRANSFER",
      status: options.paymentStatus ?? (stamped ? "AWAITING_PAYMENT" : "SUBMITTED"),
      ...(stamped ? { policy: "DEPOSIT_50_V1", amountReceived: toMoney(options.received ?? "0") } : {}),
    },
    status: "PLACED",
    timeline: [{ type: "ORDER_PLACED", at: new Date(), actorType: "CUSTOMER" }],
    placedAt: new Date(),
  });
}

const proof = (orderId: mongoose.Types.ObjectId, claimed: string) =>
  PaymentProofModel.create({ orderId, submittedAt: new Date(), asset: { publicId: "p", format: "jpg", bytes: 1, mimeType: "image/jpeg", filename: "r.jpg" }, status: "SUBMITTED", amountClaimed: toMoney(claimed) });

describe("payment-policy emails", () => {
  it("order placed: asks to transfer the payment and upload the receipt — no deposit, no 50%", async () => {
    await enable("ORDER_PLACED");
    const order = await seedOrder();
    await notifyOrderLifecycle(order._id, { type: "ORDER_PLACED" });
    await settleBackgroundWork();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const sent = sendSpy.mock.calls[0]![0];
    expect(sent).toMatchObject({ template: "order-placed", to: "buyer@example.com" });
    expect(sent.body).toMatch(/transfer the payment by InstaPay or Vodafone Cash/);
    expect(sent.body).toMatch(/upload the receipt from your order page/);
    expect(sent.body).not.toMatch(/deposit|50\s?%/i);
    expect(sent.body).toMatch(/confirmed only after we verify the payment/);
  });

  it("payment verified (partial): the amount verified now, the total received, and what is still owed", async () => {
    await enable("PAYMENT_VERIFIED");
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const receipt = await proof(order._id, "50");

    await verifyPayment({ orderId: order._id.toString(), staffId, proofId: receipt._id.toString(), amount: "50", now: new Date() });
    await settleBackgroundWork();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const body = sendSpy.mock.calls[0]![0].body;
    expect(body).toContain("50.00 of your payment");
    expect(body).toMatch(/Total received so far: .*50\.00/);
    expect(body).toMatch(/remaining balance of .*160\.00 is to be transferred before shipping/);
    expect(body).not.toMatch(/paid in full|deposit/i);
  });

  it("payment verified (more received, balance left): the balance is to be transferred before shipping", async () => {
    await enable("PAYMENT_VERIFIED");
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const receipt = await proof(order._id, "105");

    await verifyPayment({ orderId: order._id.toString(), staffId, proofId: receipt._id.toString(), amount: "105", now: new Date() });
    await settleBackgroundWork();

    const body = sendSpy.mock.calls[0]![0].body;
    expect(body).toMatch(/The remaining balance of .*105\.00 is to be transferred before shipping/);
    expect(body).not.toMatch(/paid in full/i);
  });

  it("payment verified for the whole total: only then does it say paid in full", async () => {
    await enable("PAYMENT_VERIFIED");
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const receipt = await proof(order._id, "210");

    await verifyPayment({ orderId: order._id.toString(), staffId, proofId: receipt._id.toString(), amount: "210", now: new Date() });
    await settleBackgroundWork();

    expect(sendSpy.mock.calls[0]![0].body).toMatch(/paid in full/i);
  });

  it("a payment staff recorded without a receipt sends the same email — and never the staff note", async () => {
    await enable("PAYMENT_VERIFIED");
    const order = await seedOrder({ paymentStatus: "AWAITING_PAYMENT" });

    await recordPayment({ orderId: order._id.toString(), staffId, method: "CASH", amount: "50", note: "internal note", now: new Date() });
    await settleBackgroundWork();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const body = sendSpy.mock.calls[0]![0].body;
    expect(body).toContain("50.00 of your payment");
    expect(body).not.toContain("internal note");
  });

  it("order confirmed: the payment was verified, and the balance (if any) is to be transferred before shipping", async () => {
    await enable("ORDER_CONFIRMED");
    const order = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "105" });

    await transitionOrderStatus({ orderId: order._id.toString(), to: "CONFIRMED", staffId, now: new Date() });
    await settleBackgroundWork();

    const body = sendSpy.mock.calls[0]![0].body;
    expect(body).toMatch(/verified your payment/);
    expect(body).toMatch(/remaining balance of .*105\.00 is to be transferred before shipping/);
  });

  it("Arabic store: the same messages in Arabic, with the Arabic terms", async () => {
    await StoreProfileModel.updateOne({}, { $set: { defaultLocale: "ar" } });
    await enable("ORDER_PLACED");
    const order = await seedOrder();
    await notifyOrderLifecycle(order._id, { type: "ORDER_PLACED" });
    await settleBackgroundWork();

    const body = sendSpy.mock.calls[0]![0].body;
    for (const term of ["إنستاباي", "فودافون كاش", "التحقق من الدفع"]) expect(body).toContain(term);
    expect(body).not.toContain("العربون");
  });

  it("LEGACY: an unstamped order's payment-verified email is the old one, with no deposit wording", async () => {
    await enable("PAYMENT_VERIFIED");
    const order = await seedOrder({ stamped: false });
    await proof(order._id, "10");
    await verifyPayment({ orderId: order._id.toString(), staffId, now: new Date() });
    await settleBackgroundWork();

    const body = sendSpy.mock.calls[0]![0].body;
    expect(body).toMatch(/We have verified your payment for order/);
    expect(body).not.toMatch(/deposit/i);
  });
});

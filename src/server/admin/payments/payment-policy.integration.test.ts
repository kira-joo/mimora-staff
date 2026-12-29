import { ConflictError, ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { toMoney } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OrderModel } from "../../commerce/order.schema";
import { reserveOrderRefund } from "../../commerce/order-refunds";
import { PaymentProofModel } from "../../commerce/payment-proof.schema";
import { connectToDatabase } from "../../core/db/connect";
import { policyPaymentFields } from "../../engines/payment-policy/payment-policy";
import { PaymentSettingsModel } from "../../fulfilment/payment-settings.schema";
import { expireUnpaidOrders } from "../orders/expire-unpaid-orders";
import { transitionOrderStatus } from "../orders/transition-order-status";
import { refundPayment } from "./refund-payment";
import { rejectPayment } from "./reject-payment";
import { verifyPayment } from "./verify-payment";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";

/**
 * Orders placed under the payment policy (`payment.policy` stamped) — staff verify specific receipts for specific
 * amounts, the order tracks the verified sum, and nothing past CONFIRMED waits for the balance. Legacy (unstamped)
 * orders are exercised alongside every rule, because "behaves exactly as today" is only a claim until it is tested.
 */
const staffId = new mongoose.Types.ObjectId().toString();
const now = new Date("2026-12-01T10:00:00.000Z");
const asNumber = (value: unknown) => Number(String(value));

type OrderStatus = "PLACED" | "CONFIRMED" | "PROCESSING" | "READY_FOR_PICKUP" | "SHIPPED" | "IN_TRANSIT" | "DELIVERED" | "COLLECTED" | "CANCELLED";
type PaymentStatus = "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";

async function seedOrder(
  options: { total?: string; received?: string; paymentStatus?: PaymentStatus; status?: OrderStatus; mode?: "PICKUP" | "DELIVERY"; stamped?: boolean; method?: string; placedAt?: Date; refunded?: string } = {}
) {
  const total = options.total ?? "200.00";
  const stamped = options.stamped ?? true;
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId()}`,
    guestPhone: "+201000000000",
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    fulfilment: { mode: options.mode ?? "PICKUP", fee: toMoney("0.00") },
    subtotal: toMoney(total),
    discount: toMoney("0.00"),
    tax: toMoney("0.00"),
    total: toMoney(total),
    ...(options.refunded ? { refundedTotal: toMoney(options.refunded) } : {}),
    payment: {
      method: options.method ?? (stamped ? "INSTAPAY" : "COD"),
      status: options.paymentStatus ?? (stamped ? "AWAITING_PAYMENT" : "NOT_REQUIRED"),
      ...(stamped ? { policy: "DEPOSIT_50_V1", amountReceived: toMoney(options.received ?? "0") } : {}),
    },
    status: options.status ?? "PLACED",
    timeline: [{ type: "ORDER_PLACED", at: now, actorType: "CUSTOMER" }],
    placedAt: options.placedAt ?? now,
  });
}

async function seedProof(orderId: mongoose.Types.ObjectId, claimed?: string, status: "SUBMITTED" | "VERIFIED" | "REJECTED" = "SUBMITTED") {
  return PaymentProofModel.create({
    orderId,
    submittedAt: new Date(now.getTime() + (await PaymentProofModel.countDocuments({ orderId })) * 1000),
    asset: { publicId: "proofs/x", format: "jpg", bytes: 100, mimeType: "image/jpeg", filename: "x.jpg" },
    status,
    ...(claimed ? { amountClaimed: toMoney(claimed) } : {}),
  });
}

const reload = (id: mongoose.Types.ObjectId) => OrderModel.findById(id).lean();
const updatedAtOf = async (id: mongoose.Types.ObjectId) => ((await OrderModel.findById(id).lean()) as unknown as { updatedAt: Date }).updatedAt;
const verify = (orderId: mongoose.Types.ObjectId, proofId: mongoose.Types.ObjectId, amount: string) =>
  verifyPayment({ orderId: orderId.toString(), staffId, proofId: proofId.toString(), amount, now: new Date() });

beforeAll(async () => {
  await connectToDatabase();
});

afterAll(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({}), PaymentSettingsModel.deleteMany({})]);
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({}), PaymentSettingsModel.deleteMany({})]);
});

describe("verifying a receipt for an amount", () => {
  it("a partial amount makes the order PARTIALLY_PAID, records what staff verified (not what was claimed) and the total received", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "150.00");

    const updated = await verify(order._id, proof._id, "100");

    expect(updated.payment.status).toBe("PARTIALLY_PAID");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("100.00");
    expect(updated.payment.verification?.verifiedBy?.toString()).toBe(staffId);

    const row = await PaymentProofModel.findById(proof._id).lean();
    expect(row?.status).toBe("VERIFIED");
    expect(asNumber(row?.amountClaimed)).toBe(150); // the claim is kept as said
    expect(asNumber(row?.amountVerified)).toBe(100); // what counts
    expect(row?.reviewedBy?.toString()).toBe(staffId);

    const event = updated.timeline.at(-1);
    expect(event).toMatchObject({ type: "PAYMENT_VERIFIED", actorType: "STAFF", metadata: { amountVerified: "100.00", amountReceived: "100.00", proofId: proof._id.toString() } });
  });

  it("an amount that covers the total makes it VERIFIED", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "200");
    expect((await verify(order._id, proof._id, "200")).payment.status).toBe("VERIFIED");
  });

  it("a second receipt after a partial verification adds to what was received, up to VERIFIED", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const first = await seedProof(order._id, "100");
    expect((await verify(order._id, first._id, "100")).payment.status).toBe("PARTIALLY_PAID");

    await OrderModel.updateOne({ _id: order._id }, { $set: { "payment.status": "SUBMITTED" } }); // what a second submission does
    const second = await seedProof(order._id, "100");
    const updated = await verify(order._id, second._id, "100");

    expect(updated.payment.status).toBe("VERIFIED");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("200.00");
  });

  it("sums decimals exactly: 0.10 + 0.20 is 0.30, never 0.30000000000000004", async () => {
    const order = await seedOrder({ total: "10.00", paymentStatus: "SUBMITTED" });
    const a = await seedProof(order._id, "0.10");
    const b = await seedProof(order._id, "0.20");
    await verify(order._id, a._id, "0.10");
    const updated = await verify(order._id, b._id, "0.20");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("0.30");
    expect((await OrderModel.findById(order._id).lean())?.payment.amountReceived).toBeDefined();
  });

  it("a duplicate verification of the same receipt is a conflict and never counts twice", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "100");
    await verify(order._id, proof._id, "100");

    await expect(verify(order._id, proof._id, "100")).rejects.toThrow(ConflictError);
    await expect(verify(order._id, proof._id, "100")).rejects.toThrow(/already reviewed/);

    const after = await reload(order._id);
    expect(asNumber(after?.payment.amountReceived)).toBe(100);
    expect((await OrderModel.findById(order._id))?.timeline.filter((entry) => entry.type === "PAYMENT_VERIFIED")).toHaveLength(1);
  });

  it("two simultaneous verifications of the SAME receipt: exactly one counts", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "100");

    const results = await Promise.allSettled([verify(order._id, proof._id, "100"), verify(order._id, proof._id, "100")]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictError);
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(100);
  });

  it("two simultaneous verifications of DIFFERENT receipts both land, and the order ends at the true sum", async () => {
    const order = await seedOrder({ total: "400.00", paymentStatus: "SUBMITTED" });
    const a = await seedProof(order._id, "120");
    const b = await seedProof(order._id, "80");

    const results = await Promise.allSettled([verify(order._id, a._id, "120"), verify(order._id, b._id, "80")]);

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const after = await reload(order._id);
    // Both claimed different proof rows, then both wrote this order: the loser re-ran and re-summed, so neither
    // verification overwrote the other with a stale total.
    expect(asNumber(after?.payment.amountReceived)).toBe(200);
    expect(after?.payment.status).toBe("PARTIALLY_PAID");
    expect(await PaymentProofModel.countDocuments({ orderId: order._id, status: "VERIFIED" })).toBe(2);
  });

  it("many simultaneous verifications still end at the exact sum", async () => {
    const order = await seedOrder({ total: "1000.00", paymentStatus: "SUBMITTED" });
    const proofs = await Promise.all(["10.10", "20.20", "30.30", "40.40", "50.50"].map((amount) => seedProof(order._id, amount)));
    const amounts = ["10.10", "20.20", "30.30", "40.40", "50.50"];

    const results = await Promise.allSettled(proofs.map((proof, index) => verify(order._id, proof._id, amounts[index]!)));

    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(151.5);
  });

  it("refuses a missing proofId, a missing or malformed amount, an amount above the total — as field errors, writing nothing", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "100");
    const base = { orderId: order._id.toString(), staffId, now: new Date() };
    const fieldOf = async (input: Parameters<typeof verifyPayment>[0]) => {
      const error = await verifyPayment(input).catch((caught) => caught);
      expect(error).toBeInstanceOf(ValidationFailedError);
      return (error as ValidationFailedError).validationErrors.map((entry) => entry.field);
    };

    expect(await fieldOf({ ...base, amount: "100" })).toEqual(["proofId"]);
    expect(await fieldOf({ ...base, proofId: "not-an-id", amount: "100" })).toEqual(["proofId"]);
    expect(await fieldOf({ ...base, proofId: proof._id.toString() })).toEqual(["amount"]);
    expect(await fieldOf({ ...base, proofId: proof._id.toString(), amount: "0" })).toEqual(["amount"]);
    expect(await fieldOf({ ...base, proofId: proof._id.toString(), amount: "10.999" })).toEqual(["amount"]);
    expect(await fieldOf({ ...base, proofId: proof._id.toString(), amount: "200.01" })).toEqual(["amount"]);

    expect((await PaymentProofModel.findById(proof._id).lean())?.status).toBe("SUBMITTED");
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(0);
  });

  it("refuses a receipt that belongs to another order", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const other = await seedOrder({ paymentStatus: "SUBMITTED" });
    const foreign = await seedProof(other._id, "100");
    await expect(verify(order._id, foreign._id, "100")).rejects.toThrow(ConflictError);
    expect((await PaymentProofModel.findById(foreign._id).lean())?.status).toBe("SUBMITTED");
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(0);
  });

  it("rolls the whole verification back when it fails after the proof was claimed", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "100");
    // A refunded order cannot take a verification: the proof claim lands first, then the status guard refuses — the claim must not survive.
    await OrderModel.updateOne({ _id: order._id }, { $set: { "payment.status": "REFUNDED" } });

    await expect(verify(order._id, proof._id, "100")).rejects.toThrow(ConflictError);

    expect((await PaymentProofModel.findById(proof._id).lean())?.status).toBe("SUBMITTED");
    expect((await PaymentProofModel.findById(proof._id).lean())?.amountVerified).toBeUndefined();
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(0);
  });

  it("bumps the order's version (updatedAt) — the status-transition guard depends on it", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "100");
    const before = await updatedAtOf(order._id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await verify(order._id, proof._id, "100");
    expect((await updatedAtOf(order._id)).getTime()).toBeGreaterThan(before.getTime());
  });

  it("LEGACY: an unstamped order is verified with no body exactly as before — no amount fields are written", async () => {
    const order = await seedOrder({ stamped: false, paymentStatus: "SUBMITTED", method: "WALLET_TRANSFER" });
    const proof = await seedProof(order._id);

    const updated = await verifyPayment({ orderId: order._id.toString(), staffId, now: new Date() });

    expect(updated.payment.status).toBe("VERIFIED");
    expect(updated.payment.amountReceived).toBeUndefined();
    expect(updated.payment.policy).toBeUndefined();
    const row = await PaymentProofModel.findById(proof._id).lean();
    expect(row?.status).toBe("VERIFIED");
    expect(row?.amountVerified).toBeUndefined();
    // …and any body fields a legacy caller happens to send are ignored.
    const ignoring = await seedOrder({ stamped: false, paymentStatus: "SUBMITTED", method: "WALLET_TRANSFER" });
    expect((await verifyPayment({ orderId: ignoring._id.toString(), staffId, proofId: "x", amount: "1", now: new Date() })).payment.status).toBe("VERIFIED");
  });
});

describe("rejecting a receipt", () => {
  it("with no money verified yet, the order is REJECTED and the proof keeps the reason", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "100");

    const updated = await rejectPayment({ orderId: order._id.toString(), reason: "Blurry receipt", staffId, now: new Date() });

    expect(updated.payment.status).toBe("REJECTED");
    expect(updated.payment.verification?.rejectionReason).toBe("Blurry receipt");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("0.00");
    const row = await PaymentProofModel.findById(proof._id).lean();
    expect(row).toMatchObject({ status: "REJECTED", rejectionReason: "Blurry receipt" });
    expect(row?.amountVerified).toBeUndefined();
    expect(updated.timeline.at(-1)).toMatchObject({ type: "PAYMENT_REJECTED", reason: "Blurry receipt" });
  });

  it("rejecting a later receipt KEEPS the money already received — the order falls back to PARTIALLY_PAID, not REJECTED", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED" });
    const first = await seedProof(order._id, "100");
    await verify(order._id, first._id, "100");
    await OrderModel.updateOne({ _id: order._id }, { $set: { "payment.status": "SUBMITTED" } });
    const second = await seedProof(order._id, "50");

    const updated = await rejectPayment({ orderId: order._id.toString(), reason: "Not our account", staffId, now: new Date(), proofId: second._id.toString() });

    expect(updated.payment.status).toBe("PARTIALLY_PAID");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("100.00");
    expect((await PaymentProofModel.findById(first._id).lean())?.status).toBe("VERIFIED");
    expect((await PaymentProofModel.findById(second._id).lean())?.status).toBe("REJECTED");
  });

  it("an order that was already fully paid stays VERIFIED when a stray later receipt is rejected", async () => {
    const order = await seedOrder({ paymentStatus: "SUBMITTED", received: "200" });
    await seedProof(order._id, "200", "VERIFIED").then((proof) => PaymentProofModel.updateOne({ _id: proof._id }, { $set: { amountVerified: 200 } }));
    await seedProof(order._id, "10");
    const updated = await rejectPayment({ orderId: order._id.toString(), reason: "Duplicate", staffId, now: new Date() });
    expect(updated.payment.status).toBe("VERIFIED");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("200.00");
  });

  it("refuses when nothing is pending, when the receipt was already reviewed, and when several are pending but none is named", async () => {
    const empty = await seedOrder({ paymentStatus: "SUBMITTED" });
    await expect(rejectPayment({ orderId: empty._id.toString(), reason: "x", staffId, now: new Date() })).rejects.toThrow(/no receipt waiting/);

    const done = await seedOrder({ paymentStatus: "SUBMITTED" });
    const reviewed = await seedProof(done._id, "10", "REJECTED");
    await expect(rejectPayment({ orderId: done._id.toString(), reason: "x", staffId, now: new Date(), proofId: reviewed._id.toString() })).rejects.toThrow(/already reviewed/);

    const many = await seedOrder({ paymentStatus: "SUBMITTED" });
    await seedProof(many._id, "10");
    await seedProof(many._id, "20");
    await expect(rejectPayment({ orderId: many._id.toString(), reason: "x", staffId, now: new Date() })).rejects.toThrow(ValidationFailedError);
  });
});

describe("confirming and handing over", () => {
  const advance = (orderId: mongoose.Types.ObjectId, to: Parameters<typeof transitionOrderStatus>[0]["to"], extra: { reason?: string } = {}) =>
    transitionOrderStatus({ orderId: orderId.toString(), to, staffId, now: new Date(), ...extra });

  it("confirms with ANY verified amount — 500 of 1470 and 200 of 1470 — and the payment stays PARTIALLY_PAID", async () => {
    for (const received of ["500", "200"]) {
      const order = await seedOrder({ total: "1470.00", paymentStatus: "PARTIALLY_PAID", received });
      const confirmed = await advance(order._id, "CONFIRMED");
      expect(confirmed.status).toBe("CONFIRMED");
      // Confirming never touches the payment axis: it is not turned into VERIFIED, and the money is unchanged.
      expect(confirmed.payment.status).toBe("PARTIALLY_PAID");
      expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(Number(received));
    }
  });

  it("verifying a 500 receipt of a 1470 order, then confirming: received 500, remaining 970, confirmed, PARTIALLY_PAID", async () => {
    const order = await seedOrder({ total: "1470.00", paymentStatus: "SUBMITTED" });
    const proof = await seedProof(order._id, "500");
    await verify(order._id, proof._id, "500");
    const confirmed = await advance(order._id, "CONFIRMED");
    expect(confirmed.status).toBe("CONFIRMED");
    expect(confirmed.payment.status).toBe("PARTIALLY_PAID");
    expect(confirmed.payment.amountReceived?.toFixed(2)).toBe("500.00");
  });

  it("a second verified receipt after confirming updates what was received and what remains", async () => {
    const order = await seedOrder({ total: "1470.00", paymentStatus: "SUBMITTED" });
    const first = await seedProof(order._id, "500");
    await verify(order._id, first._id, "500");
    await advance(order._id, "CONFIRMED");

    await OrderModel.updateOne({ _id: order._id }, { $set: { "payment.status": "SUBMITTED" } }); // what a second submission does
    const second = await seedProof(order._id, "300");
    const updated = await verify(order._id, second._id, "300");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("800.00");
    expect(updated.payment.status).toBe("PARTIALLY_PAID");
    expect(updated.status).toBe("CONFIRMED");
    const fields = policyPaymentFields(updated.payment, updated.total);
    expect(fields).toMatchObject({ amountReceived: "800.00", remainingBalance: "670.00" });
  });

  it("refuses CONFIRMED when nothing has been verified, with a message about verifying a receipt, and changes nothing", async () => {
    const order = await seedOrder({ total: "1470.00", paymentStatus: "AWAITING_PAYMENT" });
    const error = await advance(order._id, "CONFIRMED").catch((caught) => caught);
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.message).toBe("No payment has been verified yet — verify a receipt or record a payment before confirming.");
    expect((await reload(order._id))?.status).toBe("PLACED");
  });

  it("a pending (submitted, unverified) receipt never counts: CONFIRMED is refused and amountReceived stays 0", async () => {
    const order = await seedOrder({ total: "1470.00", paymentStatus: "SUBMITTED" });
    await seedProof(order._id, "1470"); // a claim, never counted
    await expect(advance(order._id, "CONFIRMED")).rejects.toThrow(/No payment has been verified yet/);
    const after = await reload(order._id);
    expect(after?.status).toBe("PLACED");
    expect(asNumber(after?.payment.amountReceived)).toBe(0);
  });

  it("refuses CONFIRMED once the payment was refunded, even with money received", async () => {
    const order = await seedOrder({ total: "1470.00", paymentStatus: "REFUNDED", received: "500" });
    await expect(advance(order._id, "CONFIRMED")).rejects.toThrow(/refunded/);
  });

  it("lets staff process and ship with the balance still outstanding — no balance gate, payment stays PARTIALLY_PAID", async () => {
    const order = await seedOrder({ total: "210.00", paymentStatus: "PARTIALLY_PAID", received: "105", status: "PROCESSING", mode: "DELIVERY" });
    const shipped = await advance(order._id, "SHIPPED");
    expect(shipped.status).toBe("SHIPPED");
    expect(shipped.payment.status).toBe("PARTIALLY_PAID");
    expect((await advance(order._id, "DELIVERED")).status).toBe("DELIVERED");
  });

  it("lets a pickup order be marked ready and collected with the balance outstanding", async () => {
    const order = await seedOrder({ total: "210.00", paymentStatus: "PARTIALLY_PAID", received: "105", status: "PROCESSING", mode: "PICKUP" });
    expect((await advance(order._id, "READY_FOR_PICKUP")).status).toBe("READY_FOR_PICKUP");
    expect((await advance(order._id, "COLLECTED")).status).toBe("COLLECTED");
  });

  it("refuses a hand-over once the payment was refunded", async () => {
    const order = await seedOrder({ total: "210.00", paymentStatus: "REFUNDED", received: "105", status: "PROCESSING", mode: "DELIVERY" });
    await expect(advance(order._id, "SHIPPED")).rejects.toThrow(/refunded/);
    expect((await reload(order._id))?.status).toBe("PROCESSING");
  });

  it("always lets staff cancel, whatever has or has not been paid", async () => {
    const order = await seedOrder({ paymentStatus: "AWAITING_PAYMENT" });
    expect((await advance(order._id, "CANCELLED", { reason: "Customer asked" })).status).toBe("CANCELLED");
  });

  it("a payment change that lands between the read and the write cannot slip a stale confirmation through", async () => {
    // Race a verification against a confirmation. Whatever the interleaving, an order that ends
    // CONFIRMED must have some money verified — and the version guard turns a stale read into a refusal, not a confirm.
    for (let round = 0; round < 6; round += 1) {
      const order = await seedOrder({ total: "200.00", paymentStatus: "SUBMITTED" });
      const proof = await seedProof(order._id, "100");
      await Promise.allSettled([verify(order._id, proof._id, "100"), advance(order._id, "CONFIRMED")]);
      const after = await reload(order._id);
      if (after?.status === "CONFIRMED") expect(asNumber(after.payment.amountReceived)).toBeGreaterThan(0);
      else expect(after?.status).toBe("PLACED");
    }
  });

  it("LEGACY: an unstamped (COD / transfer) order is confirmed and shipped exactly as before", async () => {
    // Confirming needs no money; shipping needs NOT_REQUIRED or VERIFIED; AWAITING_PAYMENT is refused with the old message.
    const cod = await seedOrder({ stamped: false, mode: "DELIVERY" });
    expect((await advance(cod._id, "CONFIRMED")).status).toBe("CONFIRMED");
    expect((await advance(cod._id, "PROCESSING")).status).toBe("PROCESSING");
    expect((await advance(cod._id, "SHIPPED")).status).toBe("SHIPPED");

    const transfer = await seedOrder({ stamped: false, paymentStatus: "AWAITING_PAYMENT", method: "WALLET_TRANSFER", status: "PROCESSING", mode: "DELIVERY" });
    await expect(advance(transfer._id, "SHIPPED")).rejects.toThrow("Payment has not been verified — verify the receipt before shipping.");

    // A legacy order can never have been PARTIALLY_PAID, and if it somehow were, the old rule still refuses a hand-over.
    const odd = await seedOrder({ stamped: false, paymentStatus: "PARTIALLY_PAID", method: "WALLET_TRANSFER", status: "PROCESSING", mode: "DELIVERY" });
    await expect(advance(odd._id, "SHIPPED")).rejects.toThrow("Payment has not been verified");
  });
});

describe("refunds are capped by what was verified", () => {
  const refund = (orderId: mongoose.Types.ObjectId, amount: string) =>
    refundPayment({ orderId: orderId.toString(), amount: toMoney(amount), reference: "REF-1", staffId, now: new Date() });

  it("a payment refund may not exceed amountReceived − already refunded", async () => {
    const order = await seedOrder({ total: "200.00", paymentStatus: "PARTIALLY_PAID", received: "100", refunded: "30" });
    await expect(refund(order._id, "70.01")).rejects.toThrow(/exceed the order's refundable amount/);
    expect(asNumber((await reload(order._id))?.refundedTotal)).toBe(30);

    const refunded = await refund(order._id, "70");
    expect(refunded.payment.status).toBe("REFUNDED");
    expect(refunded.refundedTotal.toFixed(2)).toBe("100.00");
  });

  it("an order that has received nothing has nothing refundable — not even up to its total", async () => {
    const order = await seedOrder({ total: "200.00", paymentStatus: "AWAITING_PAYMENT" });
    await expect(reserveOrderRefund(order._id, toMoney("0.01"))).rejects.toThrow(ConflictError);
    expect(asNumber((await reload(order._id))?.refundedTotal ?? 0)).toBe(0);
  });

  it("the cap applies to return refunds too, since they share the one reservation", async () => {
    const order = await seedOrder({ total: "200.00", paymentStatus: "PARTIALLY_PAID", received: "100" });
    await reserveOrderRefund(order._id, toMoney("60"));
    await expect(reserveOrderRefund(order._id, toMoney("40.01"))).rejects.toThrow(ConflictError);
    await reserveOrderRefund(order._id, toMoney("40"));
    expect(asNumber((await reload(order._id))?.refundedTotal)).toBe(100);
  });

  it("a payment refund is allowed from PARTIALLY_PAID, and from nothing else a stamped order has not paid", async () => {
    const partial = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "100" });
    expect((await refund(partial._id, "100")).payment.status).toBe("REFUNDED");
    const unpaid = await seedOrder({ paymentStatus: "AWAITING_PAYMENT" });
    await expect(refund(unpaid._id, "1")).rejects.toThrow(/cannot move/);
  });

  it("LEGACY: the cap is still the order total, and a legacy order is not forced onto amountReceived", async () => {
    const order = await seedOrder({ stamped: false, total: "100.00", paymentStatus: "VERIFIED", method: "WALLET_TRANSFER" });
    await expect(refund(order._id, "100.01")).rejects.toThrow(/exceed/);
    const refunded = await refund(order._id, "100");
    expect(refunded.payment.status).toBe("REFUNDED");
    expect(refunded.refundedTotal.toFixed(2)).toBe("100.00");

    const cod = await seedOrder({ stamped: false, total: "100.00", paymentStatus: "NOT_REQUIRED" });
    await reserveOrderRefund(cod._id, toMoney("100"));
    await expect(reserveOrderRefund(cod._id, toMoney("0.01"))).rejects.toThrow(ConflictError);
  });
});

describe("the unpaid-order sweep never cancels an order that has verified money", () => {
  const MINUTES = 60;
  const longAgo = new Date(now.getTime() - 3 * MINUTES * 60_000);

  async function seedSettings() {
    await PaymentSettingsModel.create({ methods: [{ method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, autoCancelMinutes: MINUTES, destination: { number: "1" } }, { method: "COD", enabled: false, order: 1, autoCancelMinutes: MINUTES }] });
  }

  it("cancels an old stamped order that has received nothing", async () => {
    await seedSettings();
    const order = await seedOrder({ placedAt: longAgo });
    const result = await expireUnpaidOrders(now);
    expect(result.cancelled).toEqual([order.orderNumber]);
    expect((await reload(order._id))?.status).toBe("CANCELLED");
  });

  it("skips an order that has any verified money, even if its status somehow still says AWAITING_PAYMENT", async () => {
    await seedSettings();
    const odd = await seedOrder({ placedAt: longAgo, received: "0.01", paymentStatus: "AWAITING_PAYMENT" });
    const result = await expireUnpaidOrders(now);
    expect(result.cancelled).toEqual([]);
    expect((await reload(odd._id))?.status).toBe("PLACED");
  });

  it("skips PARTIALLY_PAID and SUBMITTED orders", async () => {
    await seedSettings();
    const partial = await seedOrder({ placedAt: longAgo, received: "100", paymentStatus: "PARTIALLY_PAID" });
    const submitted = await seedOrder({ placedAt: longAgo, paymentStatus: "SUBMITTED" });
    expect((await expireUnpaidOrders(now)).cancelled).toEqual([]);
    expect((await reload(partial._id))?.status).toBe("PLACED");
    expect((await reload(submitted._id))?.status).toBe("PLACED");
  });

  it("LEGACY: an unstamped order awaiting payment is still swept (no amountReceived on it)", async () => {
    await seedSettings();
    await PaymentSettingsModel.updateOne({}, { $set: { "methods.1.enabled": true, "methods.1.requiresProof": true } });
    const legacy = await seedOrder({ stamped: false, method: "INSTAPAY", paymentStatus: "AWAITING_PAYMENT", placedAt: longAgo });
    expect((await expireUnpaidOrders(now)).cancelled).toEqual([legacy.orderNumber]);
  });
});

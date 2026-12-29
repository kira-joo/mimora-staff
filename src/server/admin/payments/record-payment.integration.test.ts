import { ConflictError, ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import { toMoney } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OrderModel } from "../../commerce/order.schema";
import { PaymentProofModel } from "../../commerce/payment-proof.schema";
import { connectToDatabase } from "../../core/db/connect";
import { transitionOrderStatus } from "../orders/transition-order-status";
import { recordPayment, type RecordPaymentInput } from "./record-payment";
import { refundPayment } from "./refund-payment";
import { rejectPayment } from "./reject-payment";
import { verifyPayment } from "./verify-payment";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";

/** A payment staff confirm themselves, with no receipt: it must be part of the one verified sum, or a later receipt would wipe it. */
const staffId = new mongoose.Types.ObjectId().toString();
const now = new Date("2026-12-01T10:00:00.000Z");
const asNumber = (value: unknown) => Number(String(value));

type PaymentStatus = "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";

async function seedOrder(options: { total?: string; paymentStatus?: PaymentStatus; status?: "PLACED" | "DELIVERED" | "CANCELLED"; stamped?: boolean } = {}) {
  const total = toMoney(options.total ?? "450.00");
  const stamped = options.stamped ?? true;
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId()}`,
    guestPhone: "+201000000000",
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    fulfilment: { mode: "PICKUP", fee: toMoney("0.00") },
    subtotal: total,
    discount: toMoney("0.00"),
    tax: toMoney("0.00"),
    total,
    payment: { method: stamped ? "INSTAPAY" : "WALLET_TRANSFER", status: options.paymentStatus ?? "AWAITING_PAYMENT", ...(stamped ? { policy: "DEPOSIT_50_V1", amountReceived: toMoney("0") } : {}) },
    status: options.status ?? "PLACED",
    timeline: [{ type: "ORDER_PLACED", at: now, actorType: "CUSTOMER" }],
    placedAt: now,
  });
}

const receipt = (orderId: mongoose.Types.ObjectId, claimed: string) =>
  PaymentProofModel.create({ orderId, submittedAt: now, asset: { publicId: "proofs/x", format: "jpg", bytes: 100, mimeType: "image/jpeg", filename: "x.jpg" }, status: "SUBMITTED", amountClaimed: toMoney(claimed) });
/** What a customer's upload does to the order. */
const submitted = (id: mongoose.Types.ObjectId) => OrderModel.updateOne({ _id: id }, { $set: { "payment.status": "SUBMITTED" } });

const record = (orderId: mongoose.Types.ObjectId, amount: string, extra: Partial<RecordPaymentInput> = {}) =>
  recordPayment({ orderId: orderId.toString(), staffId, method: "CASH", amount, now: new Date(), ...extra });
const reload = (id: mongoose.Types.ObjectId) => OrderModel.findById(id).lean();

beforeAll(async () => {
  await connectToDatabase();
});
afterAll(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({})]);
  await mongoose.disconnect();
});
beforeEach(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({})]);
});

describe("recordPayment", () => {
  it("cash for the whole total: VERIFIED, one row with no file, and a timeline entry that says how", async () => {
    const order = await seedOrder();
    const updated = await record(order._id, "450.00", { note: " Ahmed took it " });

    expect(updated.payment.status).toBe("VERIFIED");
    expect(updated.payment.amountReceived?.toFixed(2)).toBe("450.00");
    expect(updated.payment.method).toBe("INSTAPAY"); // the customer's choice is a snapshot
    expect(updated.payment.verification?.verifiedBy?.toString()).toBe(staffId);

    const rows = await PaymentProofModel.find({ orderId: order._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "STAFF", method: "CASH", note: "Ahmed took it", status: "VERIFIED" });
    expect(rows[0]!.asset).toBeUndefined();
    expect(asNumber(rows[0]!.amountVerified)).toBe(450);
    expect(rows[0]!.reviewedBy?.toString()).toBe(staffId);
    expect(updated.timeline.at(-1)).toMatchObject({
      type: "PAYMENT_VERIFIED", actorType: "STAFF",
      metadata: { source: "STAFF", method: "CASH", amountVerified: "450.00", amountReceived: "450.00", note: "Ahmed took it" },
    });
  });

  it("part of it: PARTIALLY_PAID, which is enough to confirm; the rest can be recorded by another method", async () => {
    const order = await seedOrder();
    expect((await record(order._id, "200")).payment.status).toBe("PARTIALLY_PAID");
    await transitionOrderStatus({ orderId: order._id.toString(), to: "CONFIRMED", staffId, now: new Date() });

    expect((await record(order._id, "100")).payment.status).toBe("PARTIALLY_PAID"); // another part, still not all
    const paid = await record(order._id, "150", { method: "VODAFONE_CASH" });
    expect(paid.payment.status).toBe("VERIFIED");
    expect(paid.payment.amountReceived?.toFixed(2)).toBe("450.00");
  });

  it("is KEPT when a later receipt is verified or rejected — both re-sum the same rows", async () => {
    const order = await seedOrder();
    await record(order._id, "200");

    await submitted(order._id);
    const bad = await receipt(order._id, "250");
    const afterReject = await rejectPayment({ orderId: order._id.toString(), staffId, proofId: bad._id.toString(), reason: "unreadable", now: new Date() });
    expect(afterReject.payment.status).toBe("PARTIALLY_PAID");
    expect(afterReject.payment.amountReceived?.toFixed(2)).toBe("200.00");

    await submitted(order._id);
    const good = await receipt(order._id, "250");
    const afterVerify = await verifyPayment({ orderId: order._id.toString(), staffId, proofId: good._id.toString(), amount: "250", now: new Date() });
    expect(afterVerify.payment.status).toBe("VERIFIED");
    expect(afterVerify.payment.amountReceived?.toFixed(2)).toBe("450.00");
  });

  it("settles an order whose receipt was rejected, and one already delivered", async () => {
    const rejected = await seedOrder({ paymentStatus: "REJECTED" });
    expect((await record(rejected._id, "450")).payment.status).toBe("VERIFIED");
    const delivered = await seedOrder({ status: "DELIVERED" });
    expect((await record(delivered._id, "450")).payment.status).toBe("VERIFIED");
  });

  it("refuses more than what is unpaid, zero, and Other with no explanation — writing nothing", async () => {
    const order = await seedOrder();
    await record(order._id, "400");
    await expect(record(order._id, "50.01")).rejects.toBeInstanceOf(ValidationFailedError);
    await expect(record(order._id, "0")).rejects.toBeInstanceOf(ValidationFailedError);
    await expect(record(order._id, "50", { method: "OTHER" })).rejects.toBeInstanceOf(ValidationFailedError);
    expect(await PaymentProofModel.countDocuments({ orderId: order._id })).toBe(1);
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(400);
  });

  it("refuses while a receipt waits for review, when fully paid, when refunded, and on a cancelled order", async () => {
    for (const options of [{ paymentStatus: "SUBMITTED" }, { paymentStatus: "VERIFIED" }, { paymentStatus: "REFUNDED" }, { status: "CANCELLED" }] as const) {
      const order = await seedOrder(options);
      await expect(record(order._id, "450"), JSON.stringify(options)).rejects.toBeInstanceOf(ConflictError);
      expect(await PaymentProofModel.countDocuments({ orderId: order._id })).toBe(0);
    }
  });

  it("two staff recording the same full payment at once: exactly one counts", async () => {
    const order = await seedOrder();
    const results = await Promise.allSettled([record(order._id, "450"), record(order._id, "450")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await PaymentProofModel.countDocuments({ orderId: order._id })).toBe(1);
    expect(asNumber((await reload(order._id))?.payment.amountReceived)).toBe(450);
  });

  it("can be refunded up to what was recorded", async () => {
    const order = await seedOrder();
    await record(order._id, "200");
    const refund = (amount: string) => refundPayment({ orderId: order._id.toString(), staffId, amount: toMoney(amount), reference: "R-1", now: new Date() });
    await expect(refund("200.01")).rejects.toBeInstanceOf(ConflictError);
    expect((await refund("200")).payment.status).toBe("REFUNDED");
  });

  it("LEGACY: the whole total only, and no amount fields appear on the order", async () => {
    const order = await seedOrder({ stamped: false });
    await expect(record(order._id, "200")).rejects.toBeInstanceOf(ValidationFailedError);
    expect((await record(order._id, "450")).payment.status).toBe("VERIFIED");
    expect((await reload(order._id))?.payment.amountReceived).toBeUndefined();
  });
});

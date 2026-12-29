import { toMoney } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OrderModel } from "../../commerce/order.schema";
import { PaymentProofModel } from "../../commerce/payment-proof.schema";
import { connectToDatabase } from "../../core/db/connect";
import type { CustomerIdentity } from "../../core/auth/resolve-customer";
import { getOrderDetail } from "./get-order-detail";
import { listOrders } from "./list-orders";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";

/**
 * What the customer's order page is told about the payment: the policy stamp, the amounts, what is outstanding, and
 * every receipt they submitted (oldest first) with what was claimed and what staff counted. A legacy order carries
 * none of those keys — the storefront branches on `payment.policy`.
 */
const customer: CustomerIdentity = { _id: new mongoose.Types.ObjectId().toString(), name: "Test Customer", phone: "+201000000000" };

type PaymentStatus = "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";

async function seedOrder(options: { stamped?: boolean; paymentStatus?: PaymentStatus; received?: string; total?: string } = {}) {
  const total = options.total ?? "210.00";
  const stamped = options.stamped ?? true;
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId().toString().toUpperCase()}`,
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    customerId: customer._id,
    status: "PLACED",
    placedAt: new Date(),
    subtotal: toMoney(total),
    total: toMoney(total),
    fulfilment: { mode: "PICKUP", fee: toMoney("0.00"), pickupLocationSnapshot: { name: "Store", address: "123", phone: "555" } },
    payment: {
      method: stamped ? "INSTAPAY" : "COD",
      status: options.paymentStatus ?? (stamped ? "AWAITING_PAYMENT" : "NOT_REQUIRED"),
      destinationSnapshot: { accountName: "Shop", number: "01000000000" },
      ...(stamped ? { policy: "DEPOSIT_50_V1", amountReceived: toMoney(options.received ?? "0") } : {}),
    },
    timeline: [{ type: "ORDER_PLACED", at: new Date(), actorType: "CUSTOMER" }],
  });
}

const proof = (orderId: mongoose.Types.ObjectId, at: string, fields: Record<string, unknown>) =>
  PaymentProofModel.create({ orderId, submittedAt: new Date(at), asset: { publicId: "p", format: "jpg", bytes: 1, mimeType: "image/jpeg", filename: "r.jpg" }, ...fields });

const detail = (orderNumber: string) => getOrderDetail({ customer, orderNumber, now: new Date() });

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

describe("the customer's order payment view", () => {
  it("a stamped order shows what is received and what remains (no deposit), and the proof history oldest first", async () => {
    const order = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "50" });
    // Inserted newest first on purpose — the view must sort them.
    await proof(order._id, "2026-12-02T10:00:00Z", { status: "REJECTED", amountClaimed: toMoney("30"), rejectionReason: "Wrong account", reviewedAt: new Date("2026-12-02T11:00:00Z") });
    await proof(order._id, "2026-12-01T10:00:00Z", { status: "VERIFIED", amountClaimed: toMoney("60"), amountVerified: toMoney("50"), reviewedAt: new Date("2026-12-01T11:00:00Z") });
    await proof(order._id, "2026-12-03T10:00:00Z", { status: "SUBMITTED", amountClaimed: toMoney("55") });

    const view = (await detail(order.orderNumber)).payment;

    expect(view).toMatchObject({
      method: "INSTAPAY", status: "PARTIALLY_PAID", policy: "DEPOSIT_50_V1",
      amountReceived: "50.00", remainingBalance: "160.00", overpaid: "0.00",
      destination: { accountName: "Shop", number: "01000000000" }, // still something to pay
    });
    for (const gone of ["depositRequired", "depositOutstanding", "depositMet"]) expect(view).not.toHaveProperty(gone);
    expect(view.proofs?.map((entry) => [entry.status, entry.amountClaimed, entry.amountVerified])).toEqual([
      ["VERIFIED", "60.00", "50.00"],
      ["REJECTED", "30.00", undefined],
      ["SUBMITTED", "55.00", undefined],
    ]);
    expect(view.proofs?.[1]?.rejectionReason).toBe("Wrong account");
    expect(view.proofs?.[0]?.rejectionReason).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain("publicId"); // never the receipt itself
  });

  it("a payment staff recorded without a receipt counts as received, but is not listed as a receipt — nor is its note sent", async () => {
    const order = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "50" });
    await PaymentProofModel.create({ orderId: order._id, submittedAt: new Date(), source: "STAFF", method: "CASH", note: "internal note", status: "VERIFIED", amountVerified: toMoney("50") });

    const view = (await detail(order.orderNumber)).payment;

    expect(view).toMatchObject({ status: "PARTIALLY_PAID", amountReceived: "50.00", remainingBalance: "160.00", proofs: [] });
    expect(JSON.stringify(view)).not.toContain("internal note");
  });

  it("a fully paid order shows no destination, and no outstanding amount", async () => {
    const order = await seedOrder({ paymentStatus: "VERIFIED", received: "210" });
    const view = (await detail(order.orderNumber)).payment;
    expect(view).toMatchObject({ status: "VERIFIED", amountReceived: "210.00", remainingBalance: "0.00" });
    expect(view.destination).toBeUndefined();
  });

  it("an overpayment is reported as overpaid, never as a negative balance", async () => {
    const order = await seedOrder({ paymentStatus: "VERIFIED", received: "215.50" });
    expect((await detail(order.orderNumber)).payment).toMatchObject({ overpaid: "5.50", remainingBalance: "0.00" });
  });

  it("LEGACY: an unstamped order carries none of the policy keys", async () => {
    const order = await seedOrder({ stamped: false });
    const view = (await detail(order.orderNumber)).payment;
    expect(Object.keys(view).sort()).toEqual(["method", "status"]);
  });

  it("the order list reports PARTIALLY_PAID as the payment status", async () => {
    await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "50" });
    const result = await listOrders({ customer });
    expect(result[0]?.paymentStatus).toBe("PARTIALLY_PAID");
  });
});

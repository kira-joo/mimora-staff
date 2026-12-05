import { ConflictError, ValidationFailedError } from "@kira-joo/backend-toolkit-core";
import type { ParsedMultipartFile } from "@kira-joo/backend-toolkit-next";
import { toMoney } from "@kira-joo/toolkit-common";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderModel } from "../../commerce/order.schema";
import { PaymentProofModel } from "../../commerce/payment-proof.schema";
import { connectToDatabase } from "../../core/db/connect";
import { requiredDeposit } from "../../engines/payment-policy/payment-policy";
import { PaymentSettingsModel } from "../../fulfilment/payment-settings.schema";
import type { CustomerIdentity } from "../../core/auth/resolve-customer";
import { submitPaymentProof } from "./submit-payment-proof";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";

vi.mock("../../core/assets/asset-providers", () => ({ privateAssets: vi.fn() }));
import { privateAssets } from "../../core/assets/asset-providers";

/**
 * Receipt upload for an order placed under the deposit policy: the customer states an amount, the receipt is stored,
 * and NOTHING counts as money until staff verify it. The method's live configuration is not consulted (it was frozen
 * at placement); a legacy order keeps every old rule.
 */
const customer: CustomerIdentity = { _id: new mongoose.Types.ObjectId().toString(), name: "Test Customer", phone: "+201000000000" };
const file = (): ParsedMultipartFile => ({ buffer: Buffer.from("fake-image-bytes"), filename: "receipt.jpg", mimeType: "image/jpeg", size: 16 });
const asNumber = (value: unknown) => Number(String(value));

type OrderStatus = "PLACED" | "CONFIRMED" | "PROCESSING" | "CANCELLED";
type PaymentStatus = "NOT_REQUIRED" | "AWAITING_PAYMENT" | "SUBMITTED" | "PARTIALLY_PAID" | "VERIFIED" | "REJECTED" | "REFUNDED";

async function seedOrder(options: { total?: string; paymentStatus?: PaymentStatus; status?: OrderStatus; stamped?: boolean; received?: string } = {}) {
  const total = options.total ?? "200.00";
  const stamped = options.stamped ?? true;
  return OrderModel.create({
    orderNumber: `ORD-${new mongoose.Types.ObjectId().toString().toUpperCase()}`,
    idempotencyKey: `k-${new mongoose.Types.ObjectId()}`,
    customerId: customer._id,
    status: options.status ?? "PLACED",
    placedAt: new Date(),
    subtotal: toMoney(total),
    total: toMoney(total),
    fulfilment: { mode: "PICKUP", fee: toMoney("0"), pickupLocationSnapshot: { name: "Store", address: "123", phone: "555" } },
    payment: {
      method: stamped ? "INSTAPAY" : "TRANSFER",
      status: options.paymentStatus ?? "AWAITING_PAYMENT",
      ...(stamped ? { policy: "DEPOSIT_50_V1", depositRequired: requiredDeposit(toMoney(total)), amountReceived: toMoney(options.received ?? "0") } : {}),
    },
  });
}

function mockStorage() {
  const upload = vi.fn().mockResolvedValue({ publicId: "payment-proofs/abc", format: "jpg", bytes: 16 });
  const destroy = vi.fn().mockResolvedValue(undefined);
  vi.mocked(privateAssets).mockReturnValue({ upload, destroy, signedUrl: vi.fn() } as unknown as ReturnType<typeof privateAssets>);
  return { upload, destroy };
}

const submit = (orderNumber: string, amount?: string) => submitPaymentProof({ customer, orderNumber, file: file(), amount, now: new Date() });

beforeAll(async () => {
  await connectToDatabase();
});
afterAll(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({}), PaymentSettingsModel.deleteMany({})]);
  await mongoose.disconnect();
});
beforeEach(async () => {
  await Promise.all([OrderModel.deleteMany({}), PaymentProofModel.deleteMany({}), PaymentSettingsModel.deleteMany({})]);
  vi.clearAllMocks();
});

describe("a stamped order's receipt carries the amount the customer says they transferred", () => {
  it("stores the claim, moves the order to SUBMITTED and does NOT change what has been received", async () => {
    const { upload } = mockStorage();
    const order = await seedOrder();

    const result = await submit(order.orderNumber, "100");

    expect(result.paymentStatus).toBe("SUBMITTED");
    expect(upload).toHaveBeenCalledTimes(1);
    const proof = await PaymentProofModel.findById(result.proofId).lean();
    expect(proof).toMatchObject({ status: "SUBMITTED" });
    expect(asNumber(proof?.amountClaimed)).toBe(100);
    expect(proof?.amountVerified).toBeUndefined(); // a claim is not money

    const after = await OrderModel.findById(order._id).lean();
    expect(after?.payment.status).toBe("SUBMITTED");
    expect(asNumber(after?.payment.amountReceived)).toBe(0);
    expect(after?.timeline.at(-1)).toMatchObject({ type: "PAYMENT_SUBMITTED", actorType: "CUSTOMER", metadata: { amountClaimed: "100.00" } });
  });

  it("refuses a missing or invalid amount as a field error on `amount`, before anything is uploaded or written", async () => {
    const { upload } = mockStorage();
    const order = await seedOrder({ total: "200.00" });
    for (const amount of [undefined, "", "0", "-1", "abc", "1e2", "10.123", "200.01", "1,000"]) {
      const error = await submit(order.orderNumber, amount).catch((caught) => caught);
      expect(error, `amount ${String(amount)}`).toBeInstanceOf(ValidationFailedError);
      expect((error as ValidationFailedError).validationErrors.map((entry) => entry.field)).toEqual(["amount"]);
    }
    expect(upload).not.toHaveBeenCalled();
    expect(await PaymentProofModel.countDocuments({})).toBe(0);
    expect((await OrderModel.findById(order._id).lean())?.payment.status).toBe("AWAITING_PAYMENT");
  });

  it("accepts an amount up to and including the total", async () => {
    mockStorage();
    const order = await seedOrder({ total: "200.00" });
    await submit(order.orderNumber, "200.00");
    expect(asNumber((await PaymentProofModel.findOne({ orderId: order._id }).lean())?.amountClaimed)).toBe(200);
  });

  it("takes more receipts after a partial verification (PARTIALLY_PAID) and after a rejection (REJECTED)", async () => {
    mockStorage();
    const partial = await seedOrder({ paymentStatus: "PARTIALLY_PAID", received: "100" });
    expect((await submit(partial.orderNumber, "100")).paymentStatus).toBe("SUBMITTED");
    expect(asNumber((await OrderModel.findById(partial._id).lean())?.payment.amountReceived)).toBe(100);

    const rejected = await seedOrder({ paymentStatus: "REJECTED" });
    expect((await submit(rejected.orderNumber, "100")).paymentStatus).toBe("SUBMITTED");
  });

  it.each([
    ["a receipt is already pending", { paymentStatus: "SUBMITTED" as const }, /already waiting for review/],
    ["it is fully paid", { paymentStatus: "VERIFIED" as const, received: "200" }, /fully paid/],
    ["its payment was refunded", { paymentStatus: "REFUNDED" as const, received: "100" }, /refunded/],
    ["it was cancelled", { paymentStatus: "AWAITING_PAYMENT" as const, status: "CANCELLED" as const }, /cancelled/],
  ])("refuses a receipt when %s — nothing is uploaded or stored", async (_label, options, message) => {
    const { upload } = mockStorage();
    const order = await seedOrder(options);
    await expect(submit(order.orderNumber, "50")).rejects.toThrow(ConflictError);
    await expect(submit(order.orderNumber, "50")).rejects.toThrow(message);
    expect(upload).not.toHaveBeenCalled();
    expect(await PaymentProofModel.countDocuments({})).toBe(0);
  });

  it("does not consult the live payment settings: a method disabled (or deleted) later does not strand an open order", async () => {
    mockStorage();
    await PaymentSettingsModel.create({ methods: [{ method: "INSTAPAY", enabled: false, order: 0, requiresProof: false }] });
    const order = await seedOrder();
    expect((await submit(order.orderNumber, "100")).paymentStatus).toBe("SUBMITTED");

    await PaymentSettingsModel.deleteMany({});
    const second = await seedOrder();
    expect((await submit(second.orderNumber, "100")).paymentStatus).toBe("SUBMITTED");
  });

  it("two simultaneous submissions on one order produce exactly one pending proof; the loser's file is cleaned up", async () => {
    const { destroy } = mockStorage();
    const order = await seedOrder();

    const results = await Promise.allSettled([submit(order.orderNumber, "100"), submit(order.orderNumber, "100")]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictError);
    expect(await PaymentProofModel.countDocuments({ orderId: order._id, status: "SUBMITTED" })).toBe(1);
    expect(await PaymentProofModel.countDocuments({ orderId: order._id })).toBe(1);
    expect((await OrderModel.findById(order._id).lean())?.timeline.filter((entry) => entry.type === "PAYMENT_SUBMITTED")).toHaveLength(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("re-checks the claim against the total as it is inside the transaction: a total lowered during the upload refuses a claim above it, and the file is cleaned up", async () => {
    const order = await seedOrder({ total: "200.00" });
    // Staff lower the total while the receipt is uploading (after the pre-upload check, before the transaction).
    const upload = vi.fn().mockImplementation(async () => {
      await OrderModel.updateOne({ _id: order._id }, { $set: { total: 80 } });
      return { publicId: "payment-proofs/abc", format: "jpg", bytes: 16 };
    });
    const destroy = vi.fn().mockResolvedValue(undefined);
    vi.mocked(privateAssets).mockReturnValue({ upload, destroy, signedUrl: vi.fn() } as unknown as ReturnType<typeof privateAssets>);

    const error = await submit(order.orderNumber, "150").catch((caught) => caught);

    expect(error).toBeInstanceOf(ValidationFailedError);
    expect((error as ValidationFailedError).validationErrors.map((entry) => entry.field)).toEqual(["amount"]);
    expect(await PaymentProofModel.countDocuments({})).toBe(0);
    expect((await OrderModel.findById(order._id).lean())?.payment.status).toBe("AWAITING_PAYMENT");
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("LEGACY: an unstamped order ignores `amount`, still needs an enabled proof-requiring method, and stores no claim", async () => {
    mockStorage();
    await PaymentSettingsModel.create({ methods: [{ method: "TRANSFER", enabled: true, order: 0, requiresProof: true, requiresProviderIntegration: false }] });
    const order = await seedOrder({ stamped: false });

    const result = await submit(order.orderNumber, "garbage");

    expect(result.paymentStatus).toBe("SUBMITTED");
    expect((await PaymentProofModel.findById(result.proofId).lean())?.amountClaimed).toBeUndefined();
    expect((await OrderModel.findById(order._id).lean())?.payment.amountReceived).toBeUndefined();

    // …and with its method disabled, the legacy refusal is unchanged.
    await PaymentSettingsModel.updateOne({}, { $set: { "methods.0.enabled": false } });
    const another = await seedOrder({ stamped: false });
    await expect(submit(another.orderNumber)).rejects.toThrow(/is not available/);
  });
});

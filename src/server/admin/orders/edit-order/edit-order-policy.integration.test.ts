import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { AssetProviderType, toMoney } from "@kira-joo/toolkit-common";
import { Decimal } from "decimal.js";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { StockMovementModel } from "../../../catalog/stock-movement.schema";
import { ProductModel } from "../../../catalog/product.schema";
import { VariantModel } from "../../../catalog/variant.schema";
import { ActivityLogModel } from "../../../core/activity-log.schema";
import { OrderLineModel, OrderModel } from "../../../commerce/order.schema";
import { OrderSequenceModel } from "../../../commerce/order-sequence.schema";
import { PaymentProofModel } from "../../../commerce/payment-proof.schema";
import { CartModel } from "../../../commerce/cart.schema";
import { CartLineModel, buildCartLineIdentityKey } from "../../../commerce/cart-line.schema";
import { PageModel } from "../../../content/page.schema";
import { connectToDatabase } from "../../../core/db/connect";
import type { CustomerIdentity } from "../../../core/auth/resolve-customer";
import { DeliveryZoneModel } from "../../../fulfilment/delivery-zone.schema";
import { FulfilmentSettingsModel } from "../../../fulfilment/fulfilment-settings.schema";
import { OperatingHoursModel } from "../../../fulfilment/operating-hours.schema";
import { PaymentSettingsModel } from "../../../fulfilment/payment-settings.schema";
import { PickupLocationModel } from "../../../fulfilment/pickup-location.schema";
import { placeOrderService } from "../../../shop/order/place-order";
import { verifyPayment } from "../../payments/verify-payment";
import { getEditableOrder, previewOrderEdit, saveOrderEdit } from "./edit-order";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STORE_TIMEZONE = "Africa/Cairo";

/**
 * Edit Order is available for EVERY status and payment state. What changes with the status is what an edit may touch:
 * stock moves only while the order holds stock and the goods have not left; once an order has shipped (or was
 * completed or cancelled) its lines and totals are corrected on the record alone, its dates, tracking, status and
 * timeline history are left exactly as they were. A payment-policy order re-derives its payment status from the new total
 * and never has its received amount or its proofs touched; no deposit is computed or stored.
 */
const customer: CustomerIdentity = { _id: new mongoose.Types.ObjectId().toString(), name: "Test Customer", phone: "+201000000000" };
const staffId = new mongoose.Types.ObjectId().toString();
const placedAt = new Date("2026-08-27T12:00:00Z"); // Thursday, past the 14:00 cutoff in Cairo
const editedAt = new Date("2026-09-10T09:00:00Z");
const asNumber = (value: unknown) => Number(String(value));

const MODELS = [
  OrderModel, OrderLineModel, OrderSequenceModel, PaymentProofModel, StockMovementModel, ActivityLogModel, CartModel, CartLineModel, PageModel,
  VariantModel, ProductModel, FulfilmentSettingsModel, PaymentSettingsModel, DeliveryZoneModel, OperatingHoursModel, PickupLocationModel,
];
const wipe = () => Promise.all(MODELS.map((model) => (model as unknown as typeof CartModel).deleteMany({})));

interface Seeded { orderId: string; variantId: string; variant: mongoose.Document & { _id: mongoose.Types.ObjectId }; zones: Array<{ _id: mongoose.Types.ObjectId }> }

/** Places a real order through the real service (so lines, stock movements, the tax snapshot and the payment stamp are all genuine), at 100.00 per unit. */
async function placeOrder(options: { mode?: "DELIVERY" | "PICKUP"; quantity?: number; stock?: number } = {}): Promise<Seeded> {
  const mode = options.mode ?? "PICKUP";
  await FulfilmentSettingsModel.create({
    deliveryEnabled: true, pickupEnabled: true, shippingFeeMode: "BY_ZONE", defaultDispatchLeadDays: 1, cutoffTime: "14:00", maxDaysAhead: 365,
    customerCancelWindowMinutes: 30, tax: { mode: "ADDED", rate: 0 },
  });
  await PaymentSettingsModel.create({ methods: [{ method: "INSTAPAY", enabled: true, order: 0, requiresProof: true, requiresProviderIntegration: false, destination: { number: "01000000000" } }] });
  await PageModel.create({ slug: "terms", title: { en: "Terms", ar: "شروط" }, content: { en: "T", ar: "ش" }, published: true, version: 1 });
  const zones = await DeliveryZoneModel.create([
    { name: { en: "Cairo", ar: "القاهرة" }, fee: new Decimal("25.00"), leadDays: 2, active: true, order: 0 },
    { name: { en: "Aswan", ar: "أسوان" }, fee: new Decimal("60.00"), leadDays: 6, active: true, order: 1 },
  ]);
  await OperatingHoursModel.create({ weekly: [0, 1, 2, 3, 4].map((weekday) => ({ weekday, ranges: [{ open: "09:00", close: "17:00" }] })), exceptions: [] });
  const product = await ProductModel.create({ slug: `p-${new mongoose.Types.ObjectId()}`, categoryId: new mongoose.Types.ObjectId(), name: { en: "P", ar: "م" }, lifecycle: "published" });
  const variant = await VariantModel.create({ productId: product._id, sku: "SKU-1", variantKey: "k1", stock: options.stock ?? 10, price: new Decimal("100.00"), backorderPolicy: "DENY" });
  const pickup = await PickupLocationModel.create({ name: { en: "Shop", ar: "متجر" }, address: { en: "1 St", ar: "١" }, phone: "555-0100", active: true });
  const cart = await CartModel.create({
    customerId: customer._id,
    fulfilmentDraft: mode === "DELIVERY"
      ? { mode, address: { recipientName: "R", phone: "+201000000000", addressLine1: "1 St", city: "Cairo", governorate: "Cairo" } }
      : { mode, pickupLocationId: pickup._id },
  });
  await CartLineModel.create({ cartId: cart._id, variantId: variant._id, quantity: options.quantity ?? 2, lineIdentityKey: buildCartLineIdentityKey(cart._id, variant._id, undefined) });
  const placed = await placeOrderService({ customer, paymentMethod: "INSTAPAY", termsVersionAccepted: 1, idempotencyKey: `k-${new mongoose.Types.ObjectId()}`, locale: "en", now: placedAt });
  return { orderId: placed.orderId, variantId: String(variant._id), variant: variant as never, zones: zones as never };
}

/** Preview, then save, a change of quantity of the one line — through the same two calls the console makes. */
async function editQuantity(seed: Seeded, quantity: number, extra: { address?: Record<string, unknown> } = {}) {
  const editable = await getEditableOrder(seed.orderId);
  const draft = { revision: editable.revision, lines: [{ variantId: seed.variantId, quantity }], ...extra } as never;
  const quote = await previewOrderEdit(seed.orderId, draft, editedAt);
  const saved = await saveOrderEdit(seed.orderId, { ...(draft as object), quoteDigest: quote.digest } as never, staffId, editedAt);
  return { quote, saved };
}

const reload = (id: string) => OrderModel.findById(id).lean();
const stockOf = async (seed: Seeded) => (await VariantModel.findById(seed.variantId).lean())!.stock;

beforeAll(async () => {
  await connectToDatabase();
});
afterAll(async () => {
  await wipe();
  await mongoose.disconnect();
});
beforeEach(wipe);

describe("an order past hand-over, completed or cancelled can still be edited — without moving stock or dates", () => {
  const AFTER_HANDOVER = ["SHIPPED", "IN_TRANSIT", "DELIVERED", "COLLECTED", "CANCELLED"] as const;

  for (const status of AFTER_HANDOVER) {
    it(`${status}: lines and totals change; status, tracking, invoice number, dates and timeline history do not; stock does not move`, async () => {
      const seed = await placeOrder({ mode: "DELIVERY", quantity: 2 });
      const tracking = { carrierKey: "bosta", carrierName: "Bosta", trackingNumber: "T-1", url: "https://example.com/T-1", integration: "link", updatedAt: placedAt };
      await OrderModel.updateOne({ _id: seed.orderId }, { $set: { status, ...(status === "CANCELLED" ? {} : { tracking }) } });
      const before = (await reload(seed.orderId))!;
      const stockBefore = await stockOf(seed);
      const movementsBefore = await StockMovementModel.countDocuments({ orderId: seed.orderId });

      const { saved } = await editQuantity(seed, 5);

      const after = (await reload(seed.orderId))!;
      expect(saved).toMatchObject({ orderId: seed.orderId, stockAdjusted: false });
      // The record is corrected…
      expect((await OrderLineModel.find({ orderId: seed.orderId }).lean())[0]?.quantity).toBe(5);
      expect(asNumber(after.subtotal)).toBe(500);
      expect(asNumber(after.total)).toBe(525); // + the Cairo zone's 25.00
      // …and nothing that is history is touched.
      expect(after.status).toBe(status);
      expect(after.invoiceNumber).toBe(before.invoiceNumber);
      expect(after.tracking).toEqual(before.tracking);
      expect(after.fulfilment.dispatchBy).toEqual(before.fulfilment.dispatchBy);
      expect(after.fulfilment.promisedWindow).toEqual(before.fulfilment.promisedWindow);
      expect(after.timeline.slice(0, before.timeline.length)).toEqual(before.timeline);
      expect(after.timeline.slice(before.timeline.length).map((entry) => entry.type)).toEqual(["ORDER_EDITED"]);
      // No stock moved: not the figure, not the audit trail.
      expect(await stockOf(seed)).toBe(stockBefore);
      expect(await StockMovementModel.countDocuments({ orderId: seed.orderId })).toBe(movementsBefore);
      // The audit says so, honestly.
      expect(after.timeline.at(-1)?.metadata).toMatchObject({ stockAdjusted: false, stockNote: `Stock was not adjusted: the order is ${status}.` });
      const audit = await ActivityLogModel.findOne({ entityId: seed.orderId, action: "edit" }).lean();
      expect(audit?.changes).toMatchObject({ stockAdjusted: false, stockNote: `Stock was not adjusted: the order is ${status}.`, orderStatus: status });
    });
  }

  it("a delivery-zone change on a delivered order re-prices shipping but never re-dates it", async () => {
    const seed = await placeOrder({ mode: "DELIVERY", quantity: 1 });
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { status: "DELIVERED" } });
    const before = (await reload(seed.orderId))!;

    const editable = await getEditableOrder(seed.orderId);
    const address = { ...editable.address!, zoneId: String(seed.zones[1]!._id) };
    const quote = await previewOrderEdit(seed.orderId, { revision: editable.revision, address } as never, editedAt);
    await saveOrderEdit(seed.orderId, { revision: editable.revision, address, quoteDigest: quote.digest } as never, staffId, editedAt);

    const after = (await reload(seed.orderId))!;
    expect(asNumber(after.fulfilment.fee)).toBe(60);
    expect(asNumber(after.total)).toBe(160);
    expect(after.fulfilment.dispatchBy).toEqual(before.fulfilment.dispatchBy);
    expect(after.fulfilment.promisedWindow).toEqual(before.fulfilment.promisedWindow);
    expect(after.status).toBe("DELIVERED");
  });

  it("the same zone change on a placed order DOES re-date it (unchanged behaviour while the goods are still here)", async () => {
    const seed = await placeOrder({ mode: "DELIVERY", quantity: 1 });
    const before = (await reload(seed.orderId))!;
    const editable = await getEditableOrder(seed.orderId);
    const address = { ...editable.address!, zoneId: String(seed.zones[1]!._id) };
    const quote = await previewOrderEdit(seed.orderId, { revision: editable.revision, address } as never, editedAt);
    await saveOrderEdit(seed.orderId, { revision: editable.revision, address, quoteDigest: quote.digest } as never, staffId, editedAt);
    const after = (await reload(seed.orderId))!;
    expect(after.fulfilment.promisedWindow).not.toEqual(before.fulfilment.promisedWindow);
  });

  it("a delivered order can have a quantity ADDED even when the shop has no more stock of it — nothing is reserved", async () => {
    const seed = await placeOrder({ quantity: 2, stock: 2 }); // stock is now 0
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { status: "DELIVERED" } });
    expect(await stockOf(seed)).toBe(0);

    await editQuantity(seed, 6);

    expect(await stockOf(seed)).toBe(0);
    expect((await OrderLineModel.find({ orderId: seed.orderId }).lean())[0]?.quantity).toBe(6);
  });
});

describe("an order that still holds its stock moves stock exactly as before", () => {
  for (const status of ["PLACED", "CONFIRMED", "PROCESSING", "READY_FOR_PICKUP"] as const) {
    it(`${status}: adding quantity reserves it, removing releases it, and the audit says stock was adjusted`, async () => {
      const seed = await placeOrder({ quantity: 2 });
      await OrderModel.updateOne({ _id: seed.orderId }, { $set: { status } });
      expect(await stockOf(seed)).toBe(8);

      const { saved } = await editQuantity(seed, 5);
      expect(saved.stockAdjusted).toBe(true);
      expect(await stockOf(seed)).toBe(5);

      await editQuantity(seed, 1);
      expect(await stockOf(seed)).toBe(9);
      const audit = await ActivityLogModel.findOne({ entityId: seed.orderId, action: "edit" }).sort({ createdAt: -1 }).lean();
      expect(audit?.changes).toMatchObject({ stockAdjusted: true });
      expect((audit?.changes as Record<string, unknown>).stockNote).toBeUndefined();
    });
  }
});

describe("editing a payment-policy order", () => {
  it("leaves the verified amount alone, writes no deposit, and reports the payment before and after", async () => {
    const seed = await placeOrder({ quantity: 2 }); // pickup, total 200
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "PARTIALLY_PAID", "payment.amountReceived": 100 } });
    const proof = await PaymentProofModel.create({ orderId: seed.orderId, submittedAt: placedAt, asset: { publicId: "p", format: "jpg", bytes: 1, mimeType: "image/jpeg", filename: "r.jpg" }, status: "VERIFIED", amountClaimed: toMoney(100), amountVerified: toMoney(100) });

    const { quote, saved } = await editQuantity(seed, 3); // total 300

    const expected = {
      before: { paymentStatus: "PARTIALLY_PAID", amountReceived: "100.00", remainingBalance: "100.00", overpaid: "0.00" },
      after: { paymentStatus: "PARTIALLY_PAID", amountReceived: "100.00", remainingBalance: "200.00", overpaid: "0.00" },
    };
    expect(quote.payment).toEqual(expected);
    expect(saved.payment).toEqual(expected);
    expect(quote).not.toHaveProperty("deposit");

    const after = (await reload(seed.orderId))!;
    expect(after.payment).not.toHaveProperty("depositRequired");
    expect(asNumber(after.payment.amountReceived)).toBe(100); // never touched
    expect(after.payment.status).toBe("PARTIALLY_PAID");
    // The proof is exactly as it was.
    const proofAfter = await PaymentProofModel.findById(proof._id).lean();
    expect(proofAfter).toMatchObject({ status: "VERIFIED" });
    expect(asNumber(proofAfter?.amountVerified)).toBe(100);
    // The audit records the payment before and after.
    const audit = await ActivityLogModel.findOne({ entityId: seed.orderId, action: "edit" }).lean();
    expect(audit?.changes).toMatchObject({ payment: expected });
    const metadata = after.timeline.at(-1)?.metadata as Record<string, unknown>;
    expect(metadata).toMatchObject({ previousTotal: "200.00", total: "300.00" });
    expect(metadata).not.toHaveProperty("depositRequiredBefore");
    expect(metadata).not.toHaveProperty("depositRequiredAfter");
  });

  it("a fully paid order whose total rises becomes PARTIALLY_PAID, and can take another proof", async () => {
    const seed = await placeOrder({ quantity: 2 });
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "VERIFIED", "payment.amountReceived": 200 } });

    const { quote } = await editQuantity(seed, 3);

    expect(quote.payment?.before.paymentStatus).toBe("VERIFIED");
    expect(quote.payment?.after).toMatchObject({ paymentStatus: "PARTIALLY_PAID", remainingBalance: "100.00" });
    const after = (await reload(seed.orderId))!;
    expect(after.payment.status).toBe("PARTIALLY_PAID");
    expect(asNumber(after.payment.amountReceived)).toBe(200);
  });

  it("a partially paid order whose total drops to what was received becomes VERIFIED", async () => {
    const seed = await placeOrder({ quantity: 3 }); // total 300
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "PARTIALLY_PAID", "payment.amountReceived": 200 } });
    await editQuantity(seed, 2); // total 200
    const after = (await reload(seed.orderId))!;
    expect(after.payment.status).toBe("VERIFIED");
    expect(asNumber(after.payment.amountReceived)).toBe(200);
  });

  it("an overpayment after a reduction is reported, never refunded or charged automatically", async () => {
    const seed = await placeOrder({ quantity: 3 });
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "PARTIALLY_PAID", "payment.amountReceived": 250 } });
    const { quote } = await editQuantity(seed, 2); // total 200, received 250
    expect(quote.payment?.after).toMatchObject({ overpaid: "50.00", remainingBalance: "0.00", amountReceived: "250.00" });
    const after = (await reload(seed.orderId))!;
    expect(asNumber(after.refundedTotal ?? 0)).toBe(0);
    expect(asNumber(after.payment.amountReceived)).toBe(250);
  });

  it("an order with a pending receipt keeps its SUBMITTED status through an edit (the verified money is untouched)", async () => {
    const seed = await placeOrder({ quantity: 2 });
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "SUBMITTED" } });
    await editQuantity(seed, 3);
    const after = (await reload(seed.orderId))!;
    expect(after.payment.status).toBe("SUBMITTED");
    expect(after.payment).not.toHaveProperty("depositRequired");
  });

  it("an edit that touches only the notes leaves the payment block as it was", async () => {
    const seed = await placeOrder({ quantity: 2 });
    const editable = await getEditableOrder(seed.orderId);
    const quote = await previewOrderEdit(seed.orderId, { revision: editable.revision, notes: "Please call first" } as never, editedAt);
    await saveOrderEdit(seed.orderId, { revision: editable.revision, notes: "Please call first", quoteDigest: quote.digest } as never, staffId, editedAt);
    const after = (await reload(seed.orderId))!;
    expect(after.payment).not.toHaveProperty("depositRequired");
    expect(quote.payment?.before).toEqual(quote.payment?.after);
  });

  it("refuses an edit that would take the total below what has already been refunded — nothing is written", async () => {
    const seed = await placeOrder({ quantity: 3 });
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "PARTIALLY_PAID", "payment.amountReceived": 250, refundedTotal: 150 } });
    const before = (await reload(seed.orderId))!;
    const editable = await getEditableOrder(seed.orderId);

    const error = await previewOrderEdit(seed.orderId, { revision: editable.revision, lines: [{ variantId: seed.variantId, quantity: 1 }] } as never, editedAt).catch((caught) => caught);

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.message).toBe("The total cannot be reduced below the amount already refunded (EGP 150.00).");
    // A total exactly equal to what was refunded is allowed (a quantity of 2 here would be 200 ≥ 150).
    await expect(previewOrderEdit(seed.orderId, { revision: editable.revision, lines: [{ variantId: seed.variantId, quantity: 2 }] } as never, editedAt)).resolves.toBeDefined();
    expect(await ActivityLogModel.countDocuments({ entityId: seed.orderId, action: "edit" })).toBe(0);
    expect(asNumber((await reload(seed.orderId))!.total)).toBe(asNumber(before.total));
  });

  it("a payment change after the preview makes the old quote unsaveable — the version moved", async () => {
    const seed = await placeOrder({ quantity: 2 });
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.status": "SUBMITTED" } });
    const proof = await PaymentProofModel.create({ orderId: seed.orderId, submittedAt: placedAt, asset: { publicId: "p", format: "jpg", bytes: 1, mimeType: "image/jpeg", filename: "r.jpg" }, status: "SUBMITTED", amountClaimed: toMoney(100) });
    const editable = await getEditableOrder(seed.orderId);
    const draft = { revision: editable.revision, lines: [{ variantId: seed.variantId, quantity: 4 }] };
    const quote = await previewOrderEdit(seed.orderId, draft as never, editedAt);

    await verifyPayment({ orderId: seed.orderId, staffId, proofId: String(proof._id), amount: "100", now: new Date() });

    await expect(saveOrderEdit(seed.orderId, { ...draft, quoteDigest: quote.digest } as never, staffId, editedAt)).rejects.toThrow(ConflictError);
    expect(asNumber((await reload(seed.orderId))!.total)).toBe(200);
    expect(await stockOf(seed)).toBe(8);
  });

  it("a line added by the edit snapshots its product image; lines that already existed keep their own snapshot", async () => {
    const seed = await placeOrder({ quantity: 1 });
    const image = (secureUrl: string) => ({ provider: AssetProviderType.CLOUDINARY, publicId: "p", secureUrl, format: "jpg", width: 10, height: 10, bytes: 1 });
    await OrderLineModel.updateOne({ orderId: seed.orderId, lineNumber: 1 }, { $set: { imageUrl: "https://img.test/placed.jpg" } });
    // The product's image changes after placement; the existing line must not follow it.
    await ProductModel.updateOne({ _id: (seed.variant as unknown as { productId: mongoose.Types.ObjectId }).productId }, { $set: { images: [image("https://img.test/changed.jpg")] } });
    const extraProduct = await ProductModel.create({ slug: `p-${new mongoose.Types.ObjectId()}`, categoryId: new mongoose.Types.ObjectId(), name: { en: "Extra", ar: "إضافي" }, lifecycle: "published", images: [image("https://img.test/extra.jpg")] });
    const extra = await VariantModel.create({ productId: extraProduct._id, sku: "SKU-EXTRA", variantKey: "k-extra", stock: 5, price: new Decimal("40.00"), backorderPolicy: "DENY" });

    const editable = await getEditableOrder(seed.orderId);
    const draft = { revision: editable.revision, lines: [{ variantId: seed.variantId, quantity: 1 }, { variantId: String(extra._id), quantity: 1 }] } as never;
    const quote = await previewOrderEdit(seed.orderId, draft, editedAt);
    await saveOrderEdit(seed.orderId, { ...(draft as object), quoteDigest: quote.digest } as never, staffId, editedAt);

    const lines = await OrderLineModel.find({ orderId: seed.orderId }).sort({ lineNumber: 1 }).lean();
    expect(lines.map((line) => [line.sku, line.imageUrl])).toEqual([["SKU-1", "https://img.test/placed.jpg"], ["SKU-EXTRA", "https://img.test/extra.jpg"]]);
  });

  it("the editor is told the order's payment picture and whether stock will move", async () => {
    const seed = await placeOrder({ quantity: 2 });
    const editable = await getEditableOrder(seed.orderId);
    expect(editable).toMatchObject({ orderStatus: "PLACED", stockAdjusts: true, payment: { amountReceived: "0.00", remainingBalance: "200.00" } });
    expect(editable).not.toHaveProperty("deposit");
  });
});

describe("LEGACY: an unstamped order is edited as before", () => {
  async function legacyOrder(status = "PLACED") {
    const seed = await placeOrder({ quantity: 2 });
    await OrderModel.updateOne(
      { _id: seed.orderId },
      { $set: { status, "payment.method": "COD", "payment.status": "NOT_REQUIRED" }, $unset: { "payment.policy": "", "payment.depositRequired": "", "payment.amountReceived": "" } }
    );
    return seed;
  }

  it("a COD order: stock moves, no payment block appears, the payment block is untouched", async () => {
    const seed = await legacyOrder();
    const { quote, saved } = await editQuantity(seed, 3);

    expect(quote.payment).toBeUndefined();
    expect(saved.payment).toBeUndefined();
    expect(saved.stockAdjusted).toBe(true);
    expect(await stockOf(seed)).toBe(7);
    const after = (await reload(seed.orderId))!;
    expect(after.payment).toMatchObject({ method: "COD", status: "NOT_REQUIRED" });
    expect(after.payment.policy).toBeUndefined();
    expect(after.payment.depositRequired).toBeUndefined();
    expect(after.payment.amountReceived).toBeUndefined();
    expect((await getEditableOrder(seed.orderId)).payment).toBeUndefined();
  });

  it("a legacy VERIFIED order keeps its payment status when its total changes — nothing is recomputed for it", async () => {
    const seed = await legacyOrder();
    await OrderModel.updateOne({ _id: seed.orderId }, { $set: { "payment.method": "WALLET_TRANSFER", "payment.status": "VERIFIED" } });
    await editQuantity(seed, 3);
    expect((await reload(seed.orderId))!.payment.status).toBe("VERIFIED");
  });

  it("a legacy order that has shipped is edited without moving stock, like any shipped order", async () => {
    const seed = await legacyOrder("SHIPPED");
    const { saved } = await editQuantity(seed, 4);
    expect(saved.stockAdjusted).toBe(false);
    expect(await stockOf(seed)).toBe(8);
  });
});

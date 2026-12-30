import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { toMoney } from "@kira-joo/toolkit-common";
import { Decimal } from "decimal.js";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { StockMovementModel } from "../../../catalog/stock-movement.schema";
import { ProductModel } from "../../../catalog/product.schema";
import { VariantModel } from "../../../catalog/variant.schema";
import { OrderLineModel, OrderModel } from "../../../commerce/order.schema";
import { PaymentProofModel } from "../../../commerce/payment-proof.schema";
import { PromotionModel } from "../../../commerce/promotion.schema";
import { ActivityLogModel } from "../../../core/activity-log.schema";
import { connectToDatabase } from "../../../core/db/connect";
import { FulfilmentSettingsModel } from "../../../fulfilment/fulfilment-settings.schema";
import { getOrderDetail } from "../../../shop/order/get-order-detail";
import { deriveOrderAccessToken, isValidOrderAccessToken } from "../../../shop/order/order-access-token";
import { getInvoiceByOrderId } from "../../../invoices/get-invoice";
import { getOrderDetailAdmin } from "../get-order-detail";
import { getGuestOrderLink } from "../get-guest-order-link";
import { getPackingSlip } from "../get-fulfilment-documents";
import { transitionOrderStatus } from "../transition-order-status";
import type { DraftCatalogLine, DraftLine } from "./admin-edit.types";
import { getAdminEditableOrder, previewAdminOrderEdit, saveAdminOrderEdit } from "./admin-edit";
import { editOrder, editedAt, linesOf, num, placeGuestOrder, placedAt, reload, seedWorld, staffId, stockOf, wipe, type World } from "./admin-edit-fixtures";

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STORE_TIMEZONE = "Africa/Cairo";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";
process.env.STOREFRONT_URL = "http://localhost:3000";

let world: World;
beforeAll(async () => { await connectToDatabase(); });
afterAll(async () => { await wipe(); await mongoose.disconnect(); });
beforeEach(async () => { await wipe(); world = await seedWorld(); });

const idOf = (variant: { _id: unknown }) => String(variant._id);
const variantOf = (line: DraftLine) => (line.kind === "CUSTOM" ? undefined : line.variantId);
const only = <T>(items: T[]): T => { expect(items).toHaveLength(1); return items[0]!; };

describe("the editor opens on the order as it stands", () => {
  it("round-trips: an untouched draft previews to no change, and saving it is refused", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    const editable = await getAdminEditableOrder(orderId);
    expect(editable).toMatchObject({
      orderId, orderNumber, status: "PLACED", locale: "en", paymentMethod: "INSTAPAY", paymentStatus: "AWAITING_PAYMENT", stockAdjusts: true, modeChangeAllowed: true,
      draft: { fulfilment: { mode: "DELIVERY", zoneId: String(world.zones.cairo._id) }, discount: { kind: "KEEP" }, giftWrap: null, contact: { name: "Sara", phone: "+201001112223", email: "sara@example.com" } },
      current: { subtotal: "200.00", shippingFee: "25.00", total: "225.00", taxMode: "ADDED", discountSource: { kind: "NONE" } },
      options: { byZone: true, modes: ["DELIVERY", "PICKUP"], giftWrap: { available: true, unitFee: "30.00" } },
      payment: { amountReceived: "0.00", remainingBalance: "225.00" },
    });
    expect(editable.options.zones.map((zone) => zone.name)).toEqual(["Cairo", "Aswan"]);
    expect(editable.options.pickupLocations).toEqual([{ id: String(world.pickup._id), name: "Shop", address: "1 St" }]);
    expect(editable.current.lines[0]).toMatchObject({ sku: "SKU-A", quantity: 2, unitPrice: "100.00", catalogUnitPrice: "100.00", priceOverridden: false, imageUrl: "https://img.test/SKU-A.jpg" });

    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft: editable.draft } as never, editedAt, staffId);
    expect(quote).toMatchObject({ totalChange: "0.00", warnings: [], stock: { adjusts: true, movements: [] } });
    await expect(saveAdminOrderEdit(orderId, { revision: editable.revision, draft: editable.draft, quoteDigest: quote.digest } as never, staffId, editedAt)).rejects.toThrow("There are no changes to save.");
  });
});

describe("items", () => {
  it("adds a product: reserves its stock, snapshots its name, SKU, image and cost, and prices it at the catalog price", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { quote, saved } = await editOrder(orderId, (draft) => { draft.lines.push({ variantId: idOf(world.B), quantity: 2 }); });
    expect(quote).toMatchObject({ totalChange: "100.00", stock: { adjusts: true, movements: [{ variantId: idOf(world.B), sku: "SKU-B", delta: -2 }] } });
    expect(saved).toMatchObject({ total: "325.00", stockAdjusted: true });
    expect(await stockOf(world.B)).toBe(3);
    expect(await StockMovementModel.countDocuments({ orderId, variantId: world.B._id, delta: -2, reason: "SALE" })).toBe(1);
    const added = (await linesOf(orderId))[1]!;
    expect(added).toMatchObject({ lineNumber: 2, sku: "SKU-B", productName: "Beta", imageUrl: "https://img.test/SKU-B.jpg" });
    expect(num(added.unitPrice)).toBe(50);
    expect(num(added.lineTotal)).toBe(100);
    expect(added.priceOverridden).toBeUndefined();
    const order = (await reload(orderId))!;
    expect([num(order.subtotal), num(order.total)]).toEqual([300, 325]);
  });

  it("removes a product: releases exactly its stock and deletes the line", async () => {
    const { orderId } = await placeGuestOrder(world, { lines: [{ variant: world.A, quantity: 2 }, { variant: world.B, quantity: 3 }] });
    expect(await stockOf(world.B)).toBe(2);
    const { quote } = await editOrder(orderId, (draft) => { draft.lines = draft.lines.filter((line) => variantOf(line) !== idOf(world.B)); });
    expect(quote.stock.movements).toEqual([{ variantId: idOf(world.B), sku: "SKU-B", delta: 3 }]);
    expect(await stockOf(world.B)).toBe(5);
    expect(await stockOf(world.A)).toBe(8);
    expect((await linesOf(orderId)).map((line) => line.sku)).toEqual(["SKU-A"]);
    expect(num((await reload(orderId))!.total)).toBe(225);
    expect(await StockMovementModel.countDocuments({ orderId, variantId: world.B._id, delta: 3, reason: "RETURN" })).toBe(1);
  });

  it("adds and removes a gift-box product like any other product", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push({ variantId: idOf(world.GIFT), quantity: 1 }); });
    expect(await stockOf(world.GIFT)).toBe(3);
    expect(num((await reload(orderId))!.total)).toBe(270);
    await editOrder(orderId, (draft) => { draft.lines = draft.lines.filter((line) => variantOf(line) !== idOf(world.GIFT)); });
    expect(await stockOf(world.GIFT)).toBe(4);
    expect(num((await reload(orderId))!.total)).toBe(225);
    expect((await linesOf(orderId)).map((line) => line.sku)).toEqual(["SKU-A"]);
  });

  it("replaces every line: the old ones are released and deleted, the new ones reserved, and the order's identity does not change", async () => {
    const { orderId } = await placeGuestOrder(world, { lines: [{ variant: world.A, quantity: 2 }, { variant: world.B, quantity: 1 }] });
    const before = (await reload(orderId))!;
    await editOrder(orderId, (draft) => { draft.lines = [{ variantId: idOf(world.GIFT), quantity: 2 }]; });
    expect((await linesOf(orderId)).map((line) => [line.sku, line.quantity, line.lineNumber])).toEqual([["SKU-GIFT", 2, 3]]);
    expect([await stockOf(world.A), await stockOf(world.B), await stockOf(world.GIFT)]).toEqual([10, 5, 2]);
    const after = (await reload(orderId))!;
    expect(num(after.subtotal)).toBe(90);
    expect(num(after.total)).toBe(115);
    expect(after.orderNumber).toBe(before.orderNumber);
    expect(after.invoiceNumber).toBe(before.invoiceNumber);
  });

  it("changes the variant of a line: releases the old variant, reserves the new, re-snapshots the line (keeping its note) and takes the catalog price", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines[0]!.note = "Engrave: Sara"; });
    const lineBefore = (await linesOf(orderId))[0]!;
    await editOrder(orderId, (draft) => { (draft.lines[0] as DraftCatalogLine).variantId = idOf(world.B); });
    const line = only(await linesOf(orderId));
    expect(String(line._id)).toBe(String(lineBefore._id));
    expect(line).toMatchObject({ sku: "SKU-B", productName: "Beta", imageUrl: "https://img.test/SKU-B.jpg", note: "Engrave: Sara", quantity: 2 });
    expect(String(line.variantId)).toBe(idOf(world.B));
    expect(String(line.productId)).toBe(String(world.B.productId));
    expect(num(line.unitPrice)).toBe(50);
    expect(line.unitCost).toBeUndefined();
    expect([await stockOf(world.A), await stockOf(world.B)]).toEqual([10, 3]);
    expect(num((await reload(orderId))!.total)).toBe(125);
  });

  it("changes a quantity: reserves and releases exactly the difference, in the audit trail too", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 5; });
    expect(await stockOf(world.A)).toBe(5);
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; });
    expect(await stockOf(world.A)).toBe(9);
    expect(await StockMovementModel.countDocuments({ orderId, variantId: world.A._id, delta: -3 })).toBe(1);
    expect(await StockMovementModel.countDocuments({ orderId, variantId: world.A._id, delta: 4 })).toBe(1);
    const audit = (await ActivityLogModel.find({ entityId: orderId, action: "edit" }).sort({ createdAt: -1 }).lean())[0]!;
    expect(audit.changes).toMatchObject({ stockMovements: [{ sku: "SKU-A", delta: 4 }], stockAdjusted: true });
  });

  it("aggregates duplicate lines of one variant into one stock movement", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push({ variantId: idOf(world.A), quantity: 3, note: "second box" }); });
    expect(await stockOf(world.A)).toBe(5);
    expect(await StockMovementModel.countDocuments({ orderId, variantId: world.A._id, delta: -3 })).toBe(1);
    expect(await linesOf(orderId)).toHaveLength(2);
  });

  it("prices a manual override, flags it, and only keeps the flag for a line staff actually repriced", async () => {
    const { orderId } = await placeGuestOrder(world, { lines: [{ variant: world.A, quantity: 2 }, { variant: world.B, quantity: 1 }] });
    await editOrder(orderId, (draft) => { draft.lines[0]!.unitPrice = "80.00"; });
    let lines = await linesOf(orderId);
    expect([num(lines[0]!.unitPrice), lines[0]!.priceOverridden, lines[1]!.priceOverridden]).toEqual([80, true, undefined]);
    expect(num((await reload(orderId))!.total)).toBe(235); // 160 + 50 + 25
    // The console echoes every price back: the editor opens with a price only on the overridden line, and echoing the others is not an override.
    const editable = await getAdminEditableOrder(orderId);
    expect(editable.draft.lines.map((line) => line.unitPrice)).toEqual(["80.00", undefined]);
    await editOrder(orderId, (draft) => { draft.lines[1]!.unitPrice = "50.00"; draft.lines[1]!.quantity = 2; });
    lines = await linesOf(orderId);
    expect([lines[0]!.priceOverridden, lines[1]!.priceOverridden]).toEqual([true, undefined]);
    // A different price on the second line is an override of it.
    await editOrder(orderId, (draft) => { draft.lines[1]!.unitPrice = "45.50"; });
    expect((await linesOf(orderId))[1]!.priceOverridden).toBe(true);
    expect(num((await linesOf(orderId))[1]!.lineTotal)).toBe(91);
  });

  it("existing lines keep their snapshot price when the catalog price moves; a new line takes today's", async () => {
    const { orderId } = await placeGuestOrder(world);
    await VariantModel.updateOne({ _id: world.A._id }, { $set: { price: new Decimal("150.00") } });
    await VariantModel.updateOne({ _id: world.B._id }, { $set: { price: new Decimal("70.00") } });
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; draft.lines.push({ variantId: idOf(world.B), quantity: 1 }); });
    const lines = await linesOf(orderId);
    expect(lines.map((line) => num(line.unitPrice))).toEqual([100, 70]);
    expect(lines[0]!.priceOverridden).toBeUndefined();
  });

  it("an item note is saved, kept when omitted, and cleared by an empty string", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines[0]!.note = "  Engrave: Sara  "; });
    expect((await linesOf(orderId))[0]!.note).toBe("Engrave: Sara");
    await editOrder(orderId, (draft) => { delete draft.lines[0]!.note; draft.notes = "Call first"; });
    expect((await linesOf(orderId))[0]!.note).toBe("Engrave: Sara");
    await editOrder(orderId, (draft) => { draft.lines[0]!.note = ""; });
    expect((await linesOf(orderId))[0]!.note).toBeUndefined();
  });

  it("a line whose product was deleted can stay as it is (note and price edits) but a new or changed line must exist in the catalog", async () => {
    const { orderId } = await placeGuestOrder(world);
    await ProductModel.deleteOne({ _id: world.A.productId });
    await editOrder(orderId, (draft) => { draft.lines[0]!.note = "kept"; draft.lines[0]!.unitPrice = "90.00"; });
    expect(only(await linesOf(orderId))).toMatchObject({ sku: "SKU-A", productName: "Alpha", note: "kept", priceOverridden: true });
    const editable = await getAdminEditableOrder(orderId);
    const ghost = new mongoose.Types.ObjectId().toString();
    for (const mutate of [(lines: typeof editable.draft.lines) => { lines.push({ variantId: ghost, quantity: 1 }); }, (lines: typeof editable.draft.lines) => { (lines[0] as DraftCatalogLine).variantId = ghost; }]) {
      const draft = structuredClone(editable.draft);
      mutate(draft.lines);
      await expect(previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId)).rejects.toThrow(ConflictError);
    }
  });

  it("refuses a line that does not belong to the order", async () => {
    const { orderId } = await placeGuestOrder(world);
    const editable = await getAdminEditableOrder(orderId);
    const draft = structuredClone(editable.draft);
    draft.lines[0]!.lineId = new mongoose.Types.ObjectId().toString();
    await expect(previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId)).rejects.toThrow(ConflictError);
  });
});

describe("gift wrap is independent of the products", () => {
  it("adds, changes and removes it by quantity, with a snapshotted unit fee, never touching the items", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 2 }; });
    expect((await reload(orderId))!.giftWrap).toMatchObject({ quantity: 2 });
    expect([num((await reload(orderId))!.giftWrap!.fee), num((await reload(orderId))!.giftWrap!.unitFee), num((await reload(orderId))!.total)]).toEqual([60, 30, 285]);
    // A later change to the settings fee does not re-price an edit that leaves the wrap's quantity alone.
    await FulfilmentSettingsModel.updateOne({}, { $set: { giftWrapFee: new Decimal("99.00") } });
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    expect(num((await reload(orderId))!.giftWrap!.fee)).toBe(60);
    expect(num((await reload(orderId))!.total)).toBe(385); // 300 + 25 + 60
    // Changing the quantity takes today's unit fee.
    await editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 3 }; });
    expect([num((await reload(orderId))!.giftWrap!.fee), num((await reload(orderId))!.giftWrap!.unitFee)]).toEqual([297, 99]);
    await editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 1, unitFeeOverride: "10.00" }; });
    expect([num((await reload(orderId))!.giftWrap!.fee), (await reload(orderId))!.giftWrap!.quantity]).toEqual([10, 1]);
    await editOrder(orderId, (draft) => { draft.giftWrap = null; });
    expect((await reload(orderId))!.giftWrap).toBeUndefined();
    expect(num((await reload(orderId))!.total)).toBe(325);
    await editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 1 }; });
    await editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 0 }; });
    expect((await reload(orderId))!.giftWrap).toBeUndefined();
  });

  it("a wrap placed before quantities were recorded (fee only) is read as one at that fee and kept as it is", async () => {
    const { orderId } = await placeGuestOrder(world, { giftWrap: true });
    expect((await reload(orderId))!.giftWrap).toEqual({ fee: expect.anything() });
    const editable = await getAdminEditableOrder(orderId);
    expect(editable.draft.giftWrap).toEqual({ quantity: 1 });
    expect(editable.current.giftWrap).toEqual({ quantity: 1, unitFee: "30.00", fee: "30.00" });
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 4; });
    expect(num((await reload(orderId))!.giftWrap!.fee)).toBe(30);
  });

  it("needs a unit fee when Settings has none to offer", async () => {
    await FulfilmentSettingsModel.updateOne({}, { $set: { giftWrapEnabled: false } });
    const { orderId } = await placeGuestOrder(world);
    await expect(editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 1 }; })).rejects.toThrow("Gift wrap is not set up in Settings");
    await editOrder(orderId, (draft) => { draft.giftWrap = { quantity: 1, unitFeeOverride: "12.00" }; });
    expect(num((await reload(orderId))!.giftWrap!.fee)).toBe(12);
  });
});

describe("contact, address, delivery", () => {
  it("edits the contact and the whole address; the guest link and token are untouched and still open the order", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    const linkBefore = await getGuestOrderLink(orderId);
    const before = (await reload(orderId))!;
    await editOrder(orderId, (draft) => {
      draft.contact = { name: "Sara Ahmed", phone: "+201001119999", email: "new@example.com" };
      draft.fulfilment.address = { recipientName: "Omar", phone: "+201002223334", addressLine1: "5 New Rd", addressLine2: "Flat 3", city: "Giza", governorate: "Cairo", postalCode: "12345" };
      draft.fulfilment.deliveryInstructions = "Call before arriving";
    });
    const after = (await reload(orderId))!;
    expect(after).toMatchObject({ guestName: "Sara Ahmed", guestPhone: "+201001119999", guestEmail: "new@example.com" });
    expect(after.fulfilment.addressSnapshot).toMatchObject({ recipientName: "Omar", phone: "+201002223334", addressLine1: "5 New Rd", addressLine2: "Flat 3", city: "Giza", governorate: "Cairo", postalCode: "12345" });
    expect(after.fulfilment.deliveryInstructions).toBe("Call before arriving");
    // The guest link: same URL, same token, and the token still opens the order and shows the new details.
    expect(await getGuestOrderLink(orderId)).toBe(linkBefore);
    expect(isValidOrderAccessToken(orderId, deriveOrderAccessToken(orderId))).toBe(true);
    const view = await getOrderDetail({ guestOrderId: orderId, orderNumber, now: editedAt });
    expect(view.fulfilment).toMatchObject({ deliveryInstructions: "Call before arriving", addressSnapshot: { recipientName: "Omar" } });
    expect(after.customerId).toBeUndefined();
    expect(after.idempotencyKey).toBe(before.idempotencyKey);
  });

  it("clears a contact field with an empty string and leaves omitted ones alone", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.contact = { email: "" }; });
    const order = (await reload(orderId))!;
    expect(order.guestEmail).toBeUndefined();
    expect(order).toMatchObject({ guestName: "Sara", guestPhone: "+201001112223" });
  });

  it("a zone change re-prices the fee and re-dates the order; a fee override wins over the engine, and 0.00 is a valid override", async () => {
    const { orderId } = await placeGuestOrder(world);
    const before = (await reload(orderId))!;
    const { quote } = await editOrder(orderId, (draft) => { draft.fulfilment.zoneId = String(world.zones.aswan._id); });
    expect(quote.after).toMatchObject({ shippingFee: "60.00", shippingFeeOverridden: false, total: "260.00", fulfilment: { zone: "Aswan" } });
    let order = (await reload(orderId))!;
    expect([num(order.fulfilment.fee), order.fulfilment.zone, String(order.fulfilment.zoneId)]).toEqual([60, "Aswan", String(world.zones.aswan._id)]);
    expect(order.fulfilment.promisedWindow).not.toEqual(before.fulfilment.promisedWindow);
    expect(order.fulfilment.addressSnapshot?.governorate).toBe("Aswan");

    await editOrder(orderId, (draft) => { draft.fulfilment.shippingFeeOverride = "15.50"; });
    order = (await reload(orderId))!;
    expect(num(order.fulfilment.fee)).toBe(15.5);
    const editable = await getAdminEditableOrder(orderId);
    expect(editable.current).toMatchObject({ shippingFee: "15.50", shippingFeeOverridden: true });
    expect(editable.draft.fulfilment.shippingFeeOverride).toBe("15.50");
    // Editing something else keeps that fee; clearing the override returns to the engine's.
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    expect(num((await reload(orderId))!.fulfilment.fee)).toBe(15.5);
    await editOrder(orderId, (draft) => { draft.fulfilment.shippingFeeOverride = "0.00"; });
    expect(num((await reload(orderId))!.fulfilment.fee)).toBe(0);
    expect(num((await reload(orderId))!.total)).toBe(300);
    await editOrder(orderId, (draft) => { draft.fulfilment.shippingFeeOverride = null; });
    expect(num((await reload(orderId))!.fulfilment.fee)).toBe(60);
  });

  it("an order whose zone has since been deactivated keeps its zone and fee through an unrelated edit", async () => {
    const { orderId } = await placeGuestOrder(world);
    await (await import("../../../fulfilment/delivery-zone.schema")).DeliveryZoneModel.updateOne({ _id: world.zones.cairo._id }, { $set: { active: false } });
    const editable = await getAdminEditableOrder(orderId);
    expect(editable.draft.fulfilment).toMatchObject({ shippingFeeOverride: "25.00" });
    expect(editable.draft.fulfilment.zoneId).toBeUndefined();
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    const order = (await reload(orderId))!;
    expect([num(order.fulfilment.fee), order.fulfilment.zone]).toEqual([25, "Cairo"]);
  });

  it("a custom delivery: staff's own name and fee, no zone behind it, and the customer's governorate and promise left as they were", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    const before = (await reload(orderId))!;
    const { quote } = await editOrder(orderId, (draft) => { delete draft.fulfilment.zoneId; draft.fulfilment.customZone = "Uber"; draft.fulfilment.shippingFeeOverride = "140.00"; });
    expect(quote.after).toMatchObject({ shippingFee: "140.00", shippingFeeOverridden: true, total: "340.00", fulfilment: { zone: "Uber", zoneCustom: true, address: { governorate: "Cairo" } } });
    const order = (await reload(orderId))!;
    expect(order.fulfilment).toMatchObject({ mode: "DELIVERY", zone: "Uber", zoneCustom: true, addressSnapshot: { city: "Cairo", governorate: "Cairo" } });
    expect([order.fulfilment.zoneId, num(order.fulfilment.fee), num(order.total)]).toEqual([undefined, 140, 340]);
    expect([order.fulfilment.dispatchBy, order.fulfilment.promisedWindow]).toEqual([before.fulfilment.dispatchBy, before.fulfilment.promisedWindow]);
    const audit = (await ActivityLogModel.findOne({ entityId: orderId, action: "edit" }).lean())!;
    expect(audit.changes).toMatchObject({ fulfilment: { before: { shippingFee: "25.00" }, after: { customZone: "Uber", shippingFee: "140.00" } } });

    // What everyone else reads: the fee and the real governorate on the customer's order, the invoice and the slip.
    const shop = await getOrderDetail({ guestOrderId: orderId, orderNumber, now: editedAt });
    expect([num(shop.fulfilment.fee), num(shop.total), shop.fulfilment.addressSnapshot?.governorate]).toEqual([140, 340, "Cairo"]);
    const invoice = await getInvoiceByOrderId(orderId);
    expect([num(invoice.shipping), num(invoice.total), invoice.fulfilment.address?.governorate]).toEqual([140, 340, "Cairo"]);
    expect((await getPackingSlip(orderId)).shipTo).toMatchObject({ governorate: "Cairo", zone: "Uber" });

    // Reopened, it is still that delivery: untouched it is no change, and an unrelated edit keeps it.
    const editable = await getAdminEditableOrder(orderId);
    expect(editable.draft.fulfilment).toMatchObject({ customZone: "Uber", shippingFeeOverride: "140.00" });
    expect(editable.draft.fulfilment.zoneId).toBeUndefined();
    await expect(editOrder(orderId, () => undefined)).rejects.toThrow("There are no changes to save.");
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    await editOrder(orderId, (draft) => { delete draft.fulfilment.customZone; draft.fulfilment.shippingFeeOverride = null; draft.notes = "Call first"; });
    const kept = (await reload(orderId))!;
    expect([kept.fulfilment.zone, kept.fulfilment.zoneCustom, num(kept.fulfilment.fee)]).toEqual(["Uber", true, 140]);

    // Confirming (which needs verified money) has no zone to re-date from: the promise the customer has stands.
    await OrderModel.updateOne({ _id: orderId }, { $set: { "payment.status": "VERIFIED", "payment.amountReceived": 440 } });
    await transitionOrderStatus({ orderId, to: "CONFIRMED", staffId, now: editedAt });
    expect((await reload(orderId))!.fulfilment.promisedWindow).toEqual(before.fulfilment.promisedWindow);

    // Back to a saved zone: its own fee and governorate, and nothing custom left behind.
    await editOrder(orderId, (draft) => { delete draft.fulfilment.customZone; draft.fulfilment.zoneId = String(world.zones.aswan._id); draft.fulfilment.shippingFeeOverride = null; });
    const back = (await reload(orderId))!;
    expect([back.fulfilment.zone, back.fulfilment.zoneCustom, String(back.fulfilment.zoneId), num(back.fulfilment.fee), back.fulfilment.addressSnapshot?.governorate]).toEqual(["Aswan", undefined, String(world.zones.aswan._id), 60, "Aswan"]);
  });

  it("a custom delivery spelled like a saved zone keeps its own fee, and an unlisted governorate goes on the address when staff type it there", async () => {
    const { orderId } = await placeGuestOrder(world);
    const custom = (name: string, fee: string, governorate?: string) => editOrder(orderId, (draft) => {
      delete draft.fulfilment.zoneId; draft.fulfilment.customZone = name; draft.fulfilment.shippingFeeOverride = fee;
      if (governorate) draft.fulfilment.address!.governorate = governorate;
    });
    await custom("Aswan", "10.00");
    expect((await getAdminEditableOrder(orderId)).draft.fulfilment).toMatchObject({ customZone: "Aswan", shippingFeeOverride: "10.00" });
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; });
    let order = (await reload(orderId))!;
    expect([num(order.fulfilment.fee), order.fulfilment.zoneCustom, order.fulfilment.zoneId]).toEqual([10, true, undefined]);
    await custom("مطروح", "0.00", "مطروح");
    order = (await reload(orderId))!;
    expect([order.fulfilment.zone, order.fulfilment.addressSnapshot?.governorate, num(order.fulfilment.fee), num(order.total)]).toEqual(["مطروح", "مطروح", 0, 100]);
  });

  it("a custom delivery needs a fee and no saved zone beside it; a pickup order can become one, with no arrival window promised", async () => {
    const { orderId } = await placeGuestOrder(world, { mode: "PICKUP" });
    const address = { recipientName: "Sara", phone: "+201001112223", addressLine1: "9 Test St", city: "Cairo", governorate: "Cairo" };
    await expect(editOrder(orderId, (draft) => { draft.fulfilment = { mode: "DELIVERY", address, customZone: "Uber" }; })).rejects.toThrow("Set the delivery fee for a custom delivery.");
    await expect(editOrder(orderId, (draft) => { draft.fulfilment = { mode: "DELIVERY", address, customZone: "Uber", shippingFeeOverride: "5", zoneId: String(world.zones.cairo._id) }; })).rejects.toThrow("not both");
    await editOrder(orderId, (draft) => { draft.fulfilment = { mode: "DELIVERY", address, customZone: "Uber", shippingFeeOverride: "90.00" }; });
    const order = (await reload(orderId))!;
    expect(order.fulfilment).toMatchObject({ mode: "DELIVERY", zone: "Uber", zoneCustom: true });
    expect([num(order.fulfilment.fee), num(order.total), order.fulfilment.promisedWindow, order.fulfilment.pickupLocationSnapshot]).toEqual([90, 290, undefined, undefined]);
    expect(order.fulfilment.dispatchBy).toBeDefined();
  });

  it("switches DELIVERY to PICKUP and back in PLACED: pickup is free, the address is dropped, the location snapshotted", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.fulfilment = { mode: "PICKUP", pickupLocationId: String(world.pickup._id) }; });
    let order = (await reload(orderId))!;
    expect(order.fulfilment).toMatchObject({ mode: "PICKUP", pickupLocationSnapshot: { name: "Shop", address: "1 St", phone: "555-0100" } });
    expect([num(order.fulfilment.fee), num(order.total), order.fulfilment.addressSnapshot, order.fulfilment.zone, order.fulfilment.zoneId]).toEqual([0, 200, undefined, undefined, undefined]);
    expect(order.fulfilment.dispatchBy).toBeDefined();
    expect(order.status).toBe("PLACED");

    await editOrder(orderId, (draft) => {
      draft.fulfilment = { mode: "DELIVERY", zoneId: String(world.zones.cairo._id), address: { recipientName: "Sara", phone: "+201001112223", addressLine1: "9 Test St", city: "Cairo", governorate: "Cairo" } };
    });
    order = (await reload(orderId))!;
    expect(order.fulfilment).toMatchObject({ mode: "DELIVERY", zone: "Cairo", promiseFromConfirmation: true });
    expect([order.fulfilment.pickupLocationSnapshot, num(order.fulfilment.fee), num(order.total)]).toEqual([undefined, 25, 225]);
  });

  it("a mode change needs an address (to delivery) or a location (to pickup), and an available zone", async () => {
    const { orderId } = await placeGuestOrder(world);
    await expect(editOrder(orderId, (draft) => { draft.fulfilment = { mode: "PICKUP" }; })).rejects.toThrow("Select a pickup location.");
    await OrderModel.updateOne({ _id: orderId }, { $set: { "fulfilment.mode": "PICKUP" }, $unset: { "fulfilment.addressSnapshot": "", "fulfilment.zone": "", "fulfilment.zoneId": "" } });
    await expect(editOrder(orderId, (draft) => { draft.fulfilment = { mode: "DELIVERY" }; })).rejects.toThrow("A delivery address is required.");
  });

  for (const status of ["SHIPPED", "IN_TRANSIT", "DELIVERED"] as const) {
    it(`a ${status} delivery order cannot become pickup (409), but can still be edited otherwise`, async () => {
      const { orderId } = await placeGuestOrder(world);
      await OrderModel.updateOne({ _id: orderId }, { $set: { status } });
      expect((await getAdminEditableOrder(orderId)).modeChangeAllowed).toBe(false);
      await expect(editOrder(orderId, (draft) => { draft.fulfilment = { mode: "PICKUP", pickupLocationId: String(world.pickup._id) }; })).rejects.toThrow(`cannot be changed while the order is ${status}`);
      expect((await reload(orderId))!.fulfilment.mode).toBe("DELIVERY");
      await editOrder(orderId, (draft) => { draft.contact = { name: "Fixed" }; });
      expect((await reload(orderId))!.guestName).toBe("Fixed");
    });
  }

  it("a pickup order that is READY_FOR_PICKUP cannot become delivery", async () => {
    const { orderId } = await placeGuestOrder(world, { mode: "PICKUP" });
    await OrderModel.updateOne({ _id: orderId }, { $set: { status: "READY_FOR_PICKUP" } });
    await expect(editOrder(orderId, (draft) => { draft.fulfilment = { mode: "DELIVERY", zoneId: String(world.zones.cairo._id), address: { recipientName: "R", phone: "+201001112223", addressLine1: "1", city: "C", governorate: "Cairo" } }; })).rejects.toThrow(ConflictError);
  });

  it("an edit below the fulfilment minimum is allowed and warned about", async () => {
    await FulfilmentSettingsModel.updateOne({}, { $set: { orderMinimum: new Decimal("150.00") } });
    const { orderId } = await placeGuestOrder(world);
    const { quote } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; });
    expect(quote.warnings).toContain("The edited order is below the fulfilment minimum (allowed at staff discretion).");
    expect(num((await reload(orderId))!.total)).toBe(125);
  });

  it("order notes and the gift message: omitted keeps, empty clears", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.notes = "Leave with the neighbour"; draft.giftMessage = "Happy birthday"; });
    expect(await reload(orderId)).toMatchObject({ notes: "Leave with the neighbour", giftMessage: "Happy birthday" });
    await editOrder(orderId, (draft) => { delete draft.notes; delete draft.giftMessage; draft.lines[0]!.quantity = 3; });
    expect(await reload(orderId)).toMatchObject({ notes: "Leave with the neighbour", giftMessage: "Happy birthday" });
    await editOrder(orderId, (draft) => { draft.notes = ""; draft.giftMessage = ""; });
    const order = (await reload(orderId))!;
    expect([order.notes, order.giftMessage]).toEqual([undefined, undefined]);
  });
});

describe("discounts", () => {
  const promotion = (overrides: Record<string, unknown> = {}) => PromotionModel.create({
    code: "SAVE10", name: { en: "Ten", ar: "عشرة" }, description: { en: "Ten", ar: "عشرة" }, type: "PERCENT", value: new Decimal(10), active: true, conditions: {}, limits: {}, ...overrides,
  });
  const usage = async (code = "SAVE10") => (await PromotionModel.findOne({ code }).lean())!.usageCount;

  it("applies a promotion by code, snapshots it like placement does, counts the redemption, and removes it again", async () => {
    await promotion();
    const { orderId } = await placeGuestOrder(world);
    const { quote } = await editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "save10" }; });
    expect(quote.after).toMatchObject({ discount: "20.00", total: "205.00", discountSource: { kind: "PROMOTION", code: "SAVE10" } });
    let order = (await reload(orderId))!;
    expect(order.appliedPromotion).toMatchObject({ code: "SAVE10", automatic: false, type: "PERCENT" });
    expect(order.manualDiscount).toBeUndefined();
    expect((await linesOf(orderId))[0]!.promotionCode).toBe("SAVE10");
    expect(num((await linesOf(orderId))[0]!.lineDiscount)).toBe(0);
    expect(await usage()).toBe(1);

    // KEEP re-judges it against the new basket; re-saving does not count it twice.
    const { quote: kept } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    expect(kept.after).toMatchObject({ discount: "30.00", discountSource: { kind: "PROMOTION", code: "SAVE10" } });
    expect(await usage()).toBe(1);

    await editOrder(orderId, (draft) => { draft.discount = { kind: "NONE" }; });
    order = (await reload(orderId))!;
    expect(order.appliedPromotion).toBeUndefined();
    expect([num(order.discount), num(order.total)]).toEqual([0, 325]);
    expect((await linesOf(orderId))[0]!.promotionCode).toBeUndefined();
    expect(await usage()).toBe(0);
  });

  it("bypasses usage limits and the first-order rule at staff discretion, and says so; basket conditions still hold", async () => {
    await promotion({ limits: { totalUses: 1, perCustomerUses: 1 }, usageCount: 1, conditions: { firstOrderOnly: true } });
    const { orderId } = await placeGuestOrder(world);
    const { quote } = await editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "SAVE10" }; });
    expect(quote.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining("reached its usage limit"), expect.stringContaining("per-customer limit"), expect.stringContaining("first orders only"),
    ]));
    expect(num((await reload(orderId))!.discount)).toBe(20);

    await PromotionModel.updateOne({ code: "SAVE10" }, { $set: { "conditions.minSubtotal": new Decimal("500.00") } });
    await expect(editOrder(orderId, (draft) => { draft.discount = { kind: "NONE" }; })).resolves.toBeDefined();
    await expect(editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "SAVE10" }; })).rejects.toThrow("needs a higher order subtotal");
    await expect(editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "NOPE" }; })).rejects.toThrow('The promotion code "NOPE" does not exist.');
    await PromotionModel.updateOne({ code: "SAVE10" }, { $set: { active: false, "conditions.minSubtotal": null } });
    await expect(editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "SAVE10" }; })).rejects.toThrow("is not active");
  });

  it("a manual discount is capped at the subtotal, stored as a staff decision, and replaces a promotion (never both)", async () => {
    await promotion();
    const { orderId } = await placeGuestOrder(world, { promotionCode: "SAVE10" });
    expect(await usage()).toBe(1);
    expect((await reload(orderId))!.appliedPromotion).toBeDefined();
    const { quote } = await editOrder(orderId, (draft) => { draft.discount = { kind: "MANUAL", amount: "35.50", reason: "Loyal customer" }; });
    expect(quote.after).toMatchObject({ discount: "35.50", total: "189.50", discountSource: { kind: "MANUAL", reason: "Loyal customer" } });
    let order = (await reload(orderId))!;
    expect(order.appliedPromotion).toBeUndefined();
    expect(order.manualDiscount).toMatchObject({ reason: "Loyal customer", by: expect.anything(), at: editedAt });
    expect(num(order.manualDiscount!.amount)).toBe(35.5);
    expect((await linesOf(orderId))[0]!.promotionCode).toBeUndefined();
    expect(await usage()).toBe(0);

    // KEEP keeps it; a smaller basket caps it at the new subtotal.
    const capped = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; draft.discount = { kind: "KEEP" }; });
    expect(capped.quote.after.discount).toBe("35.50");
    const { quote: over } = await editOrder(orderId, (draft) => { draft.discount = { kind: "MANUAL", amount: "500.00" }; });
    expect(over.warnings).toEqual(expect.arrayContaining([expect.stringContaining("capped at the order subtotal")]));
    order = (await reload(orderId))!;
    expect([num(order.discount), num(order.subtotal), num(order.total)]).toEqual([100, 100, 25]);
    expect(num(order.manualDiscount!.amount)).toBe(100);
  });

  it("KEEP: an order that no longer qualifies for its promotion loses the discount with a warning, never an error, and the redemption is released", async () => {
    await promotion({ conditions: { minSubtotal: new Decimal("150.00") } });
    const { orderId } = await placeGuestOrder(world, { promotionCode: "SAVE10" });
    expect(num((await reload(orderId))!.discount)).toBe(20);
    const { quote } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; });
    expect(quote.warnings).toEqual([expect.stringContaining("no longer qualifies for its promotion (SAVE10")]);
    expect(quote.after).toMatchObject({ discount: "0.00", discountSource: { kind: "NONE" } });
    const order = (await reload(orderId))!;
    expect([order.appliedPromotion, num(order.discount), num(order.total)]).toEqual([undefined, 0, 125]);
    expect(await usage()).toBe(0);
  });

  it("KEEP: a promotion that was deleted is a warning too, and a legacy discount with no snapshot is kept as an amount", async () => {
    await promotion();
    const { orderId } = await placeGuestOrder(world, { promotionCode: "SAVE10" });
    await PromotionModel.deleteMany({});
    const { quote } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    expect(quote.warnings).toEqual(["The order's original promotion no longer exists, so no discount is applied."]);

    const legacy = await placeGuestOrder(world, { lines: [{ variant: world.B, quantity: 2 }] });
    await OrderModel.updateOne({ _id: legacy.orderId }, { $set: { discount: 10, total: 115 } });
    const { quote: kept } = await editOrder(legacy.orderId, (draft) => { draft.lines[0]!.quantity = 3; });
    expect(kept.warnings).toEqual([expect.stringContaining("from before promotions were recorded")]);
    expect(kept.after.discount).toBe("10.00");
  });

  it("a free-shipping promotion waives the delivery fee, unless staff set the fee by hand", async () => {
    await promotion({ code: "SHIPFREE", type: "FREE_SHIPPING", value: undefined });
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "SHIPFREE" }; });
    expect([num((await reload(orderId))!.fulfilment.fee), num((await reload(orderId))!.total)]).toEqual([0, 200]);
    const { quote } = await editOrder(orderId, (draft) => { draft.fulfilment.shippingFeeOverride = "12.00"; });
    expect(quote.warnings).toEqual(expect.arrayContaining([expect.stringContaining("free shipping was not applied")]));
    expect(num((await reload(orderId))!.fulfilment.fee)).toBe(12);
  });
});

describe("totals and tax", () => {
  for (const [mode, rate] of [["ADDED", 14], ["INCLUDED", 14]] as const) {
    it(`tax ${mode} at ${rate}%: the editor reprices with the order's own tax snapshot`, async () => {
      await wipe();
      world = await seedWorld({ tax: { mode, rate } });
      const { orderId } = await placeGuestOrder(world);
      // Editing the store's tax afterwards changes nothing: the invoice snapshot is the one that counts.
      await FulfilmentSettingsModel.updateOne({}, { $set: { tax: { mode: mode === "ADDED" ? "INCLUDED" : "ADDED", rate: 5 } } });
      const { quote } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 2; draft.lines.push({ variantId: idOf(world.B), quantity: 1 }); });
      // 250 goods + 25 shipping (+ 14% on top, or 14% already inside)
      expect(quote.after).toMatchObject({ subtotal: "250.00", taxMode: mode, tax: mode === "ADDED" ? "38.50" : "33.77", total: mode === "ADDED" ? "313.50" : "275.00" });
      expect((await reload(orderId))!.invoiceSnapshot!.tax).toMatchObject({ mode, rate });
    });
  }
});

describe("payment: never charged, never refunded, status follows the verified money", () => {
  async function paidOrder(received: number, status: string, price = "735.00") {
    await VariantModel.updateOne({ _id: world.A._id }, { $set: { price: new Decimal(price) } });
    const { orderId } = await placeGuestOrder(world, { mode: "PICKUP" }); // 2 × 735 = 1470, pickup is free
    await OrderModel.updateOne({ _id: orderId }, { $set: { "payment.status": status, "payment.amountReceived": received } });
    const proof = await PaymentProofModel.create({ orderId, submittedAt: placedAt, asset: { publicId: "p", format: "jpg", bytes: 1, mimeType: "image/jpeg", filename: "r.jpg" }, status: "VERIFIED", amountClaimed: toMoney(received), amountVerified: toMoney(received) });
    return { orderId, proof };
  }

  it("500 verified of 1470: editing the total recalculates what remains; received and the proof are untouched; PARTIALLY_PAID becomes VERIFIED when the total drops to what was received", async () => {
    const { orderId, proof } = await paidOrder(500, "PARTIALLY_PAID");
    expect((await getAdminEditableOrder(orderId)).payment).toEqual({ paymentStatus: "PARTIALLY_PAID", amountReceived: "500.00", refundedTotal: "0.00", remainingBalance: "970.00", overpaid: "0.00" });
    const { quote, saved } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; draft.lines[0]!.unitPrice = "900.00"; }); // total 900
    expect(quote.payment).toEqual({
      before: { paymentStatus: "PARTIALLY_PAID", amountReceived: "500.00", refundedTotal: "0.00", remainingBalance: "970.00", overpaid: "0.00" },
      after: { paymentStatus: "PARTIALLY_PAID", amountReceived: "500.00", refundedTotal: "0.00", remainingBalance: "400.00", overpaid: "0.00" },
    });
    expect(saved.payment).toEqual(quote.payment!.after);

    await editOrder(orderId, (draft) => { draft.lines[0]!.unitPrice = "500.00"; }); // total 500 == received
    let order = (await reload(orderId))!;
    expect([order.payment.status, num(order.payment.amountReceived), num(order.total)]).toEqual(["VERIFIED", 500, 500]);

    const { quote: over } = await editOrder(orderId, (draft) => { draft.lines[0]!.unitPrice = "400.00"; }); // total 400 < received 500
    expect(over.payment!.after).toMatchObject({ paymentStatus: "VERIFIED", overpaid: "100.00", remainingBalance: "0.00" });
    expect(over.warnings).toEqual([expect.stringContaining("overpaid by 100.00")]);
    order = (await reload(orderId))!;
    expect(num(order.payment.amountReceived)).toBe(500);
    expect(num(order.refundedTotal ?? 0)).toBe(0);
    expect(await PaymentProofModel.findById(proof._id).lean()).toMatchObject({ status: "VERIFIED" });
    expect(num((await PaymentProofModel.findById(proof._id).lean())!.amountVerified)).toBe(500);

    // Going back up: VERIFIED becomes PARTIALLY_PAID again.
    await editOrder(orderId, (draft) => { draft.lines[0]!.unitPrice = "735.00"; draft.lines[0]!.quantity = 2; });
    expect((await reload(orderId))!.payment.status).toBe("PARTIALLY_PAID");
    expect(await PaymentProofModel.countDocuments({ orderId })).toBe(1);
  });

  it("REFUNDED is sticky; the refund history is untouched; a total below what was refunded is allowed with a warning", async () => {
    const { orderId } = await paidOrder(1470, "REFUNDED");
    await OrderModel.updateOne({ _id: orderId }, { $set: { refundedTotal: 1470, "payment.refund": { reason: "damaged", amount: 1470, at: placedAt } } });
    const before = (await reload(orderId))!;
    const { quote } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; });
    expect(quote.payment!.after.paymentStatus).toBe("REFUNDED");
    expect(quote.warnings).toEqual(expect.arrayContaining([expect.stringContaining("below the 1470.00 already refunded")]));
    const after = (await reload(orderId))!;
    expect(after.payment.status).toBe("REFUNDED");
    expect(after.payment.refund).toEqual(before.payment.refund);
    expect(num(after.refundedTotal)).toBe(1470);
    expect(num(after.payment.amountReceived)).toBe(1470);
  });

  it("a pending receipt keeps its SUBMITTED status through an edit", async () => {
    const { orderId } = await paidOrder(0, "SUBMITTED");
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 1; });
    expect((await reload(orderId))!.payment.status).toBe("SUBMITTED");
  });

  it("LEGACY: a COD order edits with NOT_REQUIRED left exactly as it was, and no payment picture", async () => {
    const { orderId } = await placeGuestOrder(world);
    await OrderModel.updateOne({ _id: orderId }, { $set: { "payment.method": "COD", "payment.status": "NOT_REQUIRED" }, $unset: { "payment.policy": "", "payment.amountReceived": "" } });
    const editable = await getAdminEditableOrder(orderId);
    expect(editable.payment).toBeUndefined();
    const { quote, saved } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 4; });
    expect(quote.payment).toBeUndefined();
    expect(saved.payment).toBeUndefined();
    const order = (await reload(orderId))!;
    expect(order.payment).toMatchObject({ method: "COD", status: "NOT_REQUIRED" });
    expect(order.payment.policy).toBeUndefined();
    expect(order.payment.amountReceived).toBeUndefined();
    expect(num(order.total)).toBe(425);
  });
});

describe("inventory", () => {
  for (const status of ["PLACED", "CONFIRMED", "PROCESSING", "READY_FOR_PICKUP"] as const) {
    it(`${status}: moves exactly the quantity difference, per variant`, async () => {
      const { orderId } = await placeGuestOrder(world, { mode: "PICKUP", lines: [{ variant: world.A, quantity: 2 }, { variant: world.B, quantity: 1 }] });
      await OrderModel.updateOne({ _id: orderId }, { $set: { status } });
      const { saved } = await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 5; draft.lines[1]!.quantity = 0 + 1; draft.lines.push({ variantId: idOf(world.GIFT), quantity: 2 }); });
      expect(saved.stockAdjusted).toBe(true);
      expect([await stockOf(world.A), await stockOf(world.B), await stockOf(world.GIFT)]).toEqual([5, 4, 2]);
      await editOrder(orderId, (draft) => { draft.lines = draft.lines.filter((line) => variantOf(line) !== idOf(world.A)); });
      expect(await stockOf(world.A)).toBe(10);
    });
  }

  for (const status of ["SHIPPED", "DELIVERED", "COLLECTED", "IN_TRANSIT", "CANCELLED"] as const) {
    it(`${status}: lines and totals change on the record; no stock and no movements; status, tracking, timeline history and dates stay`, async () => {
      const { orderId } = await placeGuestOrder(world);
      const tracking = { carrierKey: "bosta", carrierName: "Bosta", trackingNumber: "T-1", url: "https://example.com/T-1", integration: "link", updatedAt: placedAt };
      await OrderModel.updateOne({ _id: orderId }, { $set: { status, ...(status === "CANCELLED" ? {} : { tracking }) } });
      const before = (await reload(orderId))!;
      const movements = await StockMovementModel.countDocuments({ orderId });
      const stock = [await stockOf(world.A), await stockOf(world.B)];
      const { quote, saved } = await editOrder(orderId, (draft) => {
        draft.lines[0]!.quantity = 6; draft.lines.push({ variantId: idOf(world.B), quantity: 9 }); draft.fulfilment.zoneId = String(world.zones.aswan._id);
      });
      expect(quote.stock).toEqual({ adjusts: false, note: `Stock was not adjusted: the order is ${status}.`, movements: [] });
      expect(saved.stockAdjusted).toBe(false);
      const after = (await reload(orderId))!;
      expect([await stockOf(world.A), await stockOf(world.B)]).toEqual(stock);
      expect(await StockMovementModel.countDocuments({ orderId })).toBe(movements);
      expect(after.status).toBe(status);
      expect(after.tracking).toEqual(before.tracking);
      expect(after.fulfilment.dispatchBy).toEqual(before.fulfilment.dispatchBy);
      expect(after.fulfilment.promisedWindow).toEqual(before.fulfilment.promisedWindow);
      expect(after.timeline.slice(0, before.timeline.length)).toEqual(before.timeline);
      expect(after.timeline.at(-1)).toMatchObject({ type: "ORDER_EDITED", metadata: { source: "ADMIN_EDITOR", stockAdjusted: false, stockNote: `Stock was not adjusted: the order is ${status}.` } });
      expect([num(after.subtotal), num(after.total), num(after.fulfilment.fee)]).toEqual([600 + 450, 600 + 450 + 60, 60]);
      expect((await linesOf(orderId)).map((line) => line.quantity)).toEqual([6, 9]);
    });
  }

  it("insufficient stock is a 409 at preview and at save, and nothing changes", async () => {
    const { orderId } = await placeGuestOrder(world);
    const snapshot = async () => JSON.stringify([await reload(orderId), await linesOf(orderId), await stockOf(world.A), await stockOf(world.B), await StockMovementModel.countDocuments(), await ActivityLogModel.countDocuments()]);
    const before = await snapshot();
    await expect(editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; draft.lines.push({ variantId: idOf(world.B), quantity: 9 }); })).rejects.toThrow("Variant SKU-B is unavailable");
    expect(await snapshot()).toBe(before);

    // Stock disappears between the preview and the save: the save still refuses, whole.
    const editable = await getAdminEditableOrder(orderId);
    const draft = structuredClone(editable.draft);
    draft.lines.push({ variantId: idOf(world.B), quantity: 4 });
    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId);
    await VariantModel.updateOne({ _id: world.B._id }, { $set: { stock: 1 } });
    const afterStockMoved = JSON.stringify([await reload(orderId), await linesOf(orderId), await stockOf(world.A)]);
    await expect(saveAdminOrderEdit(orderId, { revision: editable.revision, draft, quoteDigest: quote.digest } as never, staffId, editedAt)).rejects.toThrow(ConflictError);
    expect(JSON.stringify([await reload(orderId), await linesOf(orderId), await stockOf(world.A)])).toBe(afterStockMoved);
    expect(await stockOf(world.B)).toBe(1);
  });

  it("a failure after the order is written rolls everything back: totals, lines, stock, promotion count, audit and timeline", async () => {
    await PromotionModel.create({ code: "SAVE10", name: { en: "Ten", ar: "عشرة" }, description: { en: "Ten", ar: "عشرة" }, type: "PERCENT", value: new Decimal(10), active: true, conditions: {}, limits: {} });
    const { orderId } = await placeGuestOrder(world, { lines: [{ variant: world.A, quantity: 2 }, { variant: world.B, quantity: 1 }] });
    // The stock ledger of B no longer agrees with the order: the edit cannot trust it, after the version has been claimed and A has been decided.
    await StockMovementModel.deleteMany({ orderId, variantId: world.B._id });
    const snapshot = async () => JSON.stringify([await reload(orderId), await linesOf(orderId), await stockOf(world.A), await stockOf(world.B), await StockMovementModel.countDocuments(), await ActivityLogModel.countDocuments(), (await PromotionModel.findOne({ code: "SAVE10" }).lean())!.usageCount]);
    const before = await snapshot();
    await expect(editOrder(orderId, (draft) => {
      draft.lines[0]!.quantity = 4; draft.lines[1]!.quantity = 3; draft.discount = { kind: "PROMOTION", code: "SAVE10" }; draft.contact = { name: "Nobody" };
    })).rejects.toThrow("The original stock deductions cannot be verified");
    expect(await snapshot()).toBe(before);
  });

  it("preview writes nothing at all", async () => {
    const { orderId } = await placeGuestOrder(world);
    const editable = await getAdminEditableOrder(orderId);
    const draft = structuredClone(editable.draft);
    draft.lines.push({ variantId: idOf(world.B), quantity: 1 }); draft.discount = { kind: "MANUAL", amount: "5.00" }; draft.giftWrap = { quantity: 1 }; draft.contact = { name: "X" };
    const state = async () => JSON.stringify([await OrderModel.find().lean(), await OrderLineModel.find().lean(), await VariantModel.find().lean(), await StockMovementModel.find().lean(), await ActivityLogModel.find().lean(), await PromotionModel.find().lean()]);
    const before = await state();
    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId);
    expect(quote.after.total).toBe("300.00");
    expect(await state()).toBe(before);
  });
});

describe("what an edit never touches, and what it records", () => {
  it("keeps the order's identity: numbers, invoice snapshot, status, tracking, payment method and proofs, creation facts, timeline history", async () => {
    const { orderId } = await placeGuestOrder(world);
    await OrderModel.updateOne({ _id: orderId }, { $set: { status: "SHIPPED", tracking: { carrierKey: "bosta", carrierName: "Bosta", trackingNumber: "T-9", url: "https://example.com/T-9", integration: "link", updatedAt: placedAt } } });
    const before = (await reload(orderId))!;
    await editOrder(orderId, (draft) => { draft.lines[0]!.quantity = 3; draft.contact = { phone: "+201009998887" }; draft.fulfilment.deliveryInstructions = "Gate B"; draft.giftWrap = { quantity: 1 }; draft.discount = { kind: "MANUAL", amount: "10" }; });
    const after = (await reload(orderId))!;
    for (const field of ["orderNumber", "invoiceNumber", "invoiceSnapshot", "status", "tracking", "placedAt", "customerId", "idempotencyKey", "checkoutLocale", "termsVersionAccepted", "acceptedAt", "customerCancelUntil", "refundedTotal"] as const) {
      expect(after[field], field).toEqual(before[field]);
    }
    expect(after.payment).toEqual(before.payment);
    expect(after.timeline.slice(0, before.timeline.length)).toEqual(before.timeline);
    expect(after.timeline).toHaveLength(before.timeline.length + 1);
  });

  it("records the audit trail (names of changed personal fields, never their values) and the timeline entry with its reason", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => {
      draft.lines[0]!.quantity = 3; draft.contact = { phone: "+201009998887" }; draft.notes = "Do not tell"; draft.giftMessage = "Secret message";
      draft.giftWrap = { quantity: 1 }; draft.discount = { kind: "MANUAL", amount: "10" }; draft.fulfilment.deliveryInstructions = "Gate B";
    }, { reason: "Customer phoned in" });
    const audit = (await ActivityLogModel.findOne({ entityId: orderId, action: "edit" }).lean())!;
    expect(audit.changes).toMatchObject({
      source: "ADMIN_EDITOR", reason: "Customer phoned in", totalChange: expect.any(String), contactFieldsChanged: ["phone"], giftMessageChanged: true, notesChanged: true,
      deliveryInstructionsChanged: true, stockAdjusted: true, orderStatus: "PLACED",
      before: { total: "225.00", lines: [{ sku: "SKU-A", quantity: 2 }] }, after: { lines: [{ sku: "SKU-A", quantity: 3 }], giftWrap: { quantity: 1, unitFee: "30.00", fee: "30.00" } },
      giftWrap: { before: null }, discountSource: { before: { kind: "NONE" }, after: { kind: "MANUAL" } }, payment: { before: { paymentStatus: "AWAITING_PAYMENT" } },
    });
    const text = JSON.stringify(audit.changes);
    for (const secret of ["+201009998887", "Do not tell", "Secret message", "Gate B"]) expect(text).not.toContain(secret);
    const entry = (await reload(orderId))!.timeline.at(-1)!;
    expect(entry).toMatchObject({ type: "ORDER_EDITED", actorType: "STAFF", reason: "Customer phoned in", metadata: { source: "ADMIN_EDITOR", previousTotal: "225.00", total: "345.00", stockAdjusted: true, reason: "Customer phoned in" } });
    expect(String(entry.actorId)).toBe(staffId);
  });

  it("refuses a stale revision and a stale quote", async () => {
    const { orderId } = await placeGuestOrder(world);
    const editable = await getAdminEditableOrder(orderId);
    const draft = structuredClone(editable.draft);
    draft.lines[0]!.quantity = 3;
    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId);
    await expect(saveAdminOrderEdit(orderId, { revision: editable.revision, draft, quoteDigest: "0".repeat(64) } as never, staffId, editedAt)).rejects.toThrow("Preview the order again");
    await saveAdminOrderEdit(orderId, { revision: editable.revision, draft, quoteDigest: quote.digest } as never, staffId, editedAt);
    await expect(saveAdminOrderEdit(orderId, { revision: editable.revision, draft, quoteDigest: quote.digest } as never, staffId, editedAt)).rejects.toThrow("This order changed.");
    await expect(previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId)).rejects.toThrow("This order changed.");
    // A contact edit alone is enough to make an older draft stale.
    const next = await getAdminEditableOrder(orderId);
    await OrderModel.updateOne({ _id: orderId }, { $set: { guestName: "Someone else" } });
    await expect(previewAdminOrderEdit(orderId, { revision: next.revision, draft: next.draft } as never, editedAt, staffId)).rejects.toThrow("This order changed.");
  });

  it("two saves from the same revision: exactly one wins, the other is a 409, and the stock moved once", async () => {
    const { orderId } = await placeGuestOrder(world);
    const editable = await getAdminEditableOrder(orderId);
    const draft = structuredClone(editable.draft);
    draft.lines[0]!.quantity = 5;
    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft } as never, editedAt, staffId);
    const body = { revision: editable.revision, draft, quoteDigest: quote.digest } as never;
    const results = await Promise.allSettled([saveAdminOrderEdit(orderId, body, staffId, editedAt), saveAdminOrderEdit(orderId, body, staffId, editedAt)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failure = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(ConflictError);
    expect(await stockOf(world.A)).toBe(5);
    expect(await StockMovementModel.countDocuments({ orderId, delta: -3 })).toBe(1);
    expect((await reload(orderId))!.timeline.filter((entry) => entry.type === "ORDER_EDITED")).toHaveLength(1);
    expect(await ActivityLogModel.countDocuments({ entityId: orderId, action: "edit" })).toBe(1);
  });
});

describe("what customers, invoices and packing slips see after an edit", () => {
  it("shop order detail, invoice, packing slip and admin detail all reflect the edit, including a new product's image and item notes", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => {
      draft.lines[0]!.note = "Engrave: Sara"; draft.lines.push({ variantId: idOf(world.GIFT), quantity: 1, note: "Wrap separately" });
      draft.giftMessage = "Happy birthday"; draft.fulfilment.deliveryInstructions = "Call before arriving"; draft.discount = { kind: "MANUAL", amount: "15.00", reason: "Goodwill" };
      draft.contact = { name: "Sara Ahmed" };
    }, { reason: "Added a gift box" });

    const shop = await getOrderDetail({ guestOrderId: orderId, orderNumber, now: editedAt });
    expect(shop).toMatchObject({ giftMessage: "Happy birthday", subtotal: expect.anything(), fulfilment: { deliveryInstructions: "Call before arriving" } });
    expect(shop.lines.map((line) => [line.sku, line.note, line.imageUrl])).toEqual([
      ["SKU-A", "Engrave: Sara", "https://img.test/SKU-A.jpg"], ["SKU-GIFT", "Wrap separately", "https://img.test/SKU-GIFT.jpg"],
    ]);
    expect(num(shop.total)).toBe(255); // 200 + 45 - 15 + 25
    expect(shop.timeline.at(-1)).toEqual({ type: "ORDER_EDITED", at: editedAt });
    expect(JSON.stringify(shop)).not.toContain("Goodwill");

    const invoice = await getInvoiceByOrderId(orderId);
    expect(invoice.lines.map((line) => [line.sku, line.note, line.imageUrl])).toEqual([["SKU-A", "Engrave: Sara", "https://img.test/SKU-A.jpg"], ["SKU-GIFT", "Wrap separately", "https://img.test/SKU-GIFT.jpg"]]);
    expect(invoice).toMatchObject({ invoiceNumber: expect.stringMatching(/^INV-/), billTo: { name: "Sara Ahmed" } });
    expect([num(invoice.subtotal), num(invoice.discount), num(invoice.total)]).toEqual([245, 15, 255]);
    expect(JSON.stringify(invoice)).not.toContain("Happy birthday");

    const slip = await getPackingSlip(orderId);
    expect(slip).toMatchObject({ giftMessage: "Happy birthday", deliveryInstructions: "Call before arriving", totalUnits: 3 });
    expect(slip.lines.map((line) => [line.sku, line.note, line.imageUrl])).toEqual([["SKU-A", "Engrave: Sara", "https://img.test/SKU-A.jpg"], ["SKU-GIFT", "Wrap separately", "https://img.test/SKU-GIFT.jpg"]]);

    const admin = await getOrderDetailAdmin(orderId);
    expect(admin).toMatchObject({ giftMessage: "Happy birthday", fulfilment: { deliveryInstructions: "Call before arriving" }, manualDiscount: { reason: "Goodwill" } });
    expect(num(admin.manualDiscount!.amount)).toBe(15);
    expect(admin.lines.map((line) => [line.note, line.priceOverridden])).toEqual([["Engrave: Sara", undefined], ["Wrap separately", undefined]]);
    expect(admin.timeline.at(-1)).toMatchObject({ type: "ORDER_EDITED", reason: "Added a gift box", metadata: { source: "ADMIN_EDITOR" } });
  });

  it("an image falls back to the live product for a line that has none of its own (the same fallback the invoice uses)", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    await OrderLineModel.updateMany({ orderId }, { $unset: { imageUrl: "" } });
    const shop = await getOrderDetail({ guestOrderId: orderId, orderNumber, now: editedAt });
    expect(shop.lines[0]!.imageUrl).toBe("https://img.test/SKU-A.jpg");
    expect((await getAdminEditableOrder(orderId)).current.lines[0]!.imageUrl).toBe("https://img.test/SKU-A.jpg");
    expect((await getPackingSlip(orderId)).lines[0]!.imageUrl).toBe("https://img.test/SKU-A.jpg");
  });
});

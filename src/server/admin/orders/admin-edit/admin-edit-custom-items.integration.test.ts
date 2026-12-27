import { ConflictError } from "@kira-joo/backend-toolkit-core";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StockMovementModel } from "../../../catalog/stock-movement.schema";
import { OrderLineModel, OrderModel } from "../../../commerce/order.schema";
import { ReturnModel } from "../../../commerce/return.schema";
import { ActivityLogModel } from "../../../core/activity-log.schema";
import { connectToDatabase } from "../../../core/db/connect";
import { getInvoiceByOrderId } from "../../../invoices/get-invoice";
import { getOrderDetail } from "../../../shop/order/get-order-detail";
import { requestReturn } from "../../../shop/returns/request-return";
import { getOrderDetailAdmin } from "../get-order-detail";
import { getPackingSlip, getPickingList } from "../get-fulfilment-documents";
import { transitionOrderStatus } from "../transition-order-status";
import { getEditableOrder } from "../edit-order/edit-order";
import { isImageReferenced } from "../../media/image-cleanup";
import { getAdminEditableOrder, previewAdminOrderEdit } from "./admin-edit";
import { editOrder, editedAt, linesOf, num, placeGuestOrder, reload, seedWorld, staffId, stockOf, wipe, type World } from "./admin-edit-fixtures";
import type { DraftCatalogLine, DraftCustomLine } from "./admin-edit.types";

/** Only storage is a stub: what the editor destroys is read from its call log, and no Cloudinary is contacted. */
const provider = vi.hoisted(() => ({ destroyed: [] as string[], destroyAsset: async (publicId: string) => void provider.destroyed.push(publicId) }));
vi.mock("../../../core/assets/asset-providers", async (original) => ({ ...(await original<object>()), assetProvider: () => provider }));

process.env.MONGODB_URI ??= "mongodb://localhost:27020/store-platform-staff-test?replicaSet=rs0&directConnection=true";
process.env.MONGODB_DB ??= "store-platform-staff-test";
process.env.STORE_TIMEZONE = "Africa/Cairo";
process.env.CUSTOMER_JWT_SECRET ??= "test-customer-secret-at-least-32-characters-long";
process.env.STOREFRONT_URL = "http://localhost:3000";

let world: World;
beforeAll(async () => { await connectToDatabase(); });
afterAll(async () => { await wipe(); await ReturnModel.deleteMany({}); await mongoose.disconnect(); });
beforeEach(async () => { await wipe(); await ReturnModel.deleteMany({}); world = await seedWorld(); });

const gift = (overrides: Partial<DraftCustomLine> = {}): DraftCustomLine => ({ kind: "CUSTOM", name: { ar: "بطاقة هدية", en: "Gift card" }, unitPrice: "100.00", quantity: 1, ...overrides });
const customOf = async (orderId: string) => (await linesOf(orderId)).filter((line) => line.kind === "CUSTOM");
const ledger = () => StockMovementModel.countDocuments();

describe("creating a custom item", () => {
  it("adds it to the order: totals follow, stock and the ledger never move, and no catalog identity is invented", async () => {
    const { orderId } = await placeGuestOrder(world);
    const ledgerBefore = await ledger();
    const { quote, saved } = await editOrder(orderId, (draft) => { draft.lines.push(gift({ description: "Digital delivery", note: "Send by email" })); });
    expect(quote).toMatchObject({ totalChange: "100.00", stock: { adjusts: true, movements: [] } });
    expect(saved).toMatchObject({ total: "325.00", stockAdjusted: false });
    expect(await stockOf(world.A)).toBe(8);
    expect(await ledger()).toBe(ledgerBefore);

    const line = (await customOf(orderId))[0]!;
    expect(line).toMatchObject({ kind: "CUSTOM", lineNumber: 2, productName: "Gift card", customName: { ar: "بطاقة هدية", en: "Gift card" }, variantDescription: "Digital delivery", note: "Send by email", quantity: 1, priceOverridden: true });
    expect([num(line.unitPrice), num(line.lineTotal)]).toEqual([100, 100]);
    for (const absent of ["variantId", "productId", "sku", "imageUrl", "unitCost"] as const) expect(line[absent], absent).toBeUndefined();
    const order = (await reload(orderId))!;
    expect([num(order.subtotal), num(order.total)]).toEqual([300, 325]);
  });

  it("resolves productName in the order's locale and falls back to the other language", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ name: { ar: "خدمة تغليف" }, description: undefined })); });
    const line = (await customOf(orderId))[0]!;
    expect(line.productName).toBe("خدمة تغليف");
    expect(line.variantDescription).toBe("");
    expect(line.customName).toEqual({ ar: "خدمة تغليف" });
  });

  it("appears in the quote's before/after snapshots with its kind and name, and in the audit log", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { quote } = await editOrder(orderId, (draft) => { draft.lines.push(gift()); });
    expect(quote.before.lines).toHaveLength(1);
    expect(quote.before.lines[0]).toMatchObject({ kind: "CATALOG", sku: "SKU-A" });
    const added = quote.after.lines[1]!;
    expect(added).toMatchObject({ kind: "CUSTOM", customName: { ar: "بطاقة هدية", en: "Gift card" }, productName: "Gift card", unitPrice: "100.00", lineTotal: "100.00", priceOverridden: true });
    for (const absent of ["variantId", "sku", "productId", "imageUrl", "catalogUnitPrice"] as const) expect(added[absent], absent).toBeUndefined();
    const audit = (await ActivityLogModel.findOne({ entityId: orderId, action: "edit" }).lean())!;
    const changes = audit.changes as { after: { lines: Array<Record<string, unknown>> } };
    expect(changes.after.lines[1]).toMatchObject({ kind: "CUSTOM", customName: { en: "Gift card" }, quantity: 1, unitPrice: "100.00" });
    expect(changes.after.lines[1]).not.toHaveProperty("sku");
  });

  it("changes nothing about stock in a status that does not hold stock, and in one that does", async () => {
    const { orderId } = await placeGuestOrder(world);
    await OrderModel.updateOne({ _id: orderId }, { $set: { status: "SHIPPED" } });
    const ledgerBefore = await ledger();
    const { saved } = await editOrder(orderId, (draft) => { draft.lines.push(gift({ quantity: 3 })); });
    expect(saved).toMatchObject({ total: "525.00", stockAdjusted: false });
    expect(await stockOf(world.A)).toBe(8);
    expect(await ledger()).toBe(ledgerBefore);
  });

  it("an order made only of custom items can be edited without any catalog read", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines = [gift({ quantity: 2 })]; });
    expect(await stockOf(world.A)).toBe(10); // the catalog line was removed: its stock is released, nothing else moves
    const lines = await linesOf(orderId);
    expect(lines.map((line) => [line.kind, line.quantity])).toEqual([["CUSTOM", 2]]);
    expect(num((await reload(orderId))!.subtotal)).toBe(200);
  });
});

describe("re-editing, pricing and removing", () => {
  it("the editor reopens a custom line as a DraftCustomLine; an untouched draft is no change", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ description: "Digital", note: "Email it", quantity: 2, unitPrice: "75.50" })); });
    const editable = await getAdminEditableOrder(orderId);
    const custom = editable.draft.lines[1] as DraftCustomLine;
    expect(custom).toEqual({ kind: "CUSTOM", lineId: expect.any(String), name: { ar: "بطاقة هدية", en: "Gift card" }, unitPrice: "75.50", quantity: 2, description: "Digital", note: "Email it" });
    expect(editable.current.lines[1]).toMatchObject({ kind: "CUSTOM", lineId: custom.lineId });
    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft: editable.draft } as never, editedAt, staffId);
    expect(quote).toMatchObject({ totalChange: "0.00", warnings: [] });
  });

  it("edits name, price, quantity, description and note across a second edit, keeping the line's id and number", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ description: "Digital", note: "Email it" })); });
    const first = (await customOf(orderId))[0]!;
    await editOrder(orderId, (draft) => {
      Object.assign(draft.lines[1]!, { name: { en: "Voucher" }, unitPrice: "60.00", quantity: 3, description: "", note: "" });
    });
    const second = (await customOf(orderId))[0]!;
    expect(String(second._id)).toBe(String(first._id));
    expect(second).toMatchObject({ lineNumber: 2, productName: "Voucher", customName: { en: "Voucher" }, quantity: 3, variantDescription: "" });
    expect(second.note).toBeUndefined();
    expect([num(second.unitPrice), num(second.lineTotal)]).toEqual([60, 180]);
    expect(num((await reload(orderId))!.total)).toBe(405); // 200 + 180 + 25
    expect(await stockOf(world.A)).toBe(8);
  });

  it("omitting description and note on an existing custom line keeps them", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ description: "Digital", note: "Email it" })); });
    await editOrder(orderId, (draft) => { const line = draft.lines[1] as DraftCustomLine; delete line.description; delete line.note; line.quantity = 2; });
    expect((await customOf(orderId))[0]).toMatchObject({ variantDescription: "Digital", note: "Email it", quantity: 2 });
  });

  it("a manual discount applies to a subtotal that includes the custom item, and the remaining balance follows the new total", async () => {
    const { orderId } = await placeGuestOrder(world);
    const { quote } = await editOrder(orderId, (draft) => { draft.lines.push(gift()); draft.discount = { kind: "MANUAL", amount: "30.00", reason: "Loyalty" }; });
    const order = (await reload(orderId))!;
    expect([num(order.subtotal), num(order.discount), num(order.total)]).toEqual([300, 30, 295]);
    expect(quote.payment!.after).toMatchObject({ remainingBalance: "295.00" });
  });

  it("a promotion scoped to a product ignores a custom item; an order-wide one counts it", async () => {
    const { PromotionModel } = await import("../../../commerce/promotion.schema");
    const { Decimal } = await import("decimal.js");
    const base = { name: { en: "Ten", ar: "عشرة" }, description: { en: "Ten", ar: "عشرة" }, type: "PERCENT" as const, value: new Decimal(10), active: true, limits: {} };
    await PromotionModel.create({ ...base, code: "ONLYA", conditions: { products: [String(world.A.productId)] } });
    await PromotionModel.create({ ...base, code: "ALL", conditions: {} });
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift()); draft.discount = { kind: "PROMOTION", code: "ONLYA" }; });
    expect(num((await reload(orderId))!.discount)).toBe(20); // 10% of Alpha's 200 only
    await editOrder(orderId, (draft) => { draft.discount = { kind: "PROMOTION", code: "ALL" }; });
    expect(num((await reload(orderId))!.discount)).toBe(30); // 10% of 300
  });

  it("removes a custom item: the line is deleted, totals drop, stock and ledger untouched", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift()); });
    const ledgerBefore = await ledger();
    await editOrder(orderId, (draft) => { draft.lines = draft.lines.filter((line) => line.kind !== "CUSTOM"); });
    expect(await customOf(orderId)).toHaveLength(0);
    expect(num((await reload(orderId))!.total)).toBe(225);
    expect(await stockOf(world.A)).toBe(8);
    expect(await ledger()).toBe(ledgerBefore);
  });

  it("changing a catalog line's quantity next to a custom line still reconciles stock for the catalog line only", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift()); });
    const { quote } = await editOrder(orderId, (draft) => { (draft.lines[0] as DraftCatalogLine).quantity = 4; });
    expect(quote.stock.movements).toEqual([{ variantId: String(world.A._id), sku: "SKU-A", delta: -2 }]);
    expect(await stockOf(world.A)).toBe(6);
  });
});

describe("the picture of a custom item", () => {
  const LINK = "https://shop.example.org/gift-card.png";
  const upload = (id: string) => ({ url: `https://res.example/image/upload/v1/mimora/store/order-items/${id}.png`, publicId: `mimora/store/order-items/${id}` });
  beforeEach(() => { provider.destroyed.length = 0; });

  it("a link is stored as given, shows in the quote, the audit log and every document, and is never ours to delete", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    const { quote } = await editOrder(orderId, (draft) => { draft.lines.push(gift({ image: { url: ` ${LINK} ` } })); });
    expect(quote.after.lines[1]).toMatchObject({ kind: "CUSTOM", imageUrl: LINK });
    const line = (await customOf(orderId))[0]!;
    expect(line.imageUrl).toBe(LINK);
    expect(line.imagePublicId).toBeUndefined();

    expect((await getOrderDetailAdmin(orderId)).lines[1]).toMatchObject({ kind: "CUSTOM", imageUrl: LINK });
    expect((await getOrderDetail({ guestOrderId: orderId, orderNumber, now: editedAt })).lines[1]).toMatchObject({ kind: "CUSTOM", imageUrl: LINK });
    expect((await getInvoiceByOrderId(orderId)).lines[1]).toMatchObject({ kind: "CUSTOM", imageUrl: LINK });
    expect((await getPackingSlip(orderId)).lines[1]).toMatchObject({ kind: "CUSTOM", imageUrl: LINK });
    const changes = (await ActivityLogModel.findOne({ entityId: orderId, action: "edit" }).lean())!.changes as { after: { lines: Array<Record<string, unknown>> } };
    expect(changes.after.lines[1]).toMatchObject({ kind: "CUSTOM", imageUrl: LINK });

    await editOrder(orderId, (draft) => { (draft.lines[1] as DraftCustomLine).image = null; });
    expect((await customOf(orderId))[0]!.imageUrl).toBeUndefined();
    expect(provider.destroyed).toEqual([]);
  });

  it("survives a re-edit: reopening gives it back, an untouched draft is no change, and an edit that leaves it out keeps it", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ image: upload("a") })); });
    const editable = await getAdminEditableOrder(orderId);
    expect((editable.draft.lines[1] as DraftCustomLine).image).toEqual(upload("a"));
    const quote = await previewAdminOrderEdit(orderId, { revision: editable.revision, draft: editable.draft } as never, editedAt, staffId);
    expect(quote.after).toEqual(quote.before);
    await editOrder(orderId, (draft) => { const line = draft.lines[1] as DraftCustomLine; delete line.image; line.quantity = 2; });
    expect((await customOf(orderId))[0]).toMatchObject({ quantity: 2, imageUrl: upload("a").url, imagePublicId: upload("a").publicId });
    expect(provider.destroyed).toEqual([]);
  });

  it("an upload in use is never 'unused'; replaced, removed or gone with its line, it is destroyed after the save", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ image: upload("a") }), gift({ name: { en: "Ribbon" }, image: upload("b") })); });
    expect(await isImageReferenced(upload("a").publicId)).toBe(true);
    expect(await isImageReferenced(upload("nobody").publicId)).toBe(false);

    await editOrder(orderId, (draft) => { (draft.lines[1] as DraftCustomLine).image = { url: LINK }; });
    expect(provider.destroyed).toEqual([upload("a").publicId]);
    const [first] = await customOf(orderId);
    expect(first!.imageUrl).toBe(LINK);
    expect(first!.imagePublicId).toBeUndefined();

    await editOrder(orderId, (draft) => { draft.lines = draft.lines.slice(0, 2); });
    expect(provider.destroyed).toEqual([upload("a").publicId, upload("b").publicId]);
  });

  it("a picture another line still shows is kept when one of them drops it", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ image: upload("same") }), gift({ name: { en: "Second" }, image: upload("same") })); });
    await editOrder(orderId, (draft) => { (draft.lines[1] as DraftCustomLine).image = null; });
    expect(provider.destroyed).toEqual([]);
  });
});

describe("a line cannot change kind in place", () => {
  it("409: a custom draft line naming a catalog line, a catalog draft line naming a custom line, and an unknown custom line id", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift()); });
    const editable = await getAdminEditableOrder(orderId);
    const [catalog, custom] = editable.draft.lines as [DraftCatalogLine, DraftCustomLine];
    const quoteOf = (lines: unknown[]) => previewAdminOrderEdit(orderId, { revision: editable.revision, draft: { ...editable.draft, lines } } as never, editedAt, staffId);
    await expect(quoteOf([gift({ lineId: catalog.lineId }), custom])).rejects.toThrow(ConflictError);
    await expect(quoteOf([catalog, { variantId: String(world.A._id), quantity: 1, lineId: custom.lineId }])).rejects.toThrow(ConflictError);
    await expect(quoteOf([catalog, gift({ lineId: new mongoose.Types.ObjectId().toString() })])).rejects.toThrow(ConflictError);
  });
});

describe("every consumer of an order's lines copes with a custom item", () => {
  it("cancelling the order releases the catalog stock only; the custom line never touches stock or the ledger", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ quantity: 2 })); });
    expect(await stockOf(world.A)).toBe(8);
    const ledgerBefore = await StockMovementModel.find({ orderId }).lean();
    const cancelled = await transitionOrderStatus({ orderId, to: "CANCELLED", reason: "Customer asked", staffId, now: editedAt });
    expect(cancelled.status).toBe("CANCELLED");
    expect(await stockOf(world.A)).toBe(10);
    const after = await StockMovementModel.find({ orderId }).lean();
    expect(after).toHaveLength(ledgerBefore.length + 1);
    expect(after.every((movement) => String(movement.variantId) === String(world.A._id))).toBe(true);
    expect(after.filter((movement) => movement.delta > 0).map((movement) => movement.delta)).toEqual([2]);
    expect((await customOf(orderId))[0]).toMatchObject({ quantity: 2 }); // the record keeps its lines
  });

  it("cancelling an order that holds ONLY custom items works and moves nothing", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines = [gift()]; });
    const ledgerBefore = await ledger();
    const stock = await stockOf(world.A);
    await transitionOrderStatus({ orderId, to: "CANCELLED", reason: "x", staffId, now: editedAt });
    expect(await ledger()).toBe(ledgerBefore);
    expect(await stockOf(world.A)).toBe(stock);
  });

  it("staff detail, shop detail, invoice and packing slip show it with kind and name, and no SKU, variant or image", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ description: "Digital", note: "Email it" })); });

    const admin = await getOrderDetailAdmin(orderId);
    const adminLine = admin.lines[1]!;
    expect(adminLine).toMatchObject({ kind: "CUSTOM", customName: { ar: "بطاقة هدية", en: "Gift card" }, productName: "Gift card", variantDescription: "Digital", note: "Email it", priceOverridden: true });
    expect(adminLine).not.toHaveProperty("imageUrl");
    expect(adminLine).not.toHaveProperty("productId");
    expect(admin.lines[0]).not.toHaveProperty("kind");

    const shop = await getOrderDetail({ guestOrderId: orderId, orderNumber, now: editedAt });
    expect(shop.lines[1]).toMatchObject({ kind: "CUSTOM", customName: { en: "Gift card" }, productName: "Gift card", sku: "", variantId: "", productId: null, note: "Email it" });
    expect(shop.lines[1]).not.toHaveProperty("imageUrl");
    expect(shop.lines[0]).not.toHaveProperty("kind");
    expect(num(shop.total)).toBe(325);

    const invoice = await getInvoiceByOrderId(orderId);
    expect(invoice.lines[1]).toMatchObject({ kind: "CUSTOM", customName: { en: "Gift card" }, productName: "Gift card", sku: "", note: "Email it" });
    expect(invoice.lines[1]).not.toHaveProperty("imageUrl");
    expect(invoice.lines[0]).not.toHaveProperty("kind");
    expect(num(invoice.total)).toBe(325);

    const slip = await getPackingSlip(orderId);
    expect(slip.lines[1]).toMatchObject({ kind: "CUSTOM", customName: { en: "Gift card" }, productName: "Gift card", sku: "", variantDescription: "Digital" });
    expect(slip.lines[1]).not.toHaveProperty("imageUrl");
    expect(slip.lines[0]).not.toHaveProperty("kind");
  });

  it("the picking list keeps each custom item as its own entry (never merged by an empty SKU, never dropped) after the SKU entries", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ quantity: 5 }), gift({ name: { en: "Voucher" }, quantity: 1 })); });
    const list = await getPickingList([orderId]);
    expect(list.items.map((item) => [item.kind, item.sku, item.productName, item.quantity])).toEqual([[undefined, "SKU-A", "Alpha", 2], ["CUSTOM", "", "Gift card", 5], ["CUSTOM", "", "Voucher", 1]]);
    expect(list.totalUnits).toBe(8);
  });

  it("the packing slip lists every custom item as its own line with name, quantity, description, note and the custom flag", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift({ quantity: 5, description: "Digital", note: "Email it" }), gift({ name: { en: "Voucher" }, note: "Wrap" })); });
    const slip = await getPackingSlip(orderId);
    expect(slip.lines.map((line) => [line.kind, line.productName, line.quantity, line.variantDescription, line.note])).toEqual([
      [undefined, "Alpha", 2, expect.any(String), undefined], ["CUSTOM", "Gift card", 5, "Digital", "Email it"], ["CUSTOM", "Voucher", 1, "", "Wrap"],
    ]);
    expect(slip.totalUnits).toBe(8);
  });

  it("the original quantity/address editor refuses an order with a custom item instead of corrupting it", async () => {
    const { orderId } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift()); });
    await expect(getEditableOrder(orderId)).rejects.toThrow("This order has custom items; use the order editor.");
  });

  it("a custom item is not returnable: a return request naming it is a 409 and nothing is recorded", async () => {
    const { orderId, orderNumber } = await placeGuestOrder(world);
    await editOrder(orderId, (draft) => { draft.lines.push(gift()); });
    const customerId = new mongoose.Types.ObjectId();
    const deliveredAt = new Date(editedAt.getTime() - 86_400_000);
    await OrderModel.updateOne({ _id: orderId }, { $set: { status: "DELIVERED", customerId }, $push: { timeline: { type: "ORDER_DELIVERED", at: deliveredAt, actorType: "STAFF" } } });
    const lineId = String((await customOf(orderId))[0]!._id);
    await expect(requestReturn({
      customer: { _id: String(customerId), name: "Sara", phone: "+201001112223" }, orderNumber, reason: "x", now: editedAt,
      lines: [{ orderLineId: lineId, quantity: 1, reason: "x", condition: "x" }],
    })).rejects.toThrow("A custom item cannot be returned.");
    expect(await ReturnModel.countDocuments()).toBe(0);
    expect(await OrderLineModel.countDocuments({ orderId })).toBe(2);
  });
});

import "reflect-metadata";
import { ConflictError } from "@kira-joo/backend-toolkit-core";
import { toMoney } from "@kira-joo/toolkit-common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import { AdminOrderDraftDto } from "../../dto/admin-edit-order.dto";
import { planGiftWrap, giftWrapCharge } from "./admin-edit-gift-wrap";
import { planLines, reconcileStock, type EditCatalog } from "./admin-edit-lines";
import { modeChangeAllowed } from "./admin-edit-fulfilment";

const id = () => new mongoose.Types.ObjectId();
const money = (value: string) => toMoney(value);

describe("planGiftWrap", () => {
  const settings = { giftWrapEnabled: true, giftWrapFee: money("30.00") };
  const wrap = (fee: string, quantity?: number, unitFee?: string) => ({ fee: money(fee), ...(quantity ? { quantity } : {}), ...(unitFee ? { unitFee: money(unitFee) } : {}) });
  const view = (charge: ReturnType<typeof planGiftWrap>) => charge && { fee: charge.fee.toFixed(2), quantity: charge.quantity, unitFee: charge.unitFee.toFixed(2) };

  it("omitted keeps what the order has, reading a fee-only legacy wrap as one unit", () => {
    expect(planGiftWrap({ existing: undefined, draft: undefined, settings })).toBeUndefined();
    expect(view(planGiftWrap({ existing: wrap("25.00"), draft: undefined, settings }))).toEqual({ fee: "25.00", quantity: 1, unitFee: "25.00" });
    expect(view(giftWrapCharge(wrap("90.00", 3)))).toEqual({ fee: "90.00", quantity: 3, unitFee: "30.00" });
  });

  it("null and quantity 0 remove it", () => {
    expect(planGiftWrap({ existing: wrap("30.00", 1, "30.00"), draft: null, settings })).toBeUndefined();
    expect(planGiftWrap({ existing: wrap("30.00", 1, "30.00"), draft: { quantity: 0 }, settings })).toBeUndefined();
    expect(planGiftWrap({ existing: undefined, draft: { quantity: 0 }, settings })).toBeUndefined();
  });

  it("a new wrap takes the settings fee times the quantity; an override wins, and 0.00 is a valid override", () => {
    expect(view(planGiftWrap({ existing: undefined, draft: { quantity: 3 }, settings }))).toEqual({ fee: "90.00", quantity: 3, unitFee: "30.00" });
    expect(view(planGiftWrap({ existing: undefined, draft: { quantity: 3, unitFeeOverride: "12.50" }, settings }))).toEqual({ fee: "37.50", quantity: 3, unitFee: "12.50" });
    expect(view(planGiftWrap({ existing: undefined, draft: { quantity: 2, unitFeeOverride: "0.00" }, settings }))).toEqual({ fee: "0.00", quantity: 2, unitFee: "0.00" });
  });

  it("an unchanged quantity keeps the fee it was sold at even when the settings fee has moved; a changed one takes today's", () => {
    const existing = wrap("60.00", 2, "30.00");
    const moved = { giftWrapEnabled: true, giftWrapFee: money("99.00") };
    expect(view(planGiftWrap({ existing, draft: { quantity: 2 }, settings: moved }))).toEqual({ fee: "60.00", quantity: 2, unitFee: "30.00" });
    expect(view(planGiftWrap({ existing, draft: { quantity: 3 }, settings: moved }))).toEqual({ fee: "297.00", quantity: 3, unitFee: "99.00" });
    expect(view(planGiftWrap({ existing, draft: { quantity: 2, unitFeeOverride: "5" }, settings: moved }))).toEqual({ fee: "10.00", quantity: 2, unitFee: "5.00" });
  });

  it("falls back to the recorded unit fee when Settings no longer offers gift wrap, and refuses when there is nothing to price it with", () => {
    const off = { giftWrapEnabled: false, giftWrapFee: money("30.00") };
    expect(view(planGiftWrap({ existing: wrap("60.00", 2, "30.00"), draft: { quantity: 3 }, settings: off }))).toEqual({ fee: "90.00", quantity: 3, unitFee: "30.00" });
    expect(() => planGiftWrap({ existing: undefined, draft: { quantity: 1 }, settings: off })).toThrow(ConflictError);
  });

  it("never rounds through a float: 3 × 0.10 is exactly 0.30", () => {
    expect(view(planGiftWrap({ existing: undefined, draft: { quantity: 3, unitFeeOverride: "0.10" }, settings }))!.fee).toBe("0.30");
    expect(view(planGiftWrap({ existing: undefined, draft: { quantity: 7, unitFeeOverride: "0.15" }, settings }))!.fee).toBe("1.05");
  });
});

describe("planLines and reconcileStock", () => {
  const productA = { _id: id(), lifecycle: "published", name: { en: "Alpha", ar: "ألف" }, categoryId: id(), collectionIds: [], images: [{ secureUrl: "https://i/a.jpg" }], optionAxes: [] };
  const productB = { _id: id(), lifecycle: "published", name: { en: "Beta", ar: "باء" }, categoryId: id(), collectionIds: [], images: [], optionAxes: [] };
  const variant = (product: { _id: mongoose.Types.ObjectId }, sku: string, price: string, stock: number, extra: Record<string, unknown> = {}) =>
    ({ _id: id(), productId: product._id, sku, price: money(price), stock, optionValues: [], discontinued: false, backorderPolicy: "DENY", ...extra });
  const vA = variant(productA, "A", "100.00", 10);
  const vB = variant(productB, "B", "50.00", 2);
  const catalog = (...variants: Array<typeof vA>): EditCatalog => ({
    variants: new Map(variants.map((entry) => [String(entry._id), entry as never])),
    products: new Map([productA, productB].map((entry) => [String(entry._id), entry as never])),
  });
  const orderId = id();
  const line = (v: typeof vA, quantity: number, extra: Record<string, unknown> = {}) => ({
    _id: id(), orderId, lineNumber: 1, variantId: v._id, productId: v.productId, sku: v.sku, productName: "Old", variantDescription: "Old", quantity, unitPrice: money("90.00"), lineTotal: money("90.00").mul(quantity), lineDiscount: money("0"), ...extra,
  });

  it("an existing line of the same variant keeps its whole snapshot, with no catalog entry needed", () => {
    const previous = [line(vA, 2, { imageUrl: "https://i/old.jpg", unitCost: money("40.00") })];
    const [planned] = planLines({ previous: previous as never, draft: [{ lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 3 }], catalog: { variants: new Map(), products: new Map() }, locale: "en" });
    expect(planned).toMatchObject({ productName: "Old", imageUrl: "https://i/old.jpg", quantity: 3, priceOverridden: false, resnapshotted: false });
    expect(planned!.unitPrice.toFixed(2)).toBe("90.00");
    expect(planned!.lineTotal.toFixed(2)).toBe("270.00");
  });

  it("a price equal to the line's own is not an override; a different one is; matching the catalog price is not", () => {
    const previous = [line(vA, 1)];
    const plan = (unitPrice: string) => planLines({ previous: previous as never, draft: [{ lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 1, unitPrice }], catalog: catalog(vA), locale: "en" })[0]!;
    expect(plan("90.00").priceOverridden).toBe(false);
    expect(plan("80.00")).toMatchObject({ priceOverridden: true });
    expect(plan("100.00").priceOverridden).toBe(false);
    expect(plan("80.00").unitPrice.toFixed(2)).toBe("80.00");
  });

  it("a new line or a changed variant is snapshotted from the catalog; an unknown variant is a 409", () => {
    const previous = [line(vA, 2, { note: "keep me" })];
    const planned = planLines({ previous: previous as never, draft: [{ lineId: String(previous[0]!._id), variantId: String(vB._id), quantity: 2 }, { variantId: String(vA._id), quantity: 1, unitPrice: "70.00" }], catalog: catalog(vA, vB), locale: "ar" });
    expect(planned[0]).toMatchObject({ sku: "B", productName: "باء", note: "keep me", resnapshotted: true, lineNumber: 1, priceOverridden: false });
    expect(planned[0]!._id).toBe(previous[0]!._id);
    expect(planned[1]).toMatchObject({ sku: "A", lineNumber: 2, priceOverridden: true, imageUrl: "https://i/a.jpg" });
    expect(planned[1]!._id).toBeUndefined();
    expect(() => planLines({ previous: previous as never, draft: [{ variantId: String(id()), quantity: 1 }], catalog: catalog(vA), locale: "en" })).toThrow(ConflictError);
    expect(() => planLines({ previous: previous as never, draft: [{ lineId: String(id()), variantId: String(vA._id), quantity: 1 }], catalog: catalog(vA), locale: "en" })).toThrow(ConflictError);
    expect(() => planLines({ previous: previous as never, draft: [{ lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 1 }, { lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 1 }], catalog: catalog(vA), locale: "en" })).toThrow(ConflictError);
  });

  it("stock moves by the net per-variant difference, in canonical order, aggregating duplicates; a variant change is a release plus a reservation", () => {
    const previous = [line(vA, 4), line(vB, 1, { lineNumber: 2 })];
    const planned = planLines({
      previous: previous as never, catalog: catalog(vA, vB), locale: "en",
      draft: [{ lineId: String(previous[0]!._id), variantId: String(vB._id), quantity: 1 }, { variantId: String(vA._id), quantity: 1 }, { variantId: String(vA._id), quantity: 1 }],
    });
    // A: 4 → 2 (release 2); B: 1 → 1 (the changed line's 1 replaces the removed line's 1: no movement).
    const plan = reconcileStock({ previous: previous as never, planned, catalog: catalog(vA, vB) });
    expect(plan.releases.map(({ variantId, quantity }) => [String(variantId), quantity])).toEqual([[String(vA._id), 2]]);
    expect(plan.additions).toEqual([]);
    const sorted = [...plan.movements].map((movement) => movement.variantId);
    expect(sorted).toEqual([...sorted].sort());
  });

  it("an addition that is not purchasable is a 409 naming the SKU; a removal for a variant that no longer exists is a warning", () => {
    const previous = [line(vA, 1), line(vB, 1, { lineNumber: 2 })];
    const grow = planLines({ previous: previous as never, catalog: catalog(vA, vB), locale: "en", draft: [{ lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 1 }, { lineId: String(previous[1]!._id), variantId: String(vB._id), quantity: 4 }] });
    expect(() => reconcileStock({ previous: previous as never, planned: grow, catalog: catalog(vA, vB) })).toThrow("Variant B is unavailable in the additional quantity requested.");
    const discontinued = catalog({ ...vA, discontinued: true } as never, vB);
    const more = planLines({ previous: previous as never, catalog: discontinued, locale: "en", draft: [{ lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 2 }, { lineId: String(previous[1]!._id), variantId: String(vB._id), quantity: 1 }] });
    expect(() => reconcileStock({ previous: previous as never, planned: more, catalog: discontinued })).toThrow(ConflictError);

    const gone = catalog(vA);
    const drop = planLines({ previous: previous as never, catalog: gone, locale: "en", draft: [{ lineId: String(previous[0]!._id), variantId: String(vA._id), quantity: 1 }] });
    const plan = reconcileStock({ previous: previous as never, planned: drop, catalog: gone });
    expect(plan.releases).toEqual([]);
    expect(plan.warnings).toEqual(["Variant B no longer exists, so 1 unit(s) of its stock could not be released."]);
  });
});

describe("modeChangeAllowed", () => {
  it("is false exactly for the statuses that exist for one mode only", () => {
    for (const status of ["SHIPPED", "IN_TRANSIT", "DELIVERED", "READY_FOR_PICKUP", "COLLECTED"] as const) expect(modeChangeAllowed(status), status).toBe(false);
    for (const status of ["PLACED", "CONFIRMED", "PROCESSING", "CANCELLED"] as const) expect(modeChangeAllowed(status), status).toBe(true);
  });
});

describe("AdminOrderDraftDto", () => {
  const errors = async (value: unknown) => validate(plainToInstance(AdminOrderDraftDto, value));
  const valid = () => ({ lines: [{ variantId: String(id()), quantity: 1 }], contact: {}, fulfilment: { mode: "PICKUP" } });

  it("accepts the minimal draft, null gift wrap and a null fee override", async () => {
    expect(await errors(valid())).toEqual([]);
    expect(await errors({ ...valid(), giftWrap: null, fulfilment: { mode: "PICKUP", shippingFeeOverride: null } })).toEqual([]);
    expect(await errors({ ...valid(), discount: { kind: "KEEP" }, giftWrap: { quantity: 0 } })).toEqual([]);
  });

  it("a custom delivery needs a non-blank name and its own fee; 0.00 is one", async () => {
    const delivery = (fulfilment: object) => errors({ ...valid(), fulfilment: { mode: "DELIVERY", ...fulfilment } });
    expect(await delivery({ customZone: " Uber ", shippingFeeOverride: "0.00" })).toEqual([]);
    for (const refused of [{ customZone: "Uber" }, { customZone: "Uber", shippingFeeOverride: null }, { customZone: "Uber", shippingFeeOverride: "cheap" }, { customZone: "  ", shippingFeeOverride: "5" }, { customZone: "x".repeat(101), shippingFeeOverride: "5" }]) {
      expect(await delivery(refused), JSON.stringify(refused)).not.toEqual([]);
    }
  });

  it("requires lines, contact and fulfilment, and refuses an unknown discount kind", async () => {
    expect((await errors({})).map((entry) => entry.property).sort()).toEqual(["contact", "fulfilment", "lines"]);
    expect(await errors({ ...valid(), discount: { kind: "BOGO" } })).not.toEqual([]);
  });
});

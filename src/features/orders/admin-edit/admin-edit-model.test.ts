import { describe, expect, it } from "vitest";
import {
  addCatalogLine, changeLineVariant, editorDraftFromEditable, isDirty, reasonOf, removeLine, setDiscountKind, setGiftWrapEnabled, setLineNote, setLinePrice,
  setLinePriceOverride, setLineQuantity, setMode, setZone, stepLineQuantity, toRequestDraft, validateDraft, type CatalogVariantChoice, type EditorDraft,
} from "./admin-edit-model";
import { editable, line, snapshot } from "./admin-edit-fixtures";

const order = editable();
const start = () => editorDraftFromEditable(order);
const send = (draft: EditorDraft) => toRequestDraft(draft, order.options);
const choice = (overrides: Partial<CatalogVariantChoice> = {}): CatalogVariantChoice => ({ variantId: "var-9", sku: "LIN-RED-L", variantDescription: "أحمر / L", price: "120.00", productId: "prod-1", productName: "قميص كتان", ...overrides });

describe("draft from the editable order", () => {
  it("starts exactly as the order stands, so an untouched draft is not dirty and sends what the server gave", () => {
    const draft = start();
    expect(isDirty(start(), draft, order.options)).toBe(false);
    const wire = send(draft);
    expect(wire.lines).toEqual([
      { lineId: "line-1", variantId: "var-1", quantity: 2, note: "" },
      { lineId: "line-2", variantId: "var-2", quantity: 1, note: "" },
    ]);
    expect(wire.discount).toEqual({ kind: "KEEP" });
    expect(wire.giftWrap).toBeNull();
    expect(wire.fulfilment).toMatchObject({ mode: "DELIVERY", zoneId: "zone-giza", shippingFeeOverride: null });
  });

  it("takes display fields (name, sku, image) from the current snapshot, never from the wire draft", () => {
    const [first] = start().lines;
    expect(first).toMatchObject({ productName: "قميص كتان Linen Shirt", sku: "LIN-BLU-M", imageUrl: "https://img.test/shirt.jpg", productId: "prod-1", orderUnitPrice: "100.00", quantity: "2" });
  });

  it("keeps a hand-priced line an override even when the server's draft omits its price, so an untouched save never resets it", () => {
    const o = editable({ current: snapshot({ lines: [line({ unitPrice: "80.00", catalogUnitPrice: "100.00", priceOverridden: true })] }), draft: { ...editable().draft, lines: [{ lineId: "line-1", variantId: "var-1", quantity: 2 }] } });
    const draft = editorDraftFromEditable(o);
    expect(draft.lines[0]).toMatchObject({ priceOverride: true, unitPrice: "80.00", wasOverridden: true });
    expect(toRequestDraft(draft, o.options).lines[0].unitPrice).toBe("80.00");
  });

  it("opens a shipping-fee and gift-wrap override the server's draft already carries", () => {
    const o = editable();
    o.draft.fulfilment.shippingFeeOverride = "0.00";
    o.draft.giftWrap = { quantity: 2, unitFeeOverride: "30.00" };
    const draft = editorDraftFromEditable(o);
    expect(draft.shippingFeeOverride).toBe(true);
    expect(draft.shippingFee).toBe("0.00");
    expect(draft.giftWrap).toEqual({ enabled: true, quantity: "2", overrideFee: true, unitFee: "30.00" });
    expect(toRequestDraft(draft, o.options).fulfilment.shippingFeeOverride).toBe("0.00");
  });
});

describe("lines: add, remove, quantity, note", () => {
  it("removes a line, and can remove every line (the server needs one to save, the form validates it)", () => {
    let draft = removeLine(start(), "line-1");
    expect(draft.lines.map((l) => l.lineId)).toEqual(["line-2"]);
    draft = removeLine(draft, "line-2");
    expect(draft.lines).toEqual([]);
    expect(validateDraft(draft, order.options).lines).toMatch(/at least one/i);
  });

  it("can rebuild an emptied order from the catalogue", () => {
    let draft = removeLine(removeLine(start(), "line-1"), "line-2");
    draft = addCatalogLine(draft, choice());
    expect(send(draft).lines).toEqual([{ variantId: "var-9", quantity: 1, note: "" }]);
    expect(validateDraft(draft, order.options).lines).toBeUndefined();
  });

  it("adds a new line with no lineId and no price (the catalogue price applies), and merges a variant already on the order", () => {
    let draft = addCatalogLine(start(), choice());
    expect(draft.lines).toHaveLength(3);
    const added = send(draft).lines[2];
    expect(added.lineId).toBeUndefined();
    expect(added.unitPrice).toBeUndefined();
    draft = addCatalogLine(draft, choice({ variantId: "var-1" }));
    expect(draft.lines).toHaveLength(3);
    expect(draft.lines[0].quantity).toBe("3");
  });

  it("steps the quantity within 1..999 whatever the text says", () => {
    let draft = setLineQuantity(start(), "line-1", "");
    expect(stepLineQuantity(draft, "line-1", 1).lines[0].quantity).toBe("2");
    draft = setLineQuantity(start(), "line-1", "1");
    expect(stepLineQuantity(draft, "line-1", -1).lines[0].quantity).toBe("1");
    draft = setLineQuantity(start(), "line-1", "999");
    expect(stepLineQuantity(draft, "line-1", 1).lines[0].quantity).toBe("999");
  });

  it("rejects a quantity of 0, blank, decimal or above 999 per line", () => {
    for (const bad of ["0", "", "1.5", "1000"]) {
      expect(validateDraft(setLineQuantity(start(), "line-1", bad), order.options)["lines.0.quantity"]).toBeTruthy();
    }
    expect(validateDraft(setLineQuantity(start(), "line-1", "999"), order.options)["lines.0.quantity"]).toBeUndefined();
  });

  it("sends the note, trimmed, and an empty note clears it", () => {
    expect(send(setLineNote(start(), "line-1", "  gift wrap this one  ")).lines[0].note).toBe("gift wrap this one");
    const noted = editable();
    noted.draft.lines[0].note = "old note";
    const draft = editorDraftFromEditable(noted);
    expect(toRequestDraft(setLineNote(draft, "line-1", ""), noted.options).lines[0].note).toBe("");
  });

  it("limits an item note to 500 characters", () => {
    expect(validateDraft(setLineNote(start(), "line-1", "x".repeat(501)), order.options)["lines.0.note"]).toBeTruthy();
  });
});

describe("variant change", () => {
  it("re-points the line at the new variant, keeping its lineId, and sends no price so the catalogue price applies", () => {
    const draft = changeLineVariant(start(), "line-1", choice());
    const wire = send(draft).lines[0];
    expect(wire).toMatchObject({ lineId: "line-1", variantId: "var-9", quantity: 2 });
    expect(wire.unitPrice).toBeUndefined();
    expect(draft.lines[0]).toMatchObject({ sku: "LIN-RED-L", variantDescription: "أحمر / L", catalogUnitPrice: "120.00" });
  });

  it("drops a price override that belonged to the old variant", () => {
    let draft = setLinePriceOverride(start(), "line-1", true);
    draft = setLinePrice(draft, "line-1", "80.00");
    draft = changeLineVariant(draft, "line-1", choice());
    expect(draft.lines[0].priceOverride).toBe(false);
    expect(send(draft).lines[0].unitPrice).toBeUndefined();
  });

  it("returning to the original variant restores the order's own price", () => {
    let draft = changeLineVariant(start(), "line-1", choice());
    draft = changeLineVariant(draft, "line-1", choice({ variantId: "var-1", sku: "LIN-BLU-M", price: "100.00" }));
    expect(draft.lines[0].unitPrice).toBe("100.00");
    expect(send(draft).lines[0].unitPrice).toBeUndefined();
    expect(isDirty(start(), draft, order.options)).toBe(false);
  });
});

describe("price override", () => {
  it("is off by default: the price is omitted so the server keeps the snapshot price", () => {
    expect(send(start()).lines[0]).not.toHaveProperty("unitPrice");
  });

  it("turning it on starts from the order's price and sends the typed value as a decimal string", () => {
    let draft = setLinePriceOverride(start(), "line-1", true);
    expect(draft.lines[0].unitPrice).toBe("100.00");
    draft = setLinePrice(draft, "line-1", " 79.50 ");
    expect(send(draft).lines[0].unitPrice).toBe("79.50");
  });

  it("validates the override as money (digits, at most two decimals), allows 0.00, never a float-looking value", () => {
    const check = (value: string) => validateDraft(setLinePrice(setLinePriceOverride(start(), "line-1", true), "line-1", value), order.options)["lines.0.unitPrice"];
    expect(check("0.00")).toBeUndefined();
    expect(check("79.5")).toBeUndefined();
    expect(check("79.555")).toBeTruthy();
    expect(check("-5")).toBeTruthy();
    expect(check("1e3")).toBeTruthy();
    expect(check("")).toBeTruthy();
  });

  it("handing a previously hand-set price back to the catalogue says so explicitly (omitting it would keep the override)", () => {
    const o = editable({ current: snapshot({ lines: [line({ unitPrice: "80.00", catalogUnitPrice: "100.00", priceOverridden: true })] }) });
    let draft = editorDraftFromEditable(o);
    draft = setLinePriceOverride(draft, "line-1", false);
    expect(toRequestDraft(draft, o.options).lines[0].unitPrice).toBe("100.00");
  });
});

describe("discount kinds", () => {
  it("KEEP and NONE carry only their kind", () => {
    expect(send(start()).discount).toEqual({ kind: "KEEP" });
    expect(send(setDiscountKind(start(), "NONE")).discount).toEqual({ kind: "NONE" });
  });

  it("PROMOTION sends the trimmed code and requires one", () => {
    let draft = setDiscountKind(start(), "PROMOTION");
    expect(validateDraft(draft, order.options)["discount.code"]).toBeTruthy();
    draft = { ...draft, discount: { ...draft.discount, code: "  SUMMER10 " } };
    expect(send(draft).discount).toEqual({ kind: "PROMOTION", code: "SUMMER10" });
    expect(validateDraft(draft, order.options)["discount.code"]).toBeUndefined();
  });

  it("MANUAL sends amount and optional reason; the amount must be above zero", () => {
    let draft = setDiscountKind(start(), "MANUAL");
    expect(validateDraft(draft, order.options)["discount.amount"]).toBeTruthy();
    draft = { ...draft, discount: { ...draft.discount, amount: "0.00" } };
    expect(validateDraft(draft, order.options)["discount.amount"]).toBeTruthy();
    draft = { ...draft, discount: { ...draft.discount, amount: "100.00", reason: " price match " } };
    expect(send(draft).discount).toEqual({ kind: "MANUAL", amount: "100.00", reason: "price match" });
    expect(send({ ...draft, discount: { ...draft.discount, reason: "" } }).discount).toEqual({ kind: "MANUAL", amount: "100.00" });
  });
});

describe("gift wrap", () => {
  it("is null when off, even if a quantity is left in the form", () => {
    expect(send(start()).giftWrap).toBeNull();
  });

  it("turning it on defaults to one box and sends no fee override (the store fee applies)", () => {
    const draft = setGiftWrapEnabled(start(), true);
    expect(send(draft).giftWrap).toEqual({ quantity: 1 });
  });

  it("sends a unit-fee override only when staff set it, validated as money", () => {
    let draft = setGiftWrapEnabled(start(), true);
    draft = { ...draft, giftWrap: { ...draft.giftWrap, quantity: "3", overrideFee: true, unitFee: "30.00" } };
    expect(send(draft).giftWrap).toEqual({ quantity: 3, unitFeeOverride: "30.00" });
    expect(validateDraft({ ...draft, giftWrap: { ...draft.giftWrap, unitFee: "abc" } }, order.options)["giftWrap.unitFee"]).toBeTruthy();
    expect(validateDraft({ ...draft, giftWrap: { ...draft.giftWrap, quantity: "0" } }, order.options)["giftWrap.quantity"]).toBeTruthy();
  });
});

describe("fulfilment", () => {
  it("delivery sends the address, zone, instructions and a null fee unless overridden", () => {
    const wire = send({ ...start(), deliveryInstructions: "  call first " }).fulfilment;
    expect(wire).toMatchObject({ mode: "DELIVERY", zoneId: "zone-giza", deliveryInstructions: "call first", shippingFeeOverride: null });
    expect(wire.address).toMatchObject({ recipientName: "منى Mona", city: "Giza" });
  });

  it("a delivery-fee override of 0.00 is sent as '0.00' (free delivery), not dropped", () => {
    const wire = send({ ...start(), shippingFeeOverride: true, shippingFee: "0.00" }).fulfilment;
    expect(wire.shippingFeeOverride).toBe("0.00");
  });

  it("switching to pickup sends only the pickup location (no address, fee or instructions)", () => {
    const draft = { ...setMode(start(), "PICKUP"), pickupLocationId: "loc-1" };
    expect(send(draft).fulfilment).toEqual({ mode: "PICKUP", pickupLocationId: "loc-1" });
    expect(validateDraft({ ...draft, pickupLocationId: "" }, order.options).pickupLocationId).toBeTruthy();
  });

  it("switching a pickup order to delivery pre-fills the recipient from the contact, and keeps an existing address", () => {
    const pickup = { ...start(), address: { recipientName: "", phone: "", addressLine1: "", addressLine2: "", city: "", governorate: "", postalCode: "" }, mode: "PICKUP" as const };
    const delivery = setMode(pickup, "DELIVERY");
    expect(delivery.address).toMatchObject({ recipientName: "منى Mona", phone: "+201001234567" });
    expect(setMode(start(), "PICKUP").address.recipientName).toBe("منى Mona");
  });

  it("requires the delivery address, a zone when the store prices by zone, and sets the governorate from the zone", () => {
    const empty = { ...start(), zoneId: "", address: { ...start().address, city: "", addressLine1: "" } };
    const errors = validateDraft(empty, order.options);
    expect(errors["address.city"]).toBeTruthy();
    expect(errors["address.addressLine1"]).toBeTruthy();
    expect(errors.zoneId).toBeTruthy();
    expect(setZone(start(), "zone-cairo", "Cairo").address.governorate).toBe("Cairo");
    const noZones = { byZone: false, pickupLocations: [] };
    expect(validateDraft({ ...start(), address: { ...start().address, governorate: "" } }, noZones)["address.governorate"]).toBeTruthy();
  });

  it("omits zoneId when the store does not price by zone", () => {
    expect(toRequestDraft(start(), { byZone: false }).fulfilment.zoneId).toBeUndefined();
  });
});

describe("contact, messages, reason", () => {
  it("validates the email shape only when one is given", () => {
    expect(validateDraft({ ...start(), contact: { name: "", phone: "", email: "" } }, order.options)["contact.email"]).toBeUndefined();
    expect(validateDraft({ ...start(), contact: { name: "", phone: "", email: "nope" } }, order.options)["contact.email"]).toBeTruthy();
  });

  it("trims the gift message and notes, and limits their length", () => {
    const wire = send({ ...start(), giftMessage: " كل عام وأنتم بخير ", notes: " fragile " });
    expect(wire.giftMessage).toBe("كل عام وأنتم بخير");
    expect(wire.notes).toBe("fragile");
    expect(validateDraft({ ...start(), giftMessage: "x".repeat(1001) }, order.options).giftMessage).toBeTruthy();
    expect(validateDraft({ ...start(), notes: "x".repeat(501) }, order.options).notes).toBeTruthy();
  });

  it("the reason travels with the save, not the draft, and an empty one is not sent", () => {
    const draft = { ...start(), reason: "  customer called  " };
    expect(reasonOf(draft)).toBe("customer called");
    expect(reasonOf(start())).toBeUndefined();
    expect(JSON.stringify(send(draft))).not.toContain("customer called");
    expect(isDirty(start(), draft, order.options)).toBe(true);
  });
});

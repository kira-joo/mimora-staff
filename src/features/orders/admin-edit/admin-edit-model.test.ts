import { describe, expect, it } from "vitest";
import {
  addCatalogLine, addCustomLine, changeLineVariant, customLineLabel, isVariantChanged, setCustomDescription, setCustomImage, setCustomName, setCustomZone, validateCustomItem, EMPTY_CUSTOM_ITEM, editorDraftFromEditable, isDirty, reasonOf, removeLine, setDiscountKind, setGiftWrapEnabled, setLineNote, setLinePrice,
  setLinePriceOverride, setLineQuantity, setMode, setZone, stepLineQuantity, toRequestDraft, validateDraft, type CatalogVariantChoice, type EditorDraft,
} from "./admin-edit-model";
import { customLine, editable, line, snapshot } from "./admin-edit-fixtures";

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

  it("a custom delivery sends its name and fee instead of a zone, and leaves the address's governorate to staff", () => {
    const draft = setCustomZone(start(), { name: " Uber ", fee: " 140 " });
    const wire = send(draft).fulfilment;
    expect(wire).toMatchObject({ customZone: "Uber", shippingFeeOverride: "140", address: { governorate: "Giza" } });
    expect(wire.zoneId).toBeUndefined();
    expect(isDirty(start(), draft, order.options)).toBe(true);
    expect(validateDraft(draft, order.options)).toEqual({});
  });

  it("a custom delivery needs a name, a fee and a governorate", () => {
    const empty = setCustomZone({ ...start(), zoneId: "", address: { ...start().address, governorate: " " } });
    expect(Object.keys(validateDraft(empty, order.options)).sort()).toEqual(["address.governorate", "customZone", "shippingFee"]);
    expect(validateDraft(setCustomZone(start(), { name: "x".repeat(101), fee: "5" }), order.options).customZone).toBeTruthy();
  });

  it("changing one's mind: the zone the order had comes back with its own fee, and nothing is left to save", () => {
    const back = setZone(setCustomZone(start(), { name: "Uber", fee: "140" }), "zone-giza", "Giza");
    expect(isDirty(start(), back, order.options)).toBe(false);
  });

  it("opens an order that already has a custom delivery on it, and its fee does not follow to a saved zone", () => {
    const o = editable();
    delete o.draft.fulfilment.zoneId;
    Object.assign(o.draft.fulfilment, { customZone: "Uber", shippingFeeOverride: "140.00" });
    o.current = snapshot({ shippingFee: "140.00", shippingFeeOverridden: true, fulfilment: { ...o.current.fulfilment, zoneId: undefined, zone: "Uber", zoneCustom: true } });
    const draft = editorDraftFromEditable(o);
    expect(toRequestDraft(draft, o.options).fulfilment).toMatchObject({ customZone: "Uber", shippingFeeOverride: "140.00" });
    expect(toRequestDraft(setZone(draft, "zone-cairo", "Cairo"), o.options).fulfilment).toMatchObject({ zoneId: "zone-cairo", shippingFeeOverride: null, address: { governorate: "Cairo" } });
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

describe("custom items", () => {
  const input = { ...EMPTY_CUSTOM_ITEM, nameEn: " Gift card ", nameAr: "بطاقة هدية", unitPrice: "100.00", quantity: "2", description: "One year", note: "wrap it" };
  const withCustom = () => addCustomLine(start(), input);

  it("adds a custom line with no variant, sku, image or catalogue price, and never merges two of the same name", () => {
    const draft = addCustomLine(withCustom(), input);
    const added = draft.lines.filter((l) => l.kind === "CUSTOM");
    expect(added).toHaveLength(2);
    expect(added[0]).toMatchObject({ nameEn: "Gift card", nameAr: "بطاقة هدية", variantId: "", sku: "", quantity: "2", unitPrice: "100.00", variantDescription: "One year", note: "wrap it", priceOverride: true });
    expect(added[0].imageUrl).toBeUndefined();
    expect(added[0].catalogUnitPrice).toBeUndefined();
    expect(added[0].key).not.toBe(added[1].key);
    expect(customLineLabel(added[0])).toBe("Gift card · بطاقة هدية");
    expect(isVariantChanged(added[0])).toBe(false);
  });

  it("sends a custom line as kind CUSTOM with only the filled names, a decimal-string price and no variantId", () => {
    const wire = send(addCustomLine(start(), { ...input, nameEn: "", description: "" })).lines[2];
    expect(wire).toEqual({ kind: "CUSTOM", name: { ar: "بطاقة هدية" }, unitPrice: "100.00", quantity: 2, description: "", note: "wrap it" });
    expect("variantId" in wire).toBe(false);
  });

  it("marks the draft dirty, and removing the line brings it back to clean", () => {
    const draft = withCustom();
    expect(isDirty(start(), draft, order.options)).toBe(true);
    const key = draft.lines[2].key;
    expect(isDirty(start(), removeLine(draft, key), order.options)).toBe(false);
  });

  it("edits name, price, quantity, description and note of a custom line", () => {
    let draft = withCustom();
    const key = draft.lines[2].key;
    draft = setCustomName(draft, key, "en", "Voucher");
    draft = setCustomName(draft, key, "ar", "");
    draft = setLinePrice(draft, key, "75.50");
    draft = setLineQuantity(draft, key, "3");
    draft = stepLineQuantity(draft, key, 1);
    draft = setCustomDescription(draft, key, "Desc");
    draft = setLineNote(draft, key, "n");
    expect(send(draft).lines[2]).toEqual({ kind: "CUSTOM", name: { en: "Voucher" }, unitPrice: "75.50", quantity: 4, description: "Desc", note: "n" });
  });

  it("round-trips: reopening the editor on a saved custom line reads its name, price, quantity, description and note back, untouched = not dirty", () => {
    const o = editable({
      current: snapshot({ lines: [line(), customLine({ note: "wrap" })] }),
      draft: {
        ...editable().draft,
        lines: [
          { lineId: "line-1", variantId: "var-1", quantity: 2, note: "" },
          { kind: "CUSTOM", lineId: "line-custom", name: { en: "Gift card", ar: "بطاقة هدية" }, unitPrice: "100.00", quantity: 1, description: "Valid for one year", note: "wrap" },
        ],
      },
    });
    const draft = editorDraftFromEditable(o);
    expect(draft.lines[1]).toMatchObject({ kind: "CUSTOM", lineId: "line-custom", key: "line-custom", nameEn: "Gift card", nameAr: "بطاقة هدية", unitPrice: "100.00", quantity: "1", variantDescription: "Valid for one year", note: "wrap", orderUnitPrice: "100.00" });
    expect(isVariantChanged(draft.lines[1])).toBe(false);
    expect(isDirty(editorDraftFromEditable(o), draft, o.options)).toBe(false);
    expect(toRequestDraft(draft, o.options).lines[1]).toEqual(o.draft.lines[1]);
  });

  describe("picture", () => {
    const LINK = "https://shop.example.org/card.png";
    const UPLOAD = { url: "https://res.example/mimora/store/order-items/a.png", publicId: "mimora/store/order-items/a" };
    const saved = (image?: { url: string; publicId?: string }) =>
      editable({
        current: snapshot({ lines: [customLine({ imageUrl: image?.url })] }),
        draft: { ...editable().draft, lines: [{ kind: "CUSTOM", lineId: "line-custom", name: { en: "Gift card", ar: "بطاقة هدية" }, unitPrice: "100.00", quantity: 1, description: "Valid for one year", note: "", ...(image ? { image } : {}) }] },
      });

    it("sends a link as the url alone and an upload with its id; an item without one sends neither", () => {
      expect(send(addCustomLine(start(), { ...input, image: { url: `  ${LINK} ` } })).lines[2]).toMatchObject({ image: { url: LINK } });
      expect(send(addCustomLine(start(), { ...input, image: UPLOAD })).lines[2]).toMatchObject({ image: UPLOAD });
      expect(send(addCustomLine(start(), input)).lines[2]).not.toHaveProperty("image");
    });

    it.each([["a link", { url: LINK }], ["an upload", UPLOAD]])("reopens with %s untouched = not dirty, and sends it back as it was", (_label, image) => {
      const o = saved(image);
      const draft = editorDraftFromEditable(o);
      expect(draft.lines[0]).toMatchObject({ imageUrl: image.url });
      expect(isDirty(editorDraftFromEditable(o), draft, o.options)).toBe(false);
      expect(toRequestDraft(draft, o.options).lines[0]).toEqual(o.draft.lines[0]);
    });

    it("replacing an upload with a link drops the upload's id, and removing the picture says so with null", () => {
      const o = saved(UPLOAD);
      const opened = editorDraftFromEditable(o);
      expect(toRequestDraft(setCustomImage(opened, "line-custom", { url: LINK }), o.options).lines[0]).toMatchObject({ image: { url: LINK } });
      expect(toRequestDraft(setCustomImage(opened, "line-custom", { url: LINK }), o.options).lines[0]).not.toHaveProperty("image.publicId");
      const removed = setCustomImage(opened, "line-custom", { url: "" });
      expect(toRequestDraft(removed, o.options).lines[0]).toMatchObject({ image: null });
      expect(isDirty(opened, removed, o.options)).toBe(true);
    });

    it("trying a picture on an item that never had one and clearing it again is no change", () => {
      const o = saved();
      const opened = editorDraftFromEditable(o);
      const tried = setCustomImage(setCustomImage(opened, "line-custom", { url: LINK }), "line-custom", { url: "" });
      expect(isDirty(opened, tried, o.options)).toBe(false);
    });

    it("is optional, and a link that is not a full https address is an error in the form and in the draft", () => {
      expect(validateCustomItem({ ...input, image: { url: "" } })).toEqual({});
      expect(validateCustomItem({ ...input, image: { url: LINK } })).toEqual({});
      for (const url of ["card.png", "http://shop.example.org/card.png", "data:image/png;base64,AA"]) expect(validateCustomItem({ ...input, image: { url } }).image, url).toMatch(/https/);
      const draft = addCustomLine(start(), { ...input, image: { url: "http://x.example/a.png" } });
      expect(Object.keys(validateDraft(draft, order.options))).toEqual(["lines.2.image"]);
    });
  });

  describe("validation", () => {
    it("accepts a valid item and a 0.00 price", () => {
      expect(validateCustomItem(input)).toEqual({});
      expect(validateCustomItem({ ...input, unitPrice: "0.00" })).toEqual({});
    });
    it("needs at least one name, in either language", () => {
      expect(validateCustomItem({ ...input, nameEn: " ", nameAr: "" }).name).toBeDefined();
      expect(validateCustomItem({ ...input, nameEn: "", nameAr: "اسم" })).toEqual({});
      expect(validateCustomItem({ ...input, nameEn: "x".repeat(201) }).name).toMatch(/200/);
    });
    it("rejects bad prices: three decimals, negative, text, empty", () => {
      for (const unitPrice of ["1.234", "-5", "abc", "", "1e3"]) expect(validateCustomItem({ ...input, unitPrice }).unitPrice).toBeDefined();
    });
    it("rejects quantity 0, 1000, fractions and empty", () => {
      for (const quantity of ["0", "1000", "1.5", ""]) expect(validateCustomItem({ ...input, quantity }).quantity).toBeDefined();
      expect(validateCustomItem({ ...input, quantity: "999" })).toEqual({});
    });
    it("caps description and note at 500", () => {
      expect(validateCustomItem({ ...input, description: "x".repeat(501) }).description).toBeDefined();
      expect(validateCustomItem({ ...input, note: "x".repeat(501) }).note).toBeDefined();
    });
    it("validates custom lines inside the draft by path, and never asks for a catalogue price or variant", () => {
      let draft = withCustom();
      const key = draft.lines[2].key;
      expect(validateDraft(draft, order.options)).toEqual({});
      draft = setCustomName(setCustomName(draft, key, "en", ""), key, "ar", "");
      draft = setLinePrice(draft, key, "1.234");
      draft = setLineQuantity(draft, key, "0");
      const errors = validateDraft(draft, order.options);
      expect(Object.keys(errors).sort()).toEqual(["lines.2.name", "lines.2.quantity", "lines.2.unitPrice"]);
    });
  });
});

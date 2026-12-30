import { describe, expect, it } from "vitest";
import { diffLines, diffSnapshots, discountSourceLabel } from "./admin-edit-diff";
import { customLine, line, snapshot } from "./admin-edit-fixtures";

describe("diffing the server's before/after snapshots", () => {
  it("reports nothing when nothing differs", () => {
    expect(diffSnapshots(snapshot(), snapshot())).toEqual({ lines: [], fields: [] });
  });

  it("reports added, removed and changed lines, and which fields of a changed line moved", () => {
    const before = [line(), line({ lineId: "line-2", variantId: "var-2", sku: "CAP-1" })];
    const after = [line({ quantity: 5, unitPrice: "90.00", note: "gift" }), line({ lineId: undefined, variantId: "var-9", sku: "NEW-1" })];
    const changes = diffLines(before, after);
    expect(changes.map((c) => c.type)).toEqual(["changed", "removed", "added"]);
    const changed = changes[0];
    expect(changed.type === "changed" && changed.fields).toEqual(["quantity", "price", "note"]);
  });

  it("a variant swap on the same line is a change (variant), not a remove + add", () => {
    const [change] = diffLines([line()], [line({ variantId: "var-9", sku: "LIN-RED-L" })]);
    expect(change.type).toBe("changed");
    expect(change.type === "changed" && change.fields).toEqual(["variant"]);
  });

  it("reports contact, mode, address, instructions, gift message and notes changes with before and after", () => {
    const before = snapshot();
    const after = snapshot({
      contact: { ...before.contact, phone: "+201111111111" },
      fulfilment: { ...before.fulfilment, deliveryInstructions: "اتصل أولاً" },
      giftMessage: "Happy birthday",
      notes: "fragile",
    });
    const labels = diffSnapshots(before, after).fields.map((f) => f.label);
    expect(labels).toEqual(["Contact phone", "Delivery instructions", "Gift message", "Order notes"]);
    expect(diffSnapshots(before, after).fields[0]).toEqual({ label: "Contact phone", before: "+201001234567", after: "+201111111111" });
  });

  it("marks a delivery staff typed, even one spelled like the zone it replaces", () => {
    const zone = (overrides: object) => snapshot({ fulfilment: { ...snapshot().fulfilment, ...overrides } });
    expect(diffSnapshots(snapshot(), zone({ zoneId: undefined, zone: "Uber", zoneCustom: true })).fields).toEqual([{ label: "Delivery zone", before: "Giza", after: "Uber (custom)" }]);
    expect(diffSnapshots(snapshot(), zone({ zoneId: undefined, zoneCustom: true })).fields).toEqual([{ label: "Delivery zone", before: "Giza", after: "Giza (custom)" }]);
  });

  it("names the discount source", () => {
    expect(discountSourceLabel({ kind: "NONE" })).toBeUndefined();
    expect(discountSourceLabel({ kind: "PROMOTION", code: "SUMMER10" })).toBe("Promotion SUMMER10");
    expect(discountSourceLabel({ kind: "MANUAL", reason: "price match" })).toBe("Manual discount — price match");
    expect(discountSourceLabel({ kind: "MANUAL" })).toBe("Manual discount");
  });

  it("a new custom item is an add, a dropped one a remove", () => {
    expect(diffLines([line()], [line(), customLine({ lineId: undefined })]).map((c) => c.type)).toEqual(["added"]);
    expect(diffLines([line(), customLine()], [line()]).map((c) => c.type)).toEqual(["removed"]);
  });

  it("an edited custom item reports name, description, quantity, price and note — never a variant", () => {
    const after = customLine({ customName: { en: "Voucher", ar: "بطاقة هدية" }, productName: "Voucher", variantDescription: "Two years", quantity: 3, unitPrice: "90.00", note: "x" });
    const [change] = diffLines([customLine()], [after]);
    expect(change.type === "changed" && change.fields).toEqual(["name", "description", "quantity", "price", "note"]);
  });

  it("an unchanged custom item is no change", () => {
    expect(diffLines([customLine()], [customLine()])).toEqual([]);
  });
});
